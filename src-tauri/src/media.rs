use crate::audio::{extract_exe_icon_data_url, list_active_audio_peaks};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;
use windows::Foundation::TimeSpan;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession, GlobalSystemMediaTransportControlsSessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackInfo,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus,
};
use windows::Media::MediaPlaybackAutoRepeatMode;
use windows::Storage::Streams::{DataReader, IRandomAccessStreamReference};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, KEYEVENTF_KEYUP, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaSnapshot {
    pub has_session: bool,
    pub source_type: String, // "web-bridge" | "smtc" | "wasapi-window" | "none"
    pub source_app: String,
    pub title: String,
    pub artist: String,
    pub artwork_url: Option<String>,
    pub playing: bool,
    pub elapsed_sec: f64,
    pub duration_sec: f64,
    pub shuffle: bool,
    pub repeat_mode: String, // "off" | "all" | "track"
    pub audio_peak: f32,
}

impl Default for MediaSnapshot {
    fn default() -> Self {
        Self {
            has_session: false,
            source_type: "none".into(),
            source_app: String::new(),
            title: String::new(),
            artist: String::new(),
            artwork_url: None,
            playing: false,
            elapsed_sec: 0.0,
            duration_sec: 0.0,
            shuffle: false,
            repeat_mode: "off".into(),
            audio_peak: 0.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebBridgeFrame {
    pub tab_id: i64,
    pub site: String,
    pub title: String,
    pub artist: String,
    pub artwork_url: Option<String>,
    pub playing: bool,
    pub elapsed_sec: f64,
    pub duration_sec: f64,
    pub shuffle: bool,
    pub repeat_mode: String,
    #[serde(skip, default = "Instant::now")]
    pub updated_at: Instant,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebMediaCommand {
    pub action: String, // "playPause" | "next" | "previous" | "seek" | "toggleShuffle" | "cycleRepeat"
    pub value: Option<f64>,
    pub tab_id: Option<i64>,
}

#[derive(Debug, Default)]
struct FallbackTimelineState {
    track_key: String,
    playing: bool,
    anchor_pos: f64,
    anchor_instant: Option<Instant>,
    last_raw_pos: f64,
}

pub struct MediaEngineState {
    pub web_tabs: Mutex<HashMap<i64, WebBridgeFrame>>,
    pub artwork_cache: Mutex<HashMap<String, Option<String>>>,
    pub ws_cmd_tx: broadcast::Sender<String>,
    pub latest_snapshot: Mutex<MediaSnapshot>,
    fallback_timeline: Mutex<FallbackTimelineState>,
}

pub type SharedMediaEngine = Arc<MediaEngineState>;

impl MediaEngineState {
    pub fn new() -> SharedMediaEngine {
        let (ws_cmd_tx, _) = broadcast::channel(32);
        Arc::new(Self {
            web_tabs: Mutex::new(HashMap::new()),
            artwork_cache: Mutex::new(HashMap::new()),
            ws_cmd_tx,
            latest_snapshot: Mutex::new(MediaSnapshot::default()),
            fallback_timeline: Mutex::new(FallbackTimelineState::default()),
        })
    }
}

pub fn spawn_media_engine(app: AppHandle, engine: SharedMediaEngine) {
    // 1. Spawn WebSocket server on ws://127.0.0.1:47821 for Chrome/Edge/Brave web player companion
    let ws_engine = engine.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind("127.0.0.1:47821").await else {
            return;
        };
        while let Ok((stream, _)) = listener.accept().await {
            let eng = ws_engine.clone();
            let mut cmd_rx = eng.ws_cmd_tx.subscribe();
            tauri::async_runtime::spawn(async move {
                let Ok(ws) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                let (mut write, mut read) = ws.split();
                loop {
                    tokio::select! {
                        msg = read.next() => {
                            match msg {
                                Some(Ok(Message::Text(txt))) => {
                                    if let Ok(mut frame) = serde_json::from_str::<WebBridgeFrame>(&txt) {
                                        frame.updated_at = Instant::now();
                                        if let Ok(mut tabs) = eng.web_tabs.lock() {
                                            if frame.title.trim().is_empty() && !frame.playing {
                                                tabs.remove(&frame.tab_id);
                                            } else {
                                                tabs.insert(frame.tab_id, frame);
                                            }
                                        }
                                    }
                                }
                                Some(Ok(Message::Close(_))) | None => break,
                                _ => {}
                            }
                        }
                        Ok(outbound) = cmd_rx.recv() => {
                            if write.send(Message::Text(outbound.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                }
            });
        }
    });

    // 2. Spawn Multi-Session SMTC + WASAPI + WebBridge fusion loop
    tauri::async_runtime::spawn(async move {
        loop {
            let snap = tokio::task::spawn_blocking({
                let eng = engine.clone();
                move || poll_universal_media(&eng)
            })
            .await
            .unwrap_or_default();

            let is_playing = snap.playing;
            if let Ok(mut latest) = engine.latest_snapshot.lock() {
                *latest = snap.clone();
            }
            let _ = app.emit("island://media", &snap);

            // 180ms tick while playing for smooth timeline & 5-bar WASAPI peak; 700ms when idle/paused
            let delay = if is_playing { 180 } else { 700 };
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
    });
}

fn poll_universal_media(engine: &SharedMediaEngine) -> MediaSnapshot {
    let peaks = list_active_audio_peaks();
    let max_browser_peak = peaks
        .iter()
        .filter(|(_, exe, _, _)| {
            exe.contains("chrome")
                || exe.contains("msedge")
                || exe.contains("brave")
                || exe.contains("firefox")
                || exe.contains("opera")
                || exe.contains("vivaldi")
        })
        .map(|(_, _, _, p)| *p)
        .fold(0.0_f32, f32::max);

    // Prune stale web bridge tabs (>12s without heartbeat) and find best web frame
    let best_web: Option<WebBridgeFrame> = engine.web_tabs.lock().ok().and_then(|mut tabs| {
        tabs.retain(|_, f| f.updated_at.elapsed() < Duration::from_secs(12));
        tabs.values()
            .max_by_key(|f| (f.playing as i32, f.updated_at))
            .cloned()
    });

    // Query all Windows SMTC sessions
    let best_smtc = query_best_smtc_session(engine, &peaks);

    // Arbitrate between Web Bridge (Spotify Web / YouTube Web) and Native SMTC (Spotify Desktop / VLC / Browser SMTC)
    if let Some(ref wf) = best_web {
        let smtc_non_browser_playing = best_smtc
            .as_ref()
            .map(|(s, _)| s.playing && !is_browser_aumid(&s.source_app))
            .unwrap_or(false);

        if wf.playing
            || (!smtc_non_browser_playing && best_smtc.is_none())
            || (!smtc_non_browser_playing
                && is_browser_smtc_match(best_smtc.as_ref().map(|(s, _)| s), wf))
        {
            let fallback_art = best_smtc.as_ref().and_then(|(s, _)| s.artwork_url.clone());
            let duration_sec = wf.duration_sec.max(0.0);
            let mut elapsed_sec = wf.elapsed_sec.max(0.0);
            let has_live = wf.playing && (elapsed_sec > 0.0 || duration_sec > 0.0);
            if has_live {
                elapsed_sec += wf.updated_at.elapsed().as_secs_f64();
            }
            if duration_sec > 0.0 {
                elapsed_sec = elapsed_sec.min(duration_sec);
            }
            let mut snap = MediaSnapshot {
                has_session: true,
                source_type: "web-bridge".into(),
                source_app: wf.site.clone(),
                title: wf.title.clone(),
                artist: wf.artist.clone(),
                artwork_url: wf.artwork_url.clone().or(fallback_art),
                playing: wf.playing,
                elapsed_sec,
                duration_sec,
                shuffle: wf.shuffle,
                repeat_mode: wf.repeat_mode.clone(),
                audio_peak: if wf.playing { max_browser_peak.max(0.32) } else { 0.0 },
            };
            if let Ok(mut tl) = engine.fallback_timeline.lock() {
                reconcile_elapsed(&mut tl, &mut snap, has_live);
            }
            return snap;
        }
    }

    if let Some((mut smtc_snap, has_live)) = best_smtc {
        if let Ok(mut tl) = engine.fallback_timeline.lock() {
            reconcile_elapsed(&mut tl, &mut smtc_snap, has_live);
        }
        return smtc_snap;
    }

    // Layer 1 Fallback: Raw WASAPI audio-producing window when an app/player emits sound without SMTC
    if let Some((pid, exe, app_name, peak)) = peaks
        .into_iter()
        .filter(|(_, _, _, p)| *p > 0.006)
        .max_by(|a, b| a.3.partial_cmp(&b.3).unwrap_or(std::cmp::Ordering::Equal))
    {
        if let Some(win_title) = find_window_title_for_pid(pid) {
            let (clean_title, subtitle) = parse_window_media_title(&win_title, &app_name);
            let mut snap = MediaSnapshot {
                has_session: true,
                source_type: "wasapi-window".into(),
                source_app: app_name,
                title: clean_title,
                artist: subtitle,
                artwork_url: extract_exe_icon_data_url(&exe),
                playing: true,
                elapsed_sec: 0.0,
                duration_sec: 0.0,
                shuffle: false,
                repeat_mode: "off".into(),
                audio_peak: peak,
            };
            if let Ok(mut tl) = engine.fallback_timeline.lock() {
                reconcile_elapsed(&mut tl, &mut snap, false);
            }
            return snap;
        }
    }

    let mut empty = MediaSnapshot::default();
    if let Ok(mut tl) = engine.fallback_timeline.lock() {
        reconcile_elapsed(&mut tl, &mut empty, false);
    }
    empty
}

fn reconcile_elapsed(
    state: &mut FallbackTimelineState,
    snap: &mut MediaSnapshot,
    has_live_extrapolation: bool,
) {
    if !snap.has_session {
        *state = FallbackTimelineState::default();
        return;
    }

    let track_key = format!(
        "{}|{}|{}|{}",
        snap.source_type, snap.source_app, snap.title, snap.artist
    );
    let now = Instant::now();
    let raw_pos = snap.elapsed_sec.max(0.0);

    // Track changed -> reset internal timer anchor
    if track_key != state.track_key {
        state.track_key = track_key;
        state.playing = snap.playing;
        state.last_raw_pos = raw_pos;
        if snap.playing {
            state.anchor_pos = raw_pos;
            state.anchor_instant = Some(now);
        } else {
            state.anchor_pos = 0.0;
            state.anchor_instant = None;
        }
        snap.elapsed_sec = if snap.duration_sec > 0.0 {
            raw_pos.clamp(0.0, snap.duration_sec)
        } else {
            raw_pos
        };
        return;
    }

    // Paused -> reset fallback timer as required, preserve player-reported paused position
    if !snap.playing {
        state.playing = false;
        state.anchor_pos = 0.0;
        state.anchor_instant = None;
        state.last_raw_pos = raw_pos;
        snap.elapsed_sec = if snap.duration_sec > 0.0 {
            raw_pos.clamp(0.0, snap.duration_sec)
        } else {
            raw_pos
        };
        return;
    }

    // Resumed from pause -> establish fresh anchor
    if !state.playing {
        state.playing = true;
        state.anchor_pos = raw_pos;
        state.anchor_instant = Some(now);
        state.last_raw_pos = raw_pos;
        snap.elapsed_sec = if snap.duration_sec > 0.0 {
            raw_pos.clamp(0.0, snap.duration_sec)
        } else {
            raw_pos
        };
        return;
    }

    // Playing on the same track:
    // If source is actively advancing (live LastUpdatedTime/web-bridge extrapolation with non-stuck pos),
    // trust it and keep the anchor synced.
    let raw_moved = (raw_pos - state.last_raw_pos).abs() >= 0.05;
    if has_live_extrapolation && (raw_pos > 0.05 || raw_moved) {
        let clamped = if snap.duration_sec > 0.0 {
            raw_pos.clamp(0.0, snap.duration_sec)
        } else {
            raw_pos
        };
        state.anchor_pos = clamped;
        state.anchor_instant = Some(now);
        state.last_raw_pos = raw_pos;
        snap.elapsed_sec = clamped;
    } else if !has_live_extrapolation && raw_moved && raw_pos > 0.05 {
        // Player pushed a new explicit Position without LastUpdatedTime (e.g. periodic update or seek)
        let clamped = if snap.duration_sec > 0.0 {
            raw_pos.clamp(0.0, snap.duration_sec)
        } else {
            raw_pos
        };
        state.anchor_pos = clamped;
        state.anchor_instant = Some(now);
        state.last_raw_pos = raw_pos;
        snap.elapsed_sec = clamped;
    } else {
        // Player reports Playing with a stuck 0 (or frozen) Position -> advance via internal elapsed timer
        let delta = state
            .anchor_instant
            .map(|t| t.elapsed().as_secs_f64())
            .unwrap_or(0.0);
        let mut computed = (state.anchor_pos + delta).max(0.0);
        if snap.duration_sec > 0.0 {
            computed = computed.min(snap.duration_sec);
        }
        snap.elapsed_sec = computed;
    }
}

fn is_browser_aumid(source: &str) -> bool {
    let s = source.to_lowercase();
    s.contains("chrome")
        || s.contains("msedge")
        || s.contains("edge")
        || s.contains("brave")
        || s.contains("firefox")
        || s.contains("opera")
}

fn is_browser_smtc_match(smtc: Option<&MediaSnapshot>, wf: &WebBridgeFrame) -> bool {
    match smtc {
        Some(s) => is_browser_aumid(&s.source_app) || s.title == wf.title,
        None => true,
    }
}

fn query_best_smtc_session(
    engine: &SharedMediaEngine,
    peaks: &[(u32, String, String, f32)],
) -> Option<(MediaSnapshot, bool)> {
    let mgr = GlobalSystemMediaTransportControlsSessionManager::RequestAsync()
        .ok()?
        .get()
        .ok()?;
    let sessions = mgr.GetSessions().ok()?;
    let count = sessions.Size().ok()?;
    if count == 0 {
        return None;
    }

    let current_aumid = mgr
        .GetCurrentSession()
        .ok()
        .and_then(|c| c.SourceAppUserModelId().ok())
        .map(|h| h.to_string())
        .unwrap_or_default();

    let mut best_score = i32::MIN;
    let mut best_session: Option<(GlobalSystemMediaTransportControlsSession, f32, bool)> = None;

    for i in 0..count {
        let Ok(sess) = sessions.GetAt(i) else { continue };
        let aumid = sess
            .SourceAppUserModelId()
            .map(|s| s.to_string())
            .unwrap_or_default();
        let aumid_lower = aumid.to_lowercase();

        let pb_info = sess.GetPlaybackInfo().ok();
        let is_playing = pb_info
            .as_ref()
            .and_then(|p| p.PlaybackStatus().ok())
            .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
            .unwrap_or(false);

        let matching_peak = peaks
            .iter()
            .filter(|(_, exe, name, _)| {
                let n = name.to_lowercase();
                aumid_lower.contains(&n)
                    || (aumid_lower.contains("chrome") && exe.contains("chrome"))
                    || (aumid_lower.contains("edge") && exe.contains("msedge"))
                    || (aumid_lower.contains("spotify") && exe.contains("spotify"))
                    || (aumid_lower.contains("firefox") && exe.contains("firefox"))
            })
            .map(|(_, _, _, p)| *p)
            .fold(0.0_f32, f32::max);

        let mut score = 0;
        if is_playing {
            score += 100;
        }
        if matching_peak > 0.002 {
            score += 60;
        }
        if aumid == current_aumid {
            score += 15;
        }

        if score > best_score {
            best_score = score;
            best_session = Some((sess, matching_peak, is_playing));
        }
    }

    let (session, matched_peak, is_playing) = best_session?;
    let props = session.TryGetMediaPropertiesAsync().ok()?.get().ok()?;
    let title = props.Title().map(|s| s.to_string()).unwrap_or_default();
    if title.trim().is_empty() {
        return None;
    }
    let artist = props.Artist().map(|s| s.to_string()).unwrap_or_default();
    let source_app = session
        .SourceAppUserModelId()
        .map(|s| s.to_string())
        .unwrap_or_default();

    let pb_info = session.GetPlaybackInfo().ok();
    let shuffle = pb_info
        .as_ref()
        .and_then(|p| p.IsShuffleActive().ok())
        .and_then(|r| r.Value().ok())
        .unwrap_or(false);

    let repeat_mode = pb_info
        .as_ref()
        .and_then(|p| p.AutoRepeatMode().ok())
        .and_then(|r| r.Value().ok())
        .map(|m| match m {
            MediaPlaybackAutoRepeatMode::Track => "track",
            MediaPlaybackAutoRepeatMode::List => "all",
            _ => "off",
        })
        .unwrap_or("off")
        .to_string();

    let (elapsed_sec, duration_sec, has_live_extrapolation) =
        compute_smtc_timeline(&session, pb_info.as_ref(), is_playing);

    let art_key = format!("{}|{}|{}", source_app, title, artist);
    let artwork_url = {
        let cached = engine
            .artwork_cache
            .lock()
            .ok()
            .and_then(|c| c.get(&art_key).cloned());
        match cached {
            Some(v) => v,
            None => {
                let decoded = props
                    .Thumbnail()
                    .ok()
                    .and_then(|thumb| read_stream_to_data_url(&thumb));
                if let Ok(mut guard) = engine.artwork_cache.lock() {
                    if guard.len() > 24 {
                        guard.clear();
                    }
                    guard.insert(art_key, decoded.clone());
                }
                decoded
            }
        }
    };

    Some((
        MediaSnapshot {
            has_session: true,
            source_type: "smtc".into(),
            source_app,
            title,
            artist,
            artwork_url,
            playing: is_playing,
            elapsed_sec,
            duration_sec,
            shuffle,
            repeat_mode,
            audio_peak: if is_playing { matched_peak.max(0.3) } else { 0.0 },
        },
        has_live_extrapolation,
    ))
}

fn compute_smtc_timeline(
    session: &GlobalSystemMediaTransportControlsSession,
    pb_info: Option<&GlobalSystemMediaTransportControlsSessionPlaybackInfo>,
    is_playing: bool,
) -> (f64, f64, bool) {
    let Ok(tl) = session.GetTimelineProperties() else {
        return (0.0, 0.0, false);
    };

    let start = tl.StartTime().map(|t| t.Duration).unwrap_or(0);
    let end = tl.EndTime().map(|t| t.Duration).unwrap_or(0);
    let pos = tl.Position().map(|t| t.Duration).unwrap_or(0);

    let dur_s = ((end - start).max(0) as f64) / 10_000_000.0;
    let mut pos_s = ((pos - start).max(0) as f64) / 10_000_000.0;

    let rate = pb_info
        .and_then(|p| p.PlaybackRate().ok())
        .and_then(|r| r.Value().ok())
        .filter(|r| r.is_finite() && *r > 0.0 && *r <= 4.0)
        .unwrap_or(1.0);

    // Only extrapolate LastUpdatedTime when the player actually populated timeline bounds or position
    let has_timeline_data = end > start || pos > start;
    let mut has_live_extrapolation = false;

    if is_playing && has_timeline_data {
        if let Ok(updated) = tl.LastUpdatedTime() {
            // Windows DateTime UniversalTime is 100ns ticks since 1601-01-01 00:00:00 UTC
            const UNIX_EPOCH_100NS: i64 = 116_444_736_000_000_000;
            if updated.UniversalTime > UNIX_EPOCH_100NS {
                let updated_unix_ms = (updated.UniversalTime - UNIX_EPOCH_100NS) / 10_000;
                let now_ms = chrono::Utc::now().timestamp_millis();
                let delta_ms = now_ms - updated_unix_ms;
                // Allow slight future clock skew (-5s) and long tracks/podcasts up to 12 hours
                if delta_ms >= -5_000 && delta_ms <= 12 * 3600 * 1000 {
                    let delta_s = (delta_ms.max(0) as f64) / 1000.0;
                    pos_s += delta_s * rate;
                    has_live_extrapolation = true;
                }
            }
        }
    }

    if dur_s > 0.0 {
        pos_s = pos_s.clamp(0.0, dur_s);
    } else {
        pos_s = pos_s.max(0.0);
    }

    (pos_s, dur_s, has_live_extrapolation)
}

fn read_stream_to_data_url(thumb_ref: &IRandomAccessStreamReference) -> Option<String> {
    let stream = thumb_ref.OpenReadAsync().ok()?.get().ok()?;
    let size = stream.Size().ok()? as u32;
    if size == 0 || size > 4 * 1024 * 1024 {
        return None;
    }
    let content_type = stream
        .ContentType()
        .ok()
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "image/png".to_string());

    let input = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    reader.LoadAsync(size).ok()?.get().ok()?;
    let mut bytes = vec![0u8; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{};base64,{}", content_type, b64))
}

pub fn execute_media_action(
    engine: &SharedMediaEngine,
    action: &str,
    value: Option<f64>,
) -> Result<(), String> {
    if action == "seek" {
        if let Some(sec) = value {
            if let Ok(mut tl) = engine.fallback_timeline.lock() {
                let clamped = sec.max(0.0);
                tl.anchor_pos = clamped;
                tl.anchor_instant = Some(Instant::now());
                tl.last_raw_pos = clamped;
            }
        }
    }

    // 1. If a web-bridge tab is active, dispatch to the browser extension first
    let use_web = engine
        .latest_snapshot
        .lock()
        .map(|s| s.source_type == "web-bridge")
        .unwrap_or(false);

    if use_web {
        let target_tab = engine.web_tabs.lock().ok().and_then(|tabs| {
            tabs.values()
                .max_by_key(|f| (f.playing as i32, f.updated_at))
                .map(|f| f.tab_id)
        });
        let cmd = WebMediaCommand {
            action: action.to_string(),
            value,
            tab_id: target_tab,
        };
        if let Ok(json) = serde_json::to_string(&cmd) {
            let _ = engine.ws_cmd_tx.send(json);
            return Ok(());
        }
    }

    // 2. Otherwise dispatch via WinRT SMTC (or media keys fallback)
    if let Ok(async_mgr) = GlobalSystemMediaTransportControlsSessionManager::RequestAsync() {
        if let Ok(mgr) = async_mgr.get() {
            if let Some(session) = pick_controllable_smtc_session(&mgr) {
                match action {
                    "playPause" => {
                        let _ = session.TryTogglePlayPauseAsync().and_then(|op| op.get());
                        return Ok(());
                    }
                    "next" => {
                        let _ = session.TrySkipNextAsync().and_then(|op| op.get());
                        return Ok(());
                    }
                    "previous" => {
                        let _ = session.TrySkipPreviousAsync().and_then(|op| op.get());
                        return Ok(());
                    }
                    "seek" => {
                        if let Some(sec) = value {
                            let start_ticks = session
                                .GetTimelineProperties()
                                .ok()
                                .and_then(|tl| tl.StartTime().ok())
                                .map(|t| t.Duration)
                                .unwrap_or(0);
                            let ticks = start_ticks + (sec.max(0.0) * 10_000_000.0).round() as i64;
                            let _ = session
                                .TryChangePlaybackPositionAsync(ticks)
                                .and_then(|op| op.get());
                        }
                        return Ok(());
                    }
                    "toggleShuffle" => {
                        let curr = session
                            .GetPlaybackInfo()
                            .ok()
                            .and_then(|p| p.IsShuffleActive().ok())
                            .and_then(|v| v.Value().ok())
                            .unwrap_or(false);
                        let _ = session
                            .TryChangeShuffleActiveAsync(!curr)
                            .and_then(|op| op.get());
                        return Ok(());
                    }
                    "cycleRepeat" => {
                        let curr = session
                            .GetPlaybackInfo()
                            .ok()
                            .and_then(|p| p.AutoRepeatMode().ok())
                            .and_then(|v| v.Value().ok())
                            .unwrap_or(MediaPlaybackAutoRepeatMode::None);
                        let next_mode = match curr {
                            MediaPlaybackAutoRepeatMode::None => MediaPlaybackAutoRepeatMode::List,
                            MediaPlaybackAutoRepeatMode::List => MediaPlaybackAutoRepeatMode::Track,
                            _ => MediaPlaybackAutoRepeatMode::None,
                        };
                        let _ = session
                            .TryChangeAutoRepeatModeAsync(next_mode)
                            .and_then(|op| op.get());
                        return Ok(());
                    }
                    _ => {}
                }
            }
        }
    }

    // 3. Hardware media key fallback for non-SMTC players
    unsafe {
        let vk = match action {
            "playPause" => Some(VK_MEDIA_PLAY_PAUSE.0 as u8),
            "next" => Some(VK_MEDIA_NEXT_TRACK.0 as u8),
            "previous" => Some(VK_MEDIA_PREV_TRACK.0 as u8),
            _ => None,
        };
        if let Some(code) = vk {
            keybd_event(code, 0, Default::default(), 0);
            keybd_event(code, 0, KEYEVENTF_KEYUP, 0);
        }
    }

    Ok(())
}

fn pick_controllable_smtc_session(
    mgr: &GlobalSystemMediaTransportControlsSessionManager,
) -> Option<GlobalSystemMediaTransportControlsSession> {
    if let Ok(sessions) = mgr.GetSessions() {
        let count = sessions.Size().unwrap_or(0);
        for i in 0..count {
            if let Ok(sess) = sessions.GetAt(i) {
                let playing = sess
                    .GetPlaybackInfo()
                    .ok()
                    .and_then(|p| p.PlaybackStatus().ok())
                    .map(|st| st == GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing)
                    .unwrap_or(false);
                if playing {
                    return Some(sess);
                }
            }
        }
    }
    mgr.GetCurrentSession().ok()
}

fn find_window_title_for_pid(target_pid: u32) -> Option<String> {
    struct SearchCtx {
        pid: u32,
        title: Option<String>,
    }
    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam.0 as *mut SearchCtx);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut win_pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut win_pid));
        if win_pid == ctx.pid {
            let len = GetWindowTextLengthW(hwnd);
            if len > 0 {
                let mut buf = vec![0u16; (len + 1) as usize];
                let copied = GetWindowTextW(hwnd, &mut buf);
                if copied > 0 {
                    let text = String::from_utf16_lossy(&buf[..copied as usize]);
                    if !text.trim().is_empty() {
                        ctx.title = Some(text);
                        return BOOL(0);
                    }
                }
            }
        }
        BOOL(1)
    }

    let mut ctx = SearchCtx {
        pid: target_pid,
        title: None,
    };
    unsafe {
        let _ = EnumWindows(Some(enum_proc), LPARAM(&mut ctx as *mut SearchCtx as isize));
    }
    ctx.title
}

fn parse_window_media_title(raw: &str, app_name: &str) -> (String, String) {
    let suffixes = [
        " - Google Chrome",
        " - Microsoft​ Edge",
        " - Microsoft Edge",
        " - Brave",
        " — Mozilla Firefox",
        " - Mozilla Firefox",
    ];
    let mut cleaned = raw.trim().to_string();
    for suf in suffixes {
        if let Some(stripped) = cleaned.strip_suffix(suf) {
            cleaned = stripped.trim().to_string();
        }
    }
    if let Some(yt) = cleaned.strip_suffix(" - YouTube") {
        return (yt.trim().to_string(), "YouTube".to_string());
    }
    if let Some(ytm) = cleaned.strip_suffix(" - YouTube Music") {
        return (ytm.trim().to_string(), "YouTube Music".to_string());
    }
    (cleaned, app_name.to_string())
}

#[allow(dead_code)]
fn _keep_timespan_import(_t: TimeSpan) {}
