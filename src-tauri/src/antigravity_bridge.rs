use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowTextLengthW, GetWindowTextW, IsWindowVisible, SetForegroundWindow,
    ShowWindow, SW_RESTORE,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliEvent {
    pub id: String,
    pub seq: u64,
    pub kind: String, // "read" | "edit" | "run" | "search" | "think" | "plan" | "sync" | "ok" | "cmd"
    pub verb: String, // "READ" | "EDIT" | "RUN" | "FIND" | "THINK" | "PLAN" | "SYNC" | "OK" | "ERR" | "TOOL"
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AntigravitySnapshot {
    pub connected: bool,
    pub status: String, // "idle" | "working" | "asking"
    pub conversation_id: String,
    pub workspace_name: String,
    pub workspace_path: String,
    pub focus_text: String,
    pub step_progress: Option<String>, // e.g. "5/6"
    pub question: Option<String>,
    pub options: Vec<AgentOption>,
    pub has_pending_hook_gate: bool,
    pub elapsed_sec: u64,
    pub last_reply: Option<String>,
    pub prompt_error: Option<String>,
    pub can_stop: bool,
    pub can_revert: bool,
    pub activity_lines: Vec<String>,
    pub cli_events: Vec<CliEvent>,
    pub run_id: u64,
}

impl Default for AntigravitySnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            status: "idle".into(),
            conversation_id: String::new(),
            workspace_name: String::new(),
            workspace_path: String::new(),
            focus_text: "No active sessions".into(),
            step_progress: None,
            question: None,
            options: Vec::new(),
            has_pending_hook_gate: false,
            elapsed_sec: 0,
            last_reply: None,
            prompt_error: None,
            can_stop: false,
            can_revert: false,
            activity_lines: Vec::new(),
            cli_events: Vec::new(),
            run_id: 0,
        }
    }
}

pub struct AntigravityBridgeState {
    pub snapshot: Mutex<AntigravitySnapshot>,
    pub pending_gate: Mutex<Option<oneshot::Sender<(String, Option<String>)>>>,
    pub working_since_unix: Mutex<Option<u64>>,
    pub prompt_in_flight: AtomicBool,
    pub active_prompt_pid: Mutex<Option<u32>>,
    pub pre_prompt_untracked: Mutex<Vec<String>>,
    pub last_prompt_workspace: Mutex<String>,
    pub has_cli_session: AtomicBool,
    pub last_notified_step: Mutex<Option<(String, u64)>>,
    pub active_run_id: AtomicU64,
    pub hook_event_seq: AtomicU64,
    pub last_run_key: Mutex<Option<(String, u64)>>,
    pub last_hook_working_unix: AtomicU64,
    pub idle_confirm_streak: AtomicU64,
}

pub type SharedAntigravityBridge = Arc<AntigravityBridgeState>;

impl AntigravityBridgeState {
    pub fn new() -> SharedAntigravityBridge {
        Arc::new(Self {
            snapshot: Mutex::new(AntigravitySnapshot::default()),
            pending_gate: Mutex::new(None),
            working_since_unix: Mutex::new(None),
            prompt_in_flight: AtomicBool::new(false),
            active_prompt_pid: Mutex::new(None),
            pre_prompt_untracked: Mutex::new(Vec::new()),
            last_prompt_workspace: Mutex::new(String::new()),
            has_cli_session: AtomicBool::new(false),
            last_notified_step: Mutex::new(None),
            active_run_id: AtomicU64::new(0),
            hook_event_seq: AtomicU64::new(0),
            last_run_key: Mutex::new(None),
            last_hook_working_unix: AtomicU64::new(0),
            idle_confirm_streak: AtomicU64::new(0),
        })
    }

    fn next_run_id(&self) -> u64 {
        self.hook_event_seq.store(0, Ordering::Relaxed);
        self.active_run_id.fetch_add(1, Ordering::Relaxed) + 1
    }

    fn current_run_id(&self) -> u64 {
        self.active_run_id.load(Ordering::Relaxed)
    }

    fn next_hook_seq(&self) -> u64 {
        self.hook_event_seq.fetch_add(1, Ordering::Relaxed) + 1
    }
}

pub fn spawn_antigravity_bridge(app: AppHandle, bridge: SharedAntigravityBridge) {
    // 1. Local HTTP Hook Listener on 127.0.0.1:47822 (receives events from ~/.gemini/config/hooks.json)
    let http_app = app.clone();
    let http_bridge = bridge.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind("127.0.0.1:47822").await else {
            return;
        };
        while let Ok((mut stream, _)) = listener.accept().await {
            let b = http_bridge.clone();
            let a = http_app.clone();
            tauri::async_runtime::spawn(async move {
                let mut buf = vec![0u8; 65536];
                let Ok(n) = stream.read(&mut buf).await else { return };
                let req_str = String::from_utf8_lossy(&buf[..n]);
                let body = req_str
                    .split("\r\n\r\n")
                    .nth(1)
                    .unwrap_or("")
                    .trim();

                let reply_json = handle_hook_payload(&a, &b, body).await;
                let http_resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    reply_json.len(),
                    reply_json
                );
                let _ = stream.write_all(http_resp.as_bytes()).await;
            });
        }
    });

    // 2. Real-time Antigravity Brain Transcript Scanner (`~/.gemini/antigravity/brain/`)
    tauri::async_runtime::spawn(async move {
        loop {
            let has_gate = bridge
                .pending_gate
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false);

            if bridge.prompt_in_flight.load(Ordering::Relaxed) {
                // Keep elapsed counter ticking smoothly while agy.exe -p is running
                if let (Ok(mut snap), Ok(since)) =
                    (bridge.snapshot.lock(), bridge.working_since_unix.lock())
                {
                    if let Some(start) = *since {
                        snap.elapsed_sec = now_secs().saturating_sub(start);
                        let _ = app.emit("island://antigravity", snap.clone());
                    }
                }
            } else if !has_gate {
                if let Some(insp) = tokio::task::spawn_blocking({
                    let br = bridge.clone();
                    move || inspect_latest_antigravity_brain(&br)
                })
                .await
                .ok()
                .flatten()
                {
                    let mut brain_snap = insp.snapshot;
                    let mut completed_focus: Option<String> = None;
                    let mut should_emit = true;
                    let now_t = now_secs();
                    let last_hook_t = bridge.last_hook_working_unix.load(Ordering::Relaxed);
                    let hook_fresher_than_disk =
                        last_hook_t > 0 && now_t.saturating_sub(last_hook_t) < 20 && insp.mtime_secs < last_hook_t;

                    if let Ok(mut st) = bridge.snapshot.lock() {
                        if brain_snap.status == "idle" && st.status == "working" {
                            if hook_fresher_than_disk {
                                // Hook signaled working more recently than transcript.jsonl flushed to disk
                                if let Ok(since) = bridge.working_since_unix.lock() {
                                    if let Some(start) = *since {
                                        st.elapsed_sec = now_t.saturating_sub(start);
                                    }
                                }
                                brain_snap = st.clone();
                            } else {
                                let streak = bridge.idle_confirm_streak.fetch_add(1, Ordering::Relaxed) + 1;
                                if streak < 2 {
                                    // Hysteresis: require 2 consecutive idle polls to avoid single-poll mid-write flickers
                                    if let Ok(since) = bridge.working_since_unix.lock() {
                                        if let Some(start) = *since {
                                            st.elapsed_sec = now_t.saturating_sub(start);
                                        }
                                    }
                                    should_emit = false;
                                } else {
                                    bridge.idle_confirm_streak.store(0, Ordering::Relaxed);
                                    if insp.is_turn_complete {
                                        let step_key = (brain_snap.conversation_id.clone(), insp.step_index);
                                        let already_sent = bridge
                                            .last_notified_step
                                            .lock()
                                            .map(|g| g.as_ref() == Some(&step_key))
                                            .unwrap_or(false);
                                        if !already_sent {
                                            if let Ok(mut g) = bridge.last_notified_step.lock() {
                                                *g = Some(step_key);
                                            }
                                            completed_focus = Some(st.focus_text.clone());
                                        }
                                    }
                                    brain_snap.last_reply = st.last_reply.clone();
                                    brain_snap.prompt_error = st.prompt_error.clone();
                                    brain_snap.can_revert = st.can_revert;
                                    brain_snap.can_stop = false;
                                    *st = brain_snap.clone();
                                }
                            }
                        } else {
                            bridge.idle_confirm_streak.store(0, Ordering::Relaxed);
                            brain_snap.last_reply = st.last_reply.clone();
                            brain_snap.prompt_error = st.prompt_error.clone();
                            brain_snap.can_revert = st.can_revert;
                            brain_snap.can_stop = false;
                            *st = brain_snap.clone();
                        }
                    }
                    if should_emit {
                        let _ = app.emit("island://antigravity", &brain_snap);
                    }

                    if let Some(done_focus) = completed_focus {
                        let toast = crate::storage::InboxRecord {
                            id: format!("agy-done-{}", now_secs()),
                            notif_id: 0,
                            app_id: "com.google.antigravity".into(),
                            app_name: "Antigravity".into(),
                            app_icon: None,
                            title: "Work complete".into(),
                            body: truncate_str(&done_focus, 64),
                            unread: true,
                            created_at: now_secs() as i64,
                        };
                        let _ = app.emit("island://toast", toast);
                    }
                }
            }

            let is_active = bridge
                .snapshot
                .lock()
                .map(|s| s.status == "working" || s.status == "asking")
                .unwrap_or(false);
            let sleep_ms = if is_active || bridge.prompt_in_flight.load(Ordering::Relaxed) {
                450
            } else {
                850
            };
            tokio::time::sleep(Duration::from_millis(sleep_ms)).await;
        }
    });
}

async fn handle_hook_payload(
    app: &AppHandle,
    bridge: &SharedAntigravityBridge,
    raw_json: &str,
) -> String {
    let Ok(val) = serde_json::from_str::<Value>(raw_json) else {
        return "{}".into();
    };

    let event_name = val
        .get("hookEventName")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let conv_id = val
        .get("conversationId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let workspace = val
        .get("workspacePaths")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .or_else(|| val.get("cwd").and_then(|v| v.as_str()))
        .map(extract_basename)
        .unwrap_or_else(|| "Workspace".into());

    let now = now_secs();

    match event_name {
        "PreInvocation" => {
            bridge.last_hook_working_unix.store(now, Ordering::Relaxed);
            bridge.idle_confirm_streak.store(0, Ordering::Relaxed);
            if let Ok(mut ws) = bridge.working_since_unix.lock() {
                *ws = Some(now);
            }
            let run_id = bridge.next_run_id();
            if let Ok(mut snap) = bridge.snapshot.lock() {
                snap.connected = true;
                snap.status = "working".into();
                snap.conversation_id = conv_id;
                snap.workspace_name = workspace;
                snap.run_id = run_id;
                snap.cli_events.clear();
                snap.activity_lines.clear();
                if let Some(inp) = val.get("lastUserInput").and_then(|v| v.as_str()) {
                    let trimmed = inp.trim();
                    if !trimmed.is_empty() {
                        snap.focus_text = truncate_str(trimmed, 68);
                        let seq = bridge.next_hook_seq();
                        push_snapshot_cli_event(
                            &mut snap,
                            CliEvent {
                                id: format!("hook-{}-{}", run_id, seq),
                                seq,
                                kind: "plan".into(),
                                verb: "PLAN".into(),
                                text: clean_snippet_text(trimmed, 46),
                            },
                        );
                    }
                }
                let _ = app.emit("island://antigravity", snap.clone());
            }
            "{}".into()
        }
        "PreToolUse" => {
            bridge.last_hook_working_unix.store(now, Ordering::Relaxed);
            bridge.idle_confirm_streak.store(0, Ordering::Relaxed);
            let tool_name = val
                .pointer("/toolCall/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = val
                .pointer("/toolCall/args")
                .cloned()
                .unwrap_or(Value::Null);
            if let Ok(mut snap) = bridge.snapshot.lock() {
                snap.connected = true;
                snap.status = "working".into();
                snap.workspace_name = workspace;
                if tool_name == "update_focus" {
                    if let Some(focus) = clean_arg_str(&args.get("focus").cloned().unwrap_or(Value::Null)) {
                        snap.focus_text = focus;
                    }
                }
                if let Some((kind, verb, text)) = classify_tool_event(tool_name, &args) {
                    let run_id = if snap.run_id == 0 {
                        bridge.next_run_id()
                    } else {
                        snap.run_id
                    };
                    snap.run_id = run_id;
                    let seq = bridge.next_hook_seq();
                    push_snapshot_cli_event(
                        &mut snap,
                        CliEvent {
                            id: format!("hook-{}-{}", run_id, seq),
                            seq,
                            kind: kind.into(),
                            verb: verb.into(),
                            text,
                        },
                    );
                }
                let _ = app.emit("island://antigravity", snap.clone());
            }
            r#"{"decision":"allow"}"#.into()
        }
        "Stop" => {
            bridge.last_hook_working_unix.store(0, Ordering::Relaxed);
            bridge.idle_confirm_streak.store(0, Ordering::Relaxed);
            if let Ok(mut ws) = bridge.working_since_unix.lock() {
                *ws = None;
            }
            if let Ok(mut snap) = bridge.snapshot.lock() {
                snap.status = "idle".into();
                snap.elapsed_sec = 0;
                snap.cli_events.clear();
                snap.activity_lines.clear();
                let _ = app.emit("island://antigravity", snap.clone());
            }
            r#"{"decision":"stop"}"#.into()
        }
        _ => "{}".into(),
    }
}

struct BrainInspection {
    snapshot: AntigravitySnapshot,
    is_turn_complete: bool,
    step_index: u64,
    mtime_secs: u64,
}

const MAX_CLI_EVENTS: usize = 24;

fn format_cli_event_line(ev: &CliEvent) -> String {
    if ev.text.is_empty() {
        ev.verb.clone()
    } else {
        format!("{} {}", ev.verb, ev.text)
    }
}

fn push_snapshot_cli_event(snap: &mut AntigravitySnapshot, ev: CliEvent) {
    if snap
        .cli_events
        .last()
        .map(|last| last.verb == ev.verb && last.text == ev.text)
        .unwrap_or(false)
    {
        return;
    }
    let line = format_cli_event_line(&ev);
    snap.cli_events.push(ev);
    snap.activity_lines.push(line);
    if snap.cli_events.len() > MAX_CLI_EVENTS {
        let excess = snap.cli_events.len() - MAX_CLI_EVENTS;
        snap.cli_events.drain(0..excess);
    }
    if snap.activity_lines.len() > MAX_CLI_EVENTS {
        let excess = snap.activity_lines.len() - MAX_CLI_EVENTS;
        snap.activity_lines.drain(0..excess);
    }
}

fn clean_arg_str(val: &Value) -> Option<String> {
    let raw = val.as_str()?.trim();
    if raw.is_empty() {
        return None;
    }
    let unquoted = if raw.starts_with('"') && raw.ends_with('"') && raw.len() >= 2 {
        serde_json::from_str::<String>(raw)
            .unwrap_or_else(|_| raw.trim_matches('"').to_string())
    } else {
        raw.to_string()
    };
    let trimmed = unquoted.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn clean_snippet_text(raw: &str, max_chars: usize) -> String {
    let stripped = raw
        .replace("```", " ")
        .replace("**", "")
        .replace('`', "")
        .replace(['\r', '\n', '\t'], " ");
    let collapsed = stripped
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed
        .trim_start_matches(|c: char| matches!(c, '#' | '-' | '*' | '>' | ':' | '•' | ' '))
        .trim();
    truncate_str(trimmed, max_chars)
}

fn extract_path_target(args: &Value) -> Option<String> {
    let raw_path = args
        .get("Path")
        .or_else(|| args.get("TargetFile"))
        .or_else(|| args.get("AbsolutePath"))
        .or_else(|| args.get("DirectoryPath"))
        .or_else(|| args.get("SearchPath"))
        .or_else(|| args.get("SearchDirectory"))
        .or_else(|| args.get("ScriptPath"))
        .or_else(|| args.get("Uri"))
        .and_then(clean_arg_str)?;

    let base = extract_basename(&raw_path);
    let start_line = args
        .get("StartLine")
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));
    let end_line = args
        .get("EndLine")
        .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())));

    match (start_line, end_line) {
        (Some(s), Some(e)) => Some(format!("{}:{}-{}", base, s, e)),
        (Some(s), None) => Some(format!("{}:{}", base, s)),
        _ => Some(base),
    }
}

fn classify_tool_event(name: &str, args: &Value) -> Option<(&'static str, &'static str, String)> {
    let short_name = name.split(':').last().unwrap_or(name).trim();
    if short_name.is_empty() {
        return None;
    }

    if short_name.contains("update_focus") {
        let focus = args.get("focus").and_then(clean_arg_str)?;
        return Some(("plan", "PLAN", clean_snippet_text(&focus, 46)));
    }

    if short_name.contains("update_steps") {
        if let Some(steps) = args.get("steps").and_then(|v| v.as_array()) {
            if let Some(active) = steps.iter().find(|s| {
                s.get("status").and_then(|v| v.as_str()) == Some("in_progress")
            }) {
                if let Some(title) = active.get("title").and_then(clean_arg_str) {
                    return Some(("plan", "PLAN", clean_snippet_text(&title, 46)));
                }
            }
            let total = steps.len();
            let done = steps
                .iter()
                .filter(|s| s.get("status").and_then(|v| v.as_str()) == Some("done"))
                .count();
            if total > 0 {
                return Some((
                    if done == total { "ok" } else { "plan" },
                    if done == total { "OK" } else { "PLAN" },
                    format!("steps {}/{}", done, total),
                ));
            }
        }
        return None;
    }

    if matches!(
        short_name,
        "read_file"
            | "view_file"
            | "view_file_outline"
            | "view_code_item"
            | "list_dir"
            | "read_resource"
            | "list_resources"
    ) {
        let target = extract_path_target(args)
            .or_else(|| args.get("ServerName").and_then(clean_arg_str))
            .unwrap_or_else(|| short_name.to_string());
        return Some(("read", "READ", truncate_str(&target, 44)));
    }

    if matches!(
        short_name,
        "edit_file"
            | "write_file"
            | "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
    ) {
        let target = extract_path_target(args).unwrap_or_else(|| short_name.to_string());
        return Some(("edit", "EDIT", truncate_str(&target, 44)));
    }

    if matches!(
        short_name,
        "run_command" | "command_status" | "send_command_input" | "manage_task"
    ) {
        let target = args
            .get("toolSummary")
            .and_then(clean_arg_str)
            .or_else(|| args.get("CommandLine").and_then(clean_arg_str))
            .or_else(|| args.get("Action").and_then(clean_arg_str))
            .unwrap_or_else(|| short_name.to_string());
        return Some(("run", "RUN", clean_snippet_text(&target, 44)));
    }

    if matches!(
        short_name,
        "grep_search" | "find_by_name" | "search_web" | "read_url_content" | "search_marketplace"
    ) {
        let target = args
            .get("Query")
            .or_else(|| args.get("query"))
            .or_else(|| args.get("Pattern"))
            .or_else(|| args.get("Url"))
            .and_then(clean_arg_str)
            .or_else(|| extract_path_target(args))
            .unwrap_or_else(|| short_name.to_string());
        return Some(("search", "FIND", clean_snippet_text(&target, 44)));
    }

    if matches!(
        short_name,
        "swarm"
            | "post_message"
            | "read_board"
            | "swarm_wait"
            | "invoke_subagent"
            | "send_message"
            | "run_workflow"
    ) {
        let target = if short_name == "swarm" {
            let act = args.get("action").and_then(clean_arg_str).unwrap_or_default();
            let who = args.get("name").and_then(clean_arg_str).unwrap_or_default();
            if who.is_empty() {
                if act.is_empty() { "swarm sync".into() } else { format!("swarm {}", act) }
            } else {
                format!("{} {}", act, who)
            }
        } else if short_name == "read_board" {
            "board sync".into()
        } else {
            args.get("Description")
                .or_else(|| args.get("text"))
                .or_else(|| args.get("name"))
                .and_then(clean_arg_str)
                .unwrap_or_else(|| short_name.to_string())
        };
        return Some(("sync", "SYNC", clean_snippet_text(&target, 44)));
    }

    if short_name.contains("ask_question") {
        let q = args
            .pointer("/questions/0/question")
            .and_then(clean_arg_str)
            .unwrap_or_else(|| "awaiting input".into());
        return Some(("sync", "SYNC", clean_snippet_text(&q, 44)));
    }

    let detail = args
        .get("toolSummary")
        .or_else(|| args.get("CommandLine"))
        .or_else(|| args.get("Path"))
        .or_else(|| args.get("query"))
        .and_then(clean_arg_str)
        .map(|s| {
            if s.contains('\\') || s.contains('/') {
                extract_basename(&s)
            } else {
                clean_snippet_text(&s, 36)
            }
        })
        .unwrap_or_default();
    let label = if detail.is_empty() {
        short_name.to_string()
    } else {
        format!("{} · {}", short_name, detail)
    };
    Some(("cmd", "TOOL", truncate_str(&label, 44)))
}

fn extract_thinking_snippets(thought: &str, max_items: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_code_fence = false;
    for raw_line in thought.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence || trimmed.len() < 12 {
            continue;
        }
        // Split long paragraphs on sentence boundaries to surface crisp reasoning beats
        for part in trimmed.split(". ") {
            let cleaned = clean_snippet_text(part, 46);
            if cleaned.chars().count() < 10 {
                continue;
            }
            if out.last().map(|s: &String| s.as_str()) != Some(cleaned.as_str()) {
                out.push(cleaned);
            }
        }
    }
    if out.len() > max_items {
        out.drain(0..(out.len() - max_items));
    }
    out
}

fn extract_generic_result_event(content: &str) -> Option<(&'static str, &'static str, String)> {
    for line in content.lines().take(12) {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("Command exited with code ") {
            let code = rest.trim();
            if code == "0" || code == "0." {
                return Some(("ok", "OK", "command exit 0".into()));
            }
            return Some(("run", "ERR", format!("command exit {}", truncate_str(code, 12))));
        }
        if t.starts_with("Made ") && t.contains(" replacement") {
            return Some(("ok", "OK", clean_snippet_text(t, 44)));
        }
        if t.starts_with("Successfully wrote") || t.starts_with("Wrote ") {
            return Some(("ok", "OK", clean_snippet_text(t, 44)));
        }
    }
    None
}

fn inspect_latest_antigravity_brain(bridge: &SharedAntigravityBridge) -> Option<BrainInspection> {
    let home = std::env::var("USERPROFILE").ok()?;
    let brain_root = PathBuf::from(home).join(".gemini").join("antigravity").join("brain");
    if !brain_root.exists() {
        return None;
    }

    let mut candidates: Vec<(PathBuf, SystemTime, String)> = Vec::new();
    for entry in std::fs::read_dir(&brain_root).ok()?.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() {
            continue;
        }
        let conv_id = conv_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string();
        let tp = conv_dir
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl");
        if let Ok(meta) = std::fs::metadata(&tp) {
            if let Ok(mtime) = meta.modified() {
                candidates.push((tp, mtime, conv_id));
            }
        }
    }

    if candidates.is_empty() {
        return None;
    }

    // Sort newest first; prefer any actively working/asking conversation among the top 5
    // recent transcripts so a finished subagent never flickers the UI to "done" while the
    // parent conversation is still working.
    candidates.sort_by(|a, b| b.1.cmp(&a.1));

    let mut fallback_idle: Option<BrainInspection> = None;
    for (idx, (tp_path, mtime, conv_id)) in candidates.into_iter().take(5).enumerate() {
        let age_secs = SystemTime::now()
            .duration_since(mtime)
            .map(|d| d.as_secs())
            .unwrap_or(9999);
        if idx > 0 && age_secs > 600 {
            break;
        }
        if let Some(insp) = inspect_single_transcript(bridge, &tp_path, mtime, conv_id) {
            if insp.snapshot.status == "working" || insp.snapshot.status == "asking" {
                return Some(insp);
            }
            if fallback_idle.is_none() {
                fallback_idle = Some(insp);
            }
        }
    }

    fallback_idle
}

fn inspect_single_transcript(
    bridge: &SharedAntigravityBridge,
    tp_path: &Path,
    mtime: SystemTime,
    conv_id: String,
) -> Option<BrainInspection> {
    let mtime_secs = mtime
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let age_secs = SystemTime::now()
        .duration_since(mtime)
        .map(|d| d.as_secs())
        .unwrap_or(9999);

    let tail_lines = read_tail_lines(tp_path, 80)?;
    let mut focus_text = String::from("Ready in workspace");
    let mut workspace_name = String::from("Antigravity");
    let mut workspace_path = String::new();
    let mut step_progress: Option<String> = None;
    let mut pending_question: Option<(String, Vec<AgentOption>)> = None;
    let mut last_step_index: u64 = 0;
    let mut last_step_type = String::new();
    let mut last_step_status = String::new();
    let mut last_step_content_lc = String::new();
    let mut last_has_tool_calls = false;
    let mut last_tool_is_long_cmd = false;

    let mut turn_start_step: u64 = 0;
    let mut prev_turn_completed = false;
    let mut turn_events: Vec<CliEvent> = Vec::new();

    for line in &tail_lines {
        let Ok(obj) = serde_json::from_str::<Value>(line) else { continue };

        let step_idx = obj
            .get("step_index")
            .and_then(|v| v.as_u64())
            .unwrap_or(last_step_index);
        last_step_index = step_idx;

        let step_type = obj.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if !step_type.is_empty() {
            last_step_type = step_type.to_string();
        }
        let step_status = obj.get("status").and_then(|v| v.as_str()).unwrap_or("");
        if !step_status.is_empty() {
            last_step_status = step_status.to_string();
        }

        // Scope CLI feed strictly to the active turn
        if step_type == "USER_INPUT" || prev_turn_completed {
            turn_events.clear();
            turn_start_step = step_idx;
            prev_turn_completed = false;
            last_tool_is_long_cmd = false;
        }

        let content_opt = obj.get("content").and_then(|v| v.as_str());
        if let Some(content) = content_opt {
            last_step_content_lc = content.chars().take(160).collect::<String>().to_lowercase();
            if workspace_path.is_empty() {
                if let Some((full_p, base_n)) = extract_workspace_from_text(content) {
                    workspace_path = full_p;
                    workspace_name = base_n;
                }
            }
            if step_type == "USER_INPUT" {
                let prompt_line = clean_snippet_text(content, 46);
                if !prompt_line.is_empty() {
                    focus_text = clean_snippet_text(content, 68);
                    turn_events.push(CliEvent {
                        id: format!("s{}-in", step_idx),
                        seq: step_idx.saturating_mul(100),
                        kind: "plan".into(),
                        verb: "PLAN".into(),
                        text: prompt_line,
                    });
                }
            }
        } else {
            last_step_content_lc.clear();
        }

        let base_seq = step_idx.saturating_mul(100);

        if let Some(thought) = obj.get("thinking").and_then(|v| v.as_str()) {
            for (t_idx, snippet) in extract_thinking_snippets(thought, 2).into_iter().enumerate() {
                let ev = CliEvent {
                    id: format!("s{}-th-{}", step_idx, t_idx),
                    seq: base_seq.saturating_add(1 + t_idx as u64),
                    kind: "think".into(),
                    verb: "THINK".into(),
                    text: snippet,
                };
                if turn_events
                    .last()
                    .map(|l| l.verb == ev.verb && l.text == ev.text)
                    != Some(true)
                {
                    turn_events.push(ev);
                }
            }
        }

        let tcs_opt = obj.get("tool_calls").and_then(|v| v.as_array());
        last_has_tool_calls = tcs_opt.map(|a| !a.is_empty()).unwrap_or(false);

        if let Some(tcs) = tcs_opt {
            for (tc_idx, tc) in tcs.iter().enumerate() {
                let name = tc
                    .get("name")
                    .or_else(|| tc.pointer("/function/name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if name.contains("run_command") || name.contains("invoke_subagent") {
                    last_tool_is_long_cmd = true;
                }
                let args = tc
                    .get("args")
                    .or_else(|| tc.get("arguments"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let parsed_args = if let Some(s) = args.as_str() {
                    serde_json::from_str::<Value>(s).unwrap_or(Value::Null)
                } else {
                    args
                };

                if let Some((kind, verb, text)) = classify_tool_event(name, &parsed_args) {
                    let ev = CliEvent {
                        id: format!("s{}-tc-{}", step_idx, tc_idx),
                        seq: base_seq.saturating_add(10 + tc_idx as u64),
                        kind: kind.into(),
                        verb: verb.into(),
                        text,
                    };
                    if turn_events
                        .last()
                        .map(|l| l.verb == ev.verb && l.text == ev.text)
                        != Some(true)
                    {
                        turn_events.push(ev);
                    }
                }

                if name.contains("update_focus") {
                    if let Some(f) = parsed_args.get("focus").and_then(clean_arg_str) {
                        focus_text = f;
                    }
                } else if name.contains("update_steps") {
                    if let Some(steps) = parsed_args.get("steps").and_then(|v| v.as_array()) {
                        let total = steps.len();
                        let done = steps
                            .iter()
                            .filter(|s| s.get("status").and_then(|v| v.as_str()) == Some("done"))
                            .count();
                        step_progress = Some(format!("{}/{}", done, total));
                    }
                } else if name.contains("ask_question") {
                    if let Some(first_q) = parsed_args
                        .get("questions")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                    {
                        let q_str = first_q
                            .get("question")
                            .and_then(clean_arg_str)
                            .unwrap_or_else(|| "Antigravity has a question".into());
                        let opts = first_q
                            .get("options")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(clean_arg_str)
                                    .map(|label| AgentOption {
                                        label,
                                        description: String::new(),
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        pending_question = Some((q_str, opts));
                    }
                }
            }

            if step_type == "PLANNER_RESPONSE" {
                if let Some(content) = content_opt {
                    if let Some(first_line) = content
                        .lines()
                        .map(|l| l.trim())
                        .find(|l| l.len() > 10 && !l.starts_with("```"))
                    {
                        let cleaned = clean_snippet_text(first_line, 46);
                        if !cleaned.is_empty() {
                            let ev = CliEvent {
                                id: format!("s{}-msg", step_idx),
                                seq: base_seq.saturating_add(85),
                                kind: "sync".into(),
                                verb: "SYNC".into(),
                                text: cleaned,
                            };
                            if turn_events
                                .last()
                                .map(|l| l.verb == ev.verb && l.text == ev.text)
                                != Some(true)
                            {
                                turn_events.push(ev);
                            }
                        }
                    }
                }
            }
        } else if step_type == "USER_INPUT" {
            pending_question = None;
        } else if step_type == "GENERIC" {
            if let Some(content) = content_opt {
                if let Some((kind, verb, text)) = extract_generic_result_event(content) {
                    let ev = CliEvent {
                        id: format!("s{}-res", step_idx),
                        seq: base_seq.saturating_add(90),
                        kind: kind.into(),
                        verb: verb.into(),
                        text,
                    };
                    if turn_events
                        .last()
                        .map(|l| l.verb == ev.verb && l.text == ev.text)
                        != Some(true)
                    {
                        turn_events.push(ev);
                    }
                }
            }
        }

        if step_type == "PLANNER_RESPONSE"
            && step_status.eq_ignore_ascii_case("DONE")
            && !last_has_tool_calls
        {
            prev_turn_completed = true;
        }
    }

    let now = now_secs();
    let st_upper = last_step_status.to_uppercase();
    let is_turn_complete = last_step_type == "PLANNER_RESPONSE"
        && st_upper == "DONE"
        && !last_has_tool_calls;

    // Tool-result (GENERIC) ERROR/FAILED steps are recoverable and do NOT stop the turn!
    let is_turn_stopped = matches!(
        st_upper.as_str(),
        "CANCELLED" | "CANCELED" | "STOPPED" | "ABORTED" | "INTERRUPTED"
    ) || ((last_step_type == "SYSTEM" || last_step_type == "GENERIC")
        && (last_step_content_lc.contains("cancelled")
            || last_step_content_lc.contains("canceled")
            || last_step_content_lc.contains("interrupted by user")
            || last_step_content_lc.contains("user stopped")));

    // Long commands/builds or explicitly running steps get 300s; deep thinking mid-turn gets 120s
    let step_explicitly_running = matches!(
        st_upper.as_str(),
        "RUNNING" | "IN_PROGRESS" | "PENDING" | "WAITING"
    );
    let active_timeout = if last_tool_is_long_cmd || step_explicitly_running {
        300
    } else {
        120
    };

    let status = if is_turn_stopped || is_turn_complete {
        "idle"
    } else if age_secs < 90 && pending_question.is_some() {
        "asking"
    } else if age_secs < active_timeout {
        "working"
    } else {
        "idle"
    };

    let elapsed_sec = if status == "working" {
        let mut guard = bridge.working_since_unix.lock().ok()?;
        let start = *guard.get_or_insert(now.saturating_sub(age_secs.min(10)));
        now.saturating_sub(start)
    } else {
        if let Ok(mut guard) = bridge.working_since_unix.lock() {
            *guard = None;
        }
        0
    };

    let (question, options) = match pending_question {
        Some((q, opts)) if status == "asking" => (Some(q), opts),
        _ => (None, Vec::new()),
    };

    let run_id = if status == "working" || status == "asking" {
        let run_key = (conv_id.clone(), turn_start_step);
        let mut key_guard = bridge.last_run_key.lock().ok()?;
        if key_guard.as_ref() != Some(&run_key) {
            *key_guard = Some(run_key);
            bridge.next_run_id()
        } else {
            let cur = bridge.current_run_id();
            if cur == 0 {
                bridge.next_run_id()
            } else {
                cur
            }
        }
    } else {
        if let Ok(mut key_guard) = bridge.last_run_key.lock() {
            *key_guard = None;
        }
        bridge.current_run_id()
    };

    // When idle/done, return an empty CLI feed so old CLI messages are never displayed
    let (cli_events, activity_lines) = if status == "working" || status == "asking" {
        if turn_events.is_empty() && status == "working" {
            turn_events.push(CliEvent {
                id: format!("s{}-boot", last_step_index),
                seq: last_step_index.saturating_mul(100).saturating_add(1),
                kind: "think".into(),
                verb: "THINK".into(),
                text: clean_snippet_text(&focus_text, 46),
            });
        }
        let recent_events = if turn_events.len() > MAX_CLI_EVENTS {
            turn_events[turn_events.len() - MAX_CLI_EVENTS..].to_vec()
        } else {
            turn_events
        };
        let lines = recent_events.iter().map(format_cli_event_line).collect();
        (recent_events, lines)
    } else {
        (Vec::new(), Vec::new())
    };

    Some(BrainInspection {
        snapshot: AntigravitySnapshot {
            connected: true,
            status: status.into(),
            conversation_id: conv_id,
            workspace_name,
            workspace_path,
            focus_text,
            step_progress,
            question,
            options,
            has_pending_hook_gate: false,
            elapsed_sec,
            last_reply: None,
            prompt_error: None,
            can_stop: false,
            can_revert: false,
            activity_lines,
            cli_events,
            run_id,
        },
        is_turn_complete,
        step_index: last_step_index,
        mtime_secs,
    })
}

fn read_tail_lines(path: &Path, max_lines: usize) -> Option<Vec<String>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let read_from = len.saturating_sub(262_144);
    use std::io::{Seek, SeekFrom};
    let _ = file.seek(SeekFrom::Start(read_from));
    let reader = BufReader::new(file);
    let all: Vec<String> = reader.lines().map_while(Result::ok).collect();
    let start = all.len().saturating_sub(max_lines);
    Some(all[start..].to_vec())
}

fn extract_workspace_from_text(s: &str) -> Option<(String, String)> {
    if let Some(idx) = s.find("Command Working Directory:") {
        let after = &s[idx + "Command Working Directory:".len()..];
        let line = after.lines().next()?.trim();
        if !line.is_empty() {
            return Some((line.to_string(), extract_basename(line)));
        }
    }
    None
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn list_untracked_git_files(dir: &str) -> Vec<String> {
    let Ok(out) = Command::new("git")
        .args(["ls-files", "--others", "--exclude-standard"])
        .current_dir(dir)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

fn is_git_workspace(dir: &str) -> bool {
    Command::new("git")
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(dir)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

pub fn run_gemini_prompt(
    app: AppHandle,
    bridge: SharedAntigravityBridge,
    prompt: String,
) -> Result<(), String> {
    let clean_prompt = prompt.trim().to_string();
    if clean_prompt.is_empty() {
        return Err("Prompt cannot be empty".into());
    }
    if bridge.prompt_in_flight.swap(true, Ordering::SeqCst) {
        return Err("A Gemini prompt is already running".into());
    }

    let workspace_dir = bridge
        .snapshot
        .lock()
        .ok()
        .map(|s| {
            if !s.workspace_path.is_empty() && Path::new(&s.workspace_path).exists() {
                s.workspace_path.clone()
            } else {
                std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into())
            }
        })
        .unwrap_or_else(|| std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into()));

    let git_available = is_git_workspace(&workspace_dir);
    if git_available {
        let baseline = list_untracked_git_files(&workspace_dir);
        if let Ok(mut u) = bridge.pre_prompt_untracked.lock() {
            *u = baseline;
        }
    }
    if let Ok(mut lw) = bridge.last_prompt_workspace.lock() {
        *lw = workspace_dir.clone();
    }

    let now = now_secs();
    if let Ok(mut ws) = bridge.working_since_unix.lock() {
        *ws = Some(now);
    }
    let run_id = bridge.next_run_id();
    if let Ok(mut snap) = bridge.snapshot.lock() {
        snap.connected = true;
        snap.status = "working".into();
        snap.focus_text = truncate_str(&clean_prompt, 72);
        snap.elapsed_sec = 0;
        snap.prompt_error = None;
        snap.can_stop = true;
        snap.can_revert = false;
        snap.run_id = run_id;
        snap.cli_events.clear();
        snap.activity_lines.clear();
        let s1 = bridge.next_hook_seq();
        push_snapshot_cli_event(
            &mut snap,
            CliEvent {
                id: format!("cli-{}-{}", run_id, s1),
                seq: s1,
                kind: "plan".into(),
                verb: "PLAN".into(),
                text: clean_snippet_text(&clean_prompt, 46),
            },
        );
        let s2 = bridge.next_hook_seq();
        push_snapshot_cli_event(
            &mut snap,
            CliEvent {
                id: format!("cli-{}-{}", run_id, s2),
                seq: s2,
                kind: "run".into(),
                verb: "RUN".into(),
                text: "agy --print · dispatching".into(),
            },
        );
        let _ = app.emit("island://antigravity", snap.clone());
    }

    tauri::async_runtime::spawn(async move {
        let prompt_clone = clean_prompt.clone();
        let dir_clone = workspace_dir.clone();
        let use_continue = bridge.has_cli_session.load(Ordering::Relaxed);
        let bridge_for_pid = bridge.clone();

        let output_res = tokio::task::spawn_blocking(move || {
            let local_agy = std::env::var("LOCALAPPDATA")
                .map(|la| PathBuf::from(la).join("agy").join("bin").join("agy.exe"))
                .ok()
                .filter(|p| p.exists());

            let program = local_agy
                .map(|p| p.into_os_string())
                .unwrap_or_else(|| std::ffi::OsString::from("agy"));

            let run_once = |cont: bool| -> std::io::Result<std::process::Output> {
                let mut cmd = Command::new(&program);
                if cont {
                    cmd.arg("--continue");
                }
                cmd.arg("--print")
                    .arg(&prompt_clone)
                    .arg("--output-format")
                    .arg("text")
                    .current_dir(&dir_clone)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .creation_flags(CREATE_NO_WINDOW);

                let child = cmd.spawn()?;
                let pid = child.id();
                if let Ok(mut p) = bridge_for_pid.active_prompt_pid.lock() {
                    *p = Some(pid);
                }
                let out = child.wait_with_output();
                if let Ok(mut p) = bridge_for_pid.active_prompt_pid.lock() {
                    *p = None;
                }
                out
            };

            let first = run_once(use_continue)?;
            if first.status.success() || !use_continue {
                Ok(first)
            } else {
                // Retry fresh session if --continue had no prior CLI trajectory
                run_once(false)
            }
        })
        .await;

        let was_stopped = !bridge.prompt_in_flight.swap(false, Ordering::SeqCst);
        if let Ok(mut ws) = bridge.working_since_unix.lock() {
            *ws = None;
        }
        if was_stopped {
            return;
        }

        let (reply, err_msg) = match output_res {
            Ok(Ok(out)) if out.status.success() => {
                bridge.has_cli_session.store(true, Ordering::Relaxed);
                let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if text.is_empty() {
                    (Some("Completed with no text output.".into()), None)
                } else {
                    (Some(text), None)
                }
            }
            Ok(Ok(out)) => {
                let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                let msg = if stderr.is_empty() {
                    format!("agy exited with status {}", out.status)
                } else {
                    truncate_str(&stderr, 140)
                };
                (None, Some(msg))
            }
            Ok(Err(e)) => (None, Some(format!("Could not run agy.exe: {}", e))),
            Err(e) => (None, Some(format!("Prompt task failed: {}", e))),
        };

        if let Ok(mut snap) = bridge.snapshot.lock() {
            snap.status = "idle".into();
            snap.elapsed_sec = 0;
            snap.can_stop = false;
            snap.can_revert = git_available;
            snap.last_reply = reply.clone();
            snap.prompt_error = err_msg.clone();
            snap.cli_events.clear();
            snap.activity_lines.clear();
            if let Some(ref r) = reply {
                snap.focus_text = truncate_str(r, 72);
            }
            let _ = app.emit("island://antigravity", snap.clone());
        }

        if let Some(r) = reply {
            let toast = crate::storage::InboxRecord {
                id: format!("agy-reply-{}", now_secs()),
                notif_id: 0,
                app_id: "com.google.antigravity".into(),
                app_name: "Antigravity".into(),
                app_icon: None,
                title: "Gemini".into(),
                body: truncate_str(&r.replace('\n', " "), 64),
                unread: false,
                created_at: now_secs() as i64,
            };
            let _ = app.emit("island://toast", toast);
        }
    });

    Ok(())
}

pub fn stop_running_prompt(app: &AppHandle, bridge: &SharedAntigravityBridge) -> Result<(), String> {
    bridge.prompt_in_flight.store(false, Ordering::SeqCst);
    if let Ok(mut pid_guard) = bridge.active_prompt_pid.lock() {
        if let Some(pid) = pid_guard.take() {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
    if let Ok(mut ws) = bridge.working_since_unix.lock() {
        *ws = None;
    }
    if let Ok(mut snap) = bridge.snapshot.lock() {
        snap.status = "idle".into();
        snap.elapsed_sec = 0;
        snap.can_stop = false;
        snap.focus_text = "Stopped by user".into();
        snap.cli_events.clear();
        snap.activity_lines.clear();
        let _ = app.emit("island://antigravity", snap.clone());
    }
    Ok(())
}

pub fn revert_last_workspace_changes(
    app: &AppHandle,
    bridge: &SharedAntigravityBridge,
) -> Result<String, String> {
    let dir = bridge
        .last_prompt_workspace
        .lock()
        .ok()
        .map(|s| s.clone())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            bridge
                .snapshot
                .lock()
                .ok()
                .map(|s| s.workspace_path.clone())
                .filter(|s| !s.is_empty())
        })
        .ok_or_else(|| "No active git workspace found".to_string())?;

    if !is_git_workspace(&dir) {
        return Err("Active workspace is not a git repository".into());
    }

    let checkout = Command::new("git")
        .args(["checkout", "--", "."])
        .current_dir(&dir)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| e.to_string())?;

    if !checkout.status.success() {
        let stderr = String::from_utf8_lossy(&checkout.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git checkout failed".into()
        } else {
            stderr
        });
    }

    // Remove only newly created untracked files that were not present before the last prompt
    let baseline = bridge
        .pre_prompt_untracked
        .lock()
        .map(|v| v.clone())
        .unwrap_or_default();
    let current_untracked = list_untracked_git_files(&dir);
    for rel in current_untracked {
        if !baseline.contains(&rel) {
            let full = Path::new(&dir).join(&rel);
            let _ = std::fs::remove_file(full);
        }
    }

    if let Ok(mut snap) = bridge.snapshot.lock() {
        snap.can_revert = false;
        snap.last_reply = Some("Reverted last workspace changes.".into());
        snap.focus_text = "Reverted last workspace changes".into();
        let _ = app.emit("island://antigravity", snap.clone());
    }

    Ok("Reverted last workspace changes".into())
}

fn extract_basename(path_str: &str) -> String {
    Path::new(path_str.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(path_str)
        .to_string()
}

fn truncate_str(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}…", collected)
    } else {
        collected
    }
}

pub fn resolve_pending_gate(
    bridge: &SharedAntigravityBridge,
    decision: String,
    reason: Option<String>,
) -> Result<(), String> {
    if let Ok(mut pending) = bridge.pending_gate.lock() {
        if let Some(tx) = pending.take() {
            let _ = tx.send((decision, reason));
        }
    }
    Ok(())
}

pub fn focus_antigravity_window(workspace_hint: &str) -> Result<bool, String> {
    struct FindWin {
        hint: String,
        found: Option<HWND>,
        fallback: Option<HWND>,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut FindWin);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return BOOL(1);
        }
        let mut buf = vec![0u16; (len + 1) as usize];
        let copied = GetWindowTextW(hwnd, &mut buf);
        if copied <= 0 {
            return BOOL(1);
        }
        let title = String::from_utf16_lossy(&buf[..copied as usize]);
        let lower = title.to_lowercase();
        if lower.contains("antigravity") {
            if !ctx.hint.is_empty() && lower.contains(&ctx.hint) {
                ctx.found = Some(hwnd);
                return BOOL(0);
            }
            if ctx.fallback.is_none() {
                ctx.fallback = Some(hwnd);
            }
        }
        BOOL(1)
    }

    let mut ctx = FindWin {
        hint: workspace_hint.trim().to_lowercase(),
        found: None,
        fallback: None,
    };

    unsafe {
        let _ = EnumWindows(Some(enum_cb), LPARAM(&mut ctx as *mut FindWin as isize));
        if let Some(target) = ctx.found.or(ctx.fallback) {
            let _ = ShowWindow(target, SW_RESTORE);
            let _ = SetForegroundWindow(target);
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn install_global_antigravity_hook(shim_exe_path: &Path) -> Result<String, String> {
    let home = std::env::var("USERPROFILE").map_err(|e| e.to_string())?;
    let config_dir = PathBuf::from(home).join(".gemini").join("config");
    std::fs::create_dir_all(&config_dir).map_err(|e| e.to_string())?;
    let hooks_path = config_dir.join("hooks.json");

    let mut root: Value = if hooks_path.exists() {
        let mut s = String::new();
        File::open(&hooks_path)
            .and_then(|mut f| f.read_to_string(&mut s))
            .map_err(|e| e.to_string())?;
        serde_json::from_str(&s).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    let cmd_str = format!("\"{}\"", shim_exe_path.display());
    root["navisle-island-bridge"] = serde_json::json!({
        "enabled": true,
        "PreInvocation": [
            { "type": "command", "command": cmd_str, "timeout": 5 }
        ],
        "PreToolUse": [
            {
                "matcher": "update_focus|update_steps|ask_question",
                "hooks": [
                    { "type": "command", "command": cmd_str, "timeout": 5 }
                ]
            }
        ],
        "Stop": [
            { "type": "command", "command": cmd_str, "timeout": 5 }
        ]
    });

    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    let mut out = File::create(&hooks_path).map_err(|e| e.to_string())?;
    out.write_all(pretty.as_bytes()).map_err(|e| e.to_string())?;
    Ok(hooks_path.display().to_string())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
