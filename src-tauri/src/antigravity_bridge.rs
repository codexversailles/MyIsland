use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmMemberInfo {
    pub name: String,
    pub role: String,
    pub state: String, // "working" | "waiting" | "stopped" | "killed"
    pub task: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmMessageInfo {
    pub seq: u64,
    pub from: String,
    pub to: String,
    pub snippet: String,
    pub is_done: bool,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmSnapshot {
    pub active: bool,
    pub title: String,
    pub members: Vec<SwarmMemberInfo>,
    pub recent_messages: Vec<SwarmMessageInfo>,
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
    pub swarm: Option<SwarmSnapshot>,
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
            swarm: None,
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
        })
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
                    if let Ok(mut st) = bridge.snapshot.lock() {
                        let transitioned_done =
                            st.status == "working" && brain_snap.status == "idle" && insp.is_turn_complete;
                        if transitioned_done {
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
                    let _ = app.emit("island://antigravity", &brain_snap);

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

            tokio::time::sleep(Duration::from_millis(850)).await;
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
            if let Ok(mut ws) = bridge.working_since_unix.lock() {
                if ws.is_none() {
                    *ws = Some(now);
                }
            }
            if let Ok(mut snap) = bridge.snapshot.lock() {
                snap.connected = true;
                snap.status = "working".into();
                snap.conversation_id = conv_id;
                snap.workspace_name = workspace;
                if let Some(inp) = val.get("lastUserInput").and_then(|v| v.as_str()) {
                    if !inp.trim().is_empty() {
                        snap.focus_text = truncate_str(inp.trim(), 68);
                    }
                }
                let _ = app.emit("island://antigravity", snap.clone());
            }
            "{}".into()
        }
        "PreToolUse" => {
            let tool_name = val
                .pointer("/toolCall/name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if tool_name == "update_focus" {
                if let Some(focus) = val.pointer("/toolCall/args/focus").and_then(|v| v.as_str()) {
                    if let Ok(mut snap) = bridge.snapshot.lock() {
                        snap.connected = true;
                        snap.status = "working".into();
                        snap.workspace_name = workspace;
                        snap.focus_text = focus.to_string();
                        let _ = app.emit("island://antigravity", snap.clone());
                    }
                }
            }
            r#"{"decision":"allow"}"#.into()
        }
        "Stop" => {
            if let Ok(mut ws) = bridge.working_since_unix.lock() {
                *ws = None;
            }
            if let Ok(mut snap) = bridge.snapshot.lock() {
                snap.status = "idle".into();
                snap.elapsed_sec = 0;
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
}

fn inspect_latest_antigravity_brain(bridge: &SharedAntigravityBridge) -> Option<BrainInspection> {
    let home = std::env::var("USERPROFILE").ok()?;
    let brain_root = PathBuf::from(home).join(".gemini").join("antigravity").join("brain");
    if !brain_root.exists() {
        return None;
    }

    let mut latest_transcript: Option<(PathBuf, SystemTime, String)> = None;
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
                if latest_transcript
                    .as_ref()
                    .map(|(_, best_t, _)| mtime > *best_t)
                    .unwrap_or(true)
                {
                    latest_transcript = Some((tp, mtime, conv_id));
                }
            }
        }
    }

    let (tp_path, mtime, conv_id) = latest_transcript?;
    let age_secs = SystemTime::now()
        .duration_since(mtime)
        .map(|d| d.as_secs())
        .unwrap_or(9999);

    let tail_lines = read_tail_lines(&tp_path, 45)?;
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
    let mut activity_lines: Vec<String> = Vec::new();

    for line in &tail_lines {
        let Ok(obj) = serde_json::from_str::<Value>(line) else { continue };

        if let Some(content) = obj.get("content").and_then(|v| v.as_str()) {
            last_step_content_lc = content.chars().take(160).collect::<String>().to_lowercase();
            if workspace_path.is_empty() {
                if let Some((full_p, base_n)) = extract_workspace_from_text(content) {
                    workspace_path = full_p;
                    workspace_name = base_n;
                }
            }
        } else {
            last_step_content_lc.clear();
        }

        if let Some(idx) = obj.get("step_index").and_then(|v| v.as_u64()) {
            last_step_index = idx;
        }
        if let Some(step_type) = obj.get("type").and_then(|v| v.as_str()) {
            last_step_type = step_type.to_string();
        }
        if let Some(st) = obj.get("status").and_then(|v| v.as_str()) {
            last_step_status = st.to_string();
        }

        if let Some(thought) = obj.get("thinking").and_then(|v| v.as_str()) {
            if let Some(clean) = thought
                .lines()
                .map(|l| l.trim())
                .rev()
                .find(|l| l.len() > 8 && !l.starts_with("```"))
            {
                let snippet = format!("~ {}", truncate_str(clean, 48));
                if activity_lines.last().map(|s| s.as_str()) != Some(snippet.as_str()) {
                    activity_lines.push(snippet);
                }
            }
        }

        let tcs_opt = obj.get("tool_calls").and_then(|v| v.as_array());
        last_has_tool_calls = tcs_opt.map(|a| !a.is_empty()).unwrap_or(false);
        last_tool_is_long_cmd = false;

        if let Some(tcs) = tcs_opt {
            for tc in tcs {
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

                if !name.is_empty() && !name.contains("update_focus") && !name.contains("update_steps") {
                    let detail = parsed_args
                        .get("toolSummary")
                        .or_else(|| parsed_args.get("CommandLine"))
                        .or_else(|| parsed_args.get("Path"))
                        .and_then(|v| v.as_str())
                        .map(|s| {
                            if s.contains('\\') || s.contains('/') {
                                extract_basename(s)
                            } else {
                                truncate_str(s, 32)
                            }
                        })
                        .unwrap_or_default();
                    let short_name = name.split(':').last().unwrap_or(name);
                    let entry = if detail.is_empty() {
                        format!("$ {}", short_name)
                    } else {
                        format!("$ {} · {}", short_name, detail)
                    };
                    if activity_lines.last().map(|s| s.as_str()) != Some(entry.as_str()) {
                        activity_lines.push(truncate_str(&entry, 52));
                    }
                }

                if name.contains("update_focus") {
                    if let Some(f) = parsed_args.get("focus").and_then(|v| v.as_str()) {
                        focus_text = f.to_string();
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
                            .and_then(|v| v.as_str())
                            .unwrap_or("Antigravity has a question")
                            .to_string();
                        let opts = first_q
                            .get("options")
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|o| o.as_str())
                                    .map(|label| AgentOption {
                                        label: label.to_string(),
                                        description: String::new(),
                                    })
                                    .collect::<Vec<_>>()
                            })
                            .unwrap_or_default();
                        pending_question = Some((q_str, opts));
                    }
                }
            }
        } else if last_step_type == "USER_INPUT" {
            pending_question = None;
        }
    }

    let now = now_secs();
    let st_upper = last_step_status.to_uppercase();
    let is_turn_complete = last_step_type == "PLANNER_RESPONSE"
        && st_upper == "DONE"
        && !last_has_tool_calls;

    let is_turn_stopped = matches!(
        st_upper.as_str(),
        "CANCELLED" | "CANCELED" | "ERROR" | "FAILED" | "STOPPED" | "ABORTED" | "INTERRUPTED"
    ) || ((last_step_type == "SYSTEM" || last_step_type == "GENERIC")
        && (last_step_content_lc.contains("cancelled")
            || last_step_content_lc.contains("canceled")
            || last_step_content_lc.contains("interrupted by user")
            || last_step_content_lc.contains("user stopped")));

    // Long commands (builds) get a 180s grace window; normal steps drop quietly to idle after 35s of silence
    let active_timeout = if last_tool_is_long_cmd { 180 } else { 35 };

    let swarm = inspect_active_swarm(&brain_root, &conv_id);
    let any_swarm_worker_working = swarm
        .as_ref()
        .map(|s| s.members.iter().any(|m| m.role == "worker" && m.state == "working"))
        .unwrap_or(false);

    let base_status = if is_turn_stopped || is_turn_complete {
        "idle"
    } else if age_secs < 90 && pending_question.is_some() {
        "asking"
    } else if age_secs < active_timeout {
        "working"
    } else {
        "idle"
    };

    let status = if base_status != "asking" && any_swarm_worker_working {
        "working"
    } else {
        base_status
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

    let recent_activity: Vec<String> = if activity_lines.len() > 3 {
        activity_lines[activity_lines.len() - 3..].to_vec()
    } else {
        activity_lines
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
            activity_lines: recent_activity,
            swarm,
        },
        is_turn_complete,
        step_index: last_step_index,
    })
}

pub fn inspect_active_swarm(brain_root: &Path, active_conv_id: &str) -> Option<SwarmSnapshot> {
    let now = SystemTime::now();
    let mut direct_match: Option<(PathBuf, Value, SystemTime)> = None;
    let mut recent_match: Option<(PathBuf, Value, SystemTime)> = None;

    for entry in std::fs::read_dir(brain_root).ok()?.flatten() {
        let conv_dir = entry.path();
        if !conv_dir.is_dir() {
            continue;
        }
        let coord_conv_id = conv_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let swarm_dir = conv_dir.join(".system_generated").join("swarm");
        let members_path = swarm_dir.join("members.json");
        if !members_path.exists() {
            continue;
        }

        let members_mtime = std::fs::metadata(&members_path)
            .and_then(|m| m.modified())
            .ok();
        let board_mtime = std::fs::metadata(swarm_dir.join("board.jsonl"))
            .and_then(|m| m.modified())
            .ok();
        let latest_mtime = match (members_mtime, board_mtime) {
            (Some(a), Some(b)) => a.max(b),
            (Some(a), None) => a,
            (None, Some(b)) => b,
            (None, None) => continue,
        };

        let Ok(raw_members) = std::fs::read_to_string(&members_path) else {
            continue;
        };
        let Ok(members_val) = serde_json::from_str::<Value>(&raw_members) else {
            continue;
        };

        let is_direct = !active_conv_id.is_empty()
            && (coord_conv_id == active_conv_id
                || members_val
                    .get("members")
                    .and_then(|v| v.as_object())
                    .map(|map| {
                        map.values().any(|m| {
                            m.get("conversation_id")
                                .and_then(|v| v.as_str())
                                == Some(active_conv_id)
                        })
                    })
                    .unwrap_or(false));

        if is_direct {
            let replace = direct_match
                .as_ref()
                .map(|(_, _, best_t)| latest_mtime > *best_t)
                .unwrap_or(true);
            if replace {
                direct_match = Some((swarm_dir, members_val, latest_mtime));
            }
        } else {
            let age_secs = now
                .duration_since(latest_mtime)
                .map(|d| d.as_secs())
                .unwrap_or(u64::MAX);
            if age_secs <= 600 {
                let replace = recent_match
                    .as_ref()
                    .map(|(_, _, best_t)| latest_mtime > *best_t)
                    .unwrap_or(true);
                if replace {
                    recent_match = Some((swarm_dir, members_val, latest_mtime));
                }
            }
        }
    }

    let (swarm_dir, members_val, _) = direct_match.or(recent_match)?;

    let plan_val: Option<Value> = std::fs::read_to_string(swarm_dir.join("plan.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok());
    let tasks_map = plan_val
        .as_ref()
        .and_then(|v| v.get("tasks"))
        .and_then(|v| v.as_object());

    let title = members_val
        .get("title")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            plan_val
                .as_ref()
                .and_then(|v| v.pointer("/goal/title"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("Swarm")
        .to_string();

    let mut members: Vec<SwarmMemberInfo> = Vec::new();
    if let Some(map) = members_val.get("members").and_then(|v| v.as_object()) {
        for (name, m) in map {
            if name == "monitor" || name.starts_with("monitor-") {
                continue;
            }
            let role = m
                .get("role")
                .and_then(|v| v.as_str())
                .unwrap_or("worker")
                .to_string();
            let killed = m.get("killed").and_then(|v| v.as_bool()).unwrap_or(false);
            let phase = m.get("phase").and_then(|v| v.as_str()).unwrap_or("");
            let wake_mode = m.get("wake_mode").and_then(|v| v.as_str()).unwrap_or("");
            let state = if killed || phase == "KILLED" {
                "killed"
            } else if phase == "RUNNING" && wake_mode == "working" {
                "working"
            } else if phase == "RUNNING" {
                "waiting"
            } else {
                "stopped"
            };
            let task = tasks_map
                .and_then(|t| t.get(name))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .unwrap_or_default();

            members.push(SwarmMemberInfo {
                name: name.clone(),
                role,
                state: state.to_string(),
                task,
            });
        }
    }

    members.sort_by(|a, b| {
        let a_coord = a.name == "coordinator" || a.role == "coordinator";
        let b_coord = b.name == "coordinator" || b.role == "coordinator";
        b_coord.cmp(&a_coord).then_with(|| a.name.cmp(&b.name))
    });

    let mut recent_messages: Vec<SwarmMessageInfo> = Vec::new();
    let mut last_msg_has_mention = false;
    let board_path = swarm_dir.join("board.jsonl");
    if let Some(lines) = read_tail_lines(&board_path, 32) {
        let non_empty: Vec<&str> = lines
            .iter()
            .map(|l| l.trim())
            .filter(|l| !l.is_empty())
            .collect();
        let start = non_empty.len().saturating_sub(6);
        for line in &non_empty[start..] {
            let Ok(obj) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let seq = obj.get("seq").and_then(|v| v.as_u64()).unwrap_or(0);
            let from = obj
                .get("agent")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let kind = obj
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("post")
                .to_string();
            let text = obj.get("text").and_then(|v| v.as_str()).unwrap_or("");
            let is_done = text.contains("[done]");

            let trimmed = text.trim_start();
            let (to, has_mention, after_mention) = if let Some(rest) = trimmed.strip_prefix('@') {
                let token_end = rest
                    .find(|c: char| {
                        c.is_whitespace() || matches!(c, ':' | ',' | ';' | ')' | ']' | '>')
                    })
                    .unwrap_or(rest.len());
                let target = &rest[..token_end];
                if !target.is_empty() {
                    let remainder = rest[token_end..]
                        .trim_start_matches(|c: char| c.is_whitespace() || c == ':' || c == ',');
                    (target.to_string(), true, remainder)
                } else {
                    ("all".to_string(), false, trimmed)
                }
            } else {
                ("all".to_string(), false, trimmed)
            };

            let stripped = after_mention
                .replace("[done]", " ")
                .replace('`', "")
                .replace(['\r', '\n'], " ");
            let collapsed = stripped.split_whitespace().collect::<Vec<_>>().join(" ");
            let snippet = if collapsed.chars().count() <= 76 {
                collapsed
            } else {
                truncate_str(&collapsed, 75)
            };

            last_msg_has_mention = has_mention;
            recent_messages.push(SwarmMessageInfo {
                seq,
                from,
                to,
                snippet,
                is_done,
                kind,
            });
        }
    }

    let has_live_worker = members
        .iter()
        .any(|m| m.role == "worker" && m.state != "killed");
    let any_worker_working = members
        .iter()
        .any(|m| m.role == "worker" && m.state == "working");
    let last_is_coord_final_done = recent_messages
        .last()
        .map(|m| m.from == "coordinator" && m.is_done && !last_msg_has_mention)
        .unwrap_or(false);

    let active = has_live_worker && (!last_is_coord_final_done || any_worker_working);
    if active {
        Some(SwarmSnapshot {
            active: true,
            title,
            members,
            recent_messages,
        })
    } else {
        None
    }
}

fn read_tail_lines(path: &Path, max_lines: usize) -> Option<Vec<String>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let read_from = len.saturating_sub(131_072);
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

    let (workspace_dir, active_conv_id) = bridge
        .snapshot
        .lock()
        .ok()
        .map(|s| {
            let dir = if !s.workspace_path.is_empty() && Path::new(&s.workspace_path).exists() {
                s.workspace_path.clone()
            } else {
                std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into())
            };
            (dir, s.conversation_id.clone())
        })
        .unwrap_or_else(|| {
            (
                std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into()),
                String::new(),
            )
        });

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
    if let Ok(mut snap) = bridge.snapshot.lock() {
        snap.connected = true;
        snap.status = "working".into();
        snap.focus_text = truncate_str(&clean_prompt, 72);
        snap.elapsed_sec = 0;
        snap.prompt_error = None;
        snap.can_stop = true;
        snap.can_revert = false;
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
