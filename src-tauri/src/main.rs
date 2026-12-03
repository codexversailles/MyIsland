#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod antigravity_bridge;
mod audio;
mod clipboard;
mod detach;
mod fullscreen;
mod google_auth;
mod hit_test;
mod inbox;
mod media;
mod overlay;
mod storage;
mod tray;

use antigravity_bridge::{
    focus_antigravity_window, install_global_antigravity_hook, resolve_pending_gate,
    revert_last_workspace_changes, run_gemini_prompt, spawn_antigravity_bridge,
    stop_running_prompt, AntigravityBridgeState, AntigravitySnapshot, SharedAntigravityBridge,
};
use audio::{
    get_mixer_snapshot, set_channel_volume_or_mute, set_master_mute, set_master_volume,
    switch_default_audio_device, MixerSnapshot,
};
use clipboard::{
    paste_clip, spawn_clipboard_listener, write_text_to_clipboard, ClipboardController,
    SharedClipboardController,
};
use detach::{
    begin_detach_session, configure_detach_window, disable_dwm_transitions, hide_detach_window,
    restore_island_after_detach, resume_island_perimeter_drag, update_detach_interaction,
    DetachStartPayload, DetachState, ResumePerimeterPayload, SharedDetachState,
};
use fullscreen::spawn_fullscreen_watcher;
use google_auth::{
    disconnect_google, fetch_gmail_messages, fetch_week_calendar_events, get_google_auth_status,
    open_url_in_browser, save_google_client_config, start_google_oauth_flow, CalendarEvent,
    GmailMessage, GoogleAuthStatus,
};
use hit_test::{spawn_hit_test_loop, HitRegion, HitTestState, SharedHitTestState};
use inbox::{clear_winrt_notifications, init_aumid, remove_winrt_notification, spawn_inbox_listener};
use media::{execute_media_action, spawn_media_engine, MediaEngineState, MediaSnapshot, SharedMediaEngine};
use overlay::{
    apply_overlay_dock, configure_overlay_window, enumerate_monitors, get_cursor_logical_pos,
    get_perimeter_context, set_overlay_window_pos_logical, set_window_keyboard_focus,
    CursorLogicalPos, DockPosition, MonitorDescriptor, OverlayGeometry, PerimeterContext,
    SharedOverlayGeometry,
};
use serde_json::Value;
use std::sync::{atomic::Ordering, Arc, Mutex};
use storage::{now_unix_secs, AppStorage, ClipRecord, InboxRecord, NoteRecord, SharedStorage};
use tauri::{AppHandle, Emitter, Manager, State};

struct ManagedState {
    geom: SharedOverlayGeometry,
    hit: SharedHitTestState,
    detach: SharedDetachState,
    storage: SharedStorage,
    clipboard_ctrl: SharedClipboardController,
    media_engine: SharedMediaEngine,
    agy_bridge: SharedAntigravityBridge,
}

#[tauri::command]
fn update_hit_region(state: State<'_, ManagedState>, primary: HitRegion, expanded: Option<bool>) {
    if let Ok(mut h) = state.hit.lock() {
        h.primary_rect = primary;
        if let Some(exp) = expanded {
            h.is_expanded = exp;
        }
    }
}

#[tauri::command]
fn update_popup_region(state: State<'_, ManagedState>, popup: Option<HitRegion>) {
    if let Ok(mut h) = state.hit.lock() {
        h.popup_rect = popup;
    }
}

#[tauri::command]
fn set_keyboard_focus(
    app: AppHandle,
    state: State<'_, ManagedState>,
    enabled: bool,
) -> Result<(), String> {
    set_window_keyboard_focus(&app, &state.geom, enabled)
}

#[tauri::command]
fn list_monitors() -> Vec<MonitorDescriptor> {
    enumerate_monitors()
}

#[tauri::command]
fn set_target_monitor(
    app: AppHandle,
    state: State<'_, ManagedState>,
    monitor_index: usize,
) -> Result<MonitorDescriptor, String> {
    let win = app
        .get_webview_window("island")
        .ok_or_else(|| "Missing island window".to_string())?;
    let desc = configure_overlay_window(&win, &state.geom, monitor_index)?;
    hide_detach_window(&app, &state.detach);
    let _ = app.emit_to("island", "island://detach-hidden", false);
    if let Some(dwin) = app.get_webview_window("detach-stage") {
        let _ = configure_detach_window(&dwin, &state.geom, &state.detach);
    }
    let _ = state.storage.set_setting("monitor_index", &monitor_index);
    Ok(desc)
}

#[tauri::command]
fn start_detach_session(
    app: AppHandle,
    state: State<'_, ManagedState>,
    payload: DetachStartPayload,
) -> Result<(), String> {
    begin_detach_session(&app, &state.geom, &state.detach, payload)
}

#[tauri::command]
fn confirm_detach_visible(app: AppHandle) {
    let _ = app.emit_to("island", "island://detach-hidden", true);
}

#[tauri::command]
fn update_detach_mode(
    app: AppHandle,
    state: State<'_, ManagedState>,
    dragging: bool,
    interactive_rect: Option<HitRegion>,
    allow_outside_dismiss: bool,
) {
    update_detach_interaction(
        &app,
        &state.detach,
        dragging,
        interactive_rect,
        allow_outside_dismiss,
    );
}

#[tauri::command]
fn finish_detach_to_island(
    app: AppHandle,
    state: State<'_, ManagedState>,
    dock: Option<DockPosition>,
) -> Result<(), String> {
    restore_island_after_detach(&app, &state.geom, &state.storage, dock)
}

#[tauri::command]
fn hide_detach_stage(app: AppHandle, state: State<'_, ManagedState>) {
    hide_detach_window(&app, &state.detach);
}

#[tauri::command]
fn resume_perimeter_drag(
    app: AppHandle,
    state: State<'_, ManagedState>,
    payload: ResumePerimeterPayload,
) -> Result<(), String> {
    resume_island_perimeter_drag(&app, &state.geom, &state.hit, payload)
}

#[tauri::command]
fn get_dock_position(state: State<'_, ManagedState>) -> DockPosition {
    state
        .geom
        .lock()
        .map(|g| g.dock.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn get_perimeter_ctx(state: State<'_, ManagedState>) -> Result<PerimeterContext, String> {
    get_perimeter_context(&state.geom)
}

#[tauri::command]
fn get_cursor_logical(state: State<'_, ManagedState>) -> Result<CursorLogicalPos, String> {
    get_cursor_logical_pos(&state.geom)
}

#[tauri::command]
fn set_overlay_window_pos(
    app: AppHandle,
    state: State<'_, ManagedState>,
    x: f64,
    y: f64,
) -> Result<(), String> {
    let win = app
        .get_webview_window("island")
        .ok_or_else(|| "Missing island window".to_string())?;
    set_overlay_window_pos_logical(&win, &state.geom, x, y)
}

#[tauri::command]
fn set_drag_active(state: State<'_, ManagedState>, active: bool) {
    if let Ok(mut h) = state.hit.lock() {
        h.is_dragging = active;
    }
}

#[tauri::command]
fn save_dock_position(
    app: AppHandle,
    state: State<'_, ManagedState>,
    mut dock: DockPosition,
) -> Result<DockPosition, String> {
    let win = app
        .get_webview_window("island")
        .ok_or_else(|| "Missing island window".to_string())?;
    dock.edge = "top".into();
    dock.corner_bend = 0;
    let mon_idx = state.geom.lock().map(|g| g.monitor_index).unwrap_or(0);
    apply_overlay_dock(&win, &state.geom, mon_idx, dock.clone())?;
    let _ = state.storage.set_setting("dock_position", &dock);
    Ok(dock)
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn get_kv_setting(state: State<'_, ManagedState>, key: String) -> Result<Option<Value>, String> {
    state.storage.get_setting(&key)
}

#[tauri::command]
fn set_kv_setting(state: State<'_, ManagedState>, key: String, value: Value) -> Result<(), String> {
    state.storage.set_setting(&key, &value)
}

// Notes Commands
#[tauri::command]
fn list_notes(state: State<'_, ManagedState>, query: String) -> Result<Vec<NoteRecord>, String> {
    state.storage.list_notes(&query)
}

#[tauri::command]
fn upsert_note(state: State<'_, ManagedState>, note: NoteRecord) -> Result<NoteRecord, String> {
    state.storage.upsert_note(note)
}

#[tauri::command]
fn delete_note(state: State<'_, ManagedState>, id: String) -> Result<(), String> {
    state.storage.soft_delete_note(&id)
}

#[tauri::command]
fn restore_note(state: State<'_, ManagedState>, id: String) -> Result<(), String> {
    state.storage.restore_note(&id)
}

// Clipboard Commands
#[tauri::command]
fn list_clips(state: State<'_, ManagedState>, query: String) -> Result<Vec<ClipRecord>, String> {
    state.storage.list_clips(&query)
}

#[tauri::command]
fn copy_text_to_clipboard(state: State<'_, ManagedState>, text: String) -> Result<(), String> {
    write_text_to_clipboard(&state.clipboard_ctrl, &text)
}

#[tauri::command]
async fn paste_clip_item(
    app: AppHandle,
    state: State<'_, ManagedState>,
    id: String,
    kind: String,
    content: String,
) -> Result<(), String> {
    let storage = state.storage.clone();
    let ctrl = state.clipboard_ctrl.clone();
    tokio::task::spawn_blocking(move || paste_clip(&app, &storage, &ctrl, &id, &kind, &content))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn toggle_clip_pin(
    state: State<'_, ManagedState>,
    id: String,
    pinned: bool,
) -> Result<(), String> {
    state.storage.set_clip_pinned(&id, pinned)
}

#[tauri::command]
fn delete_clip_item(state: State<'_, ManagedState>, id: String) -> Result<(), String> {
    state.storage.delete_clip(&id)
}

#[tauri::command]
fn clear_clipboard_history(state: State<'_, ManagedState>) -> Result<(), String> {
    state.storage.clear_unpinned_clips()
}

#[tauri::command]
fn set_clipboard_paused(state: State<'_, ManagedState>, paused: bool) -> bool {
    state.clipboard_ctrl.paused.store(paused, Ordering::Relaxed);
    paused
}

#[tauri::command]
fn get_clipboard_paused(state: State<'_, ManagedState>) -> bool {
    state.clipboard_ctrl.paused.load(Ordering::Relaxed)
}

// Inbox Commands
#[tauri::command]
fn list_inbox_items(state: State<'_, ManagedState>) -> Result<Vec<InboxRecord>, String> {
    state.storage.list_inbox()
}

#[tauri::command]
fn mark_inbox_read(state: State<'_, ManagedState>) -> Result<(), String> {
    state.storage.mark_all_inbox_read()
}

#[tauri::command]
fn dismiss_inbox(state: State<'_, ManagedState>, id: String) -> Result<(), String> {
    if let Some(nid) = state.storage.dismiss_inbox_item(&id)? {
        remove_winrt_notification(nid);
    }
    Ok(())
}

#[tauri::command]
fn clear_inbox_history(state: State<'_, ManagedState>) -> Result<(), String> {
    clear_winrt_notifications();
    state.storage.clear_inbox()
}

#[tauri::command]
fn trigger_test_notification(
    app: AppHandle,
    state: State<'_, ManagedState>,
) -> Result<InboxRecord, String> {
    let rec = InboxRecord {
        id: format!("sim-{}", now_unix_secs()),
        notif_id: 0,
        app_id: "com.navisle.island".into(),
        app_name: "Phone Link".into(),
        app_icon: None,
        title: "Jamie".into(),
        body: "Running 5 min late, save me a seat".into(),
        unread: true,
        created_at: now_unix_secs(),
    };
    state.storage.upsert_inbox_item(&rec)?;
    let _ = app.emit("island://inbox-updated", vec![rec.clone()]);
    let _ = app.emit("island://toast", rec.clone());
    Ok(rec)
}

// Media & Volume Mixer Commands
#[tauri::command]
fn get_current_media(state: State<'_, ManagedState>) -> MediaSnapshot {
    state
        .media_engine
        .latest_snapshot
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default()
}

#[tauri::command]
async fn media_control(
    state: State<'_, ManagedState>,
    action: String,
    value: Option<f64>,
) -> Result<(), String> {
    let eng = state.media_engine.clone();
    tokio::task::spawn_blocking(move || execute_media_action(&eng, &action, value))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn get_mixer_state(flow: String) -> Result<MixerSnapshot, String> {
    tokio::task::spawn_blocking(move || get_mixer_snapshot(&flow))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn set_master_audio_volume(flow: String, volume: u32) -> Result<(), String> {
    set_master_volume(&flow, volume, None)
}

#[tauri::command]
fn set_master_audio_mute(flow: String, muted: bool) -> Result<(), String> {
    set_master_mute(&flow, muted)
}

#[tauri::command]
fn set_app_channel_audio(
    channel_id: String,
    volume: Option<u32>,
    muted: Option<bool>,
) -> Result<(), String> {
    set_channel_volume_or_mute(&channel_id, volume, muted)
}

#[tauri::command]
fn switch_audio_device(device_id: String) -> Result<(), String> {
    switch_default_audio_device(&device_id)
}

// Antigravity Workspace Commands
#[tauri::command]
fn get_antigravity_state(state: State<'_, ManagedState>) -> AntigravitySnapshot {
    state
        .agy_bridge
        .snapshot
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn jump_to_antigravity(workspace_hint: String) -> Result<bool, String> {
    focus_antigravity_window(&workspace_hint)
}

#[tauri::command]
fn answer_antigravity_gate(
    state: State<'_, ManagedState>,
    decision: String,
    reason: Option<String>,
) -> Result<(), String> {
    resolve_pending_gate(&state.agy_bridge, decision, reason)
}

#[tauri::command]
fn connect_antigravity_hooks() -> Result<String, String> {
    let curr_exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let sibling = curr_exe
        .parent()
        .ok_or_else(|| "Missing exe dir".to_string())?
        .join("MyIsland-hook.exe");
    install_global_antigravity_hook(&sibling)
}

#[tauri::command]
fn send_antigravity_prompt(
    app: AppHandle,
    state: State<'_, ManagedState>,
    prompt: String,
) -> Result<(), String> {
    run_gemini_prompt(app, state.agy_bridge.clone(), prompt)
}

#[tauri::command]
fn stop_antigravity_prompt(
    app: AppHandle,
    state: State<'_, ManagedState>,
) -> Result<(), String> {
    stop_running_prompt(&app, &state.agy_bridge)
}

#[tauri::command]
fn revert_antigravity_changes(
    app: AppHandle,
    state: State<'_, ManagedState>,
) -> Result<String, String> {
    revert_last_workspace_changes(&app, &state.agy_bridge)
}

#[tauri::command]
fn clear_antigravity_reply(app: AppHandle, state: State<'_, ManagedState>) {
    if let Ok(mut snap) = state.agy_bridge.snapshot.lock() {
        snap.last_reply = None;
        snap.prompt_error = None;
        let _ = app.emit("island://antigravity", snap.clone());
    }
}

// Google OAuth, Gmail & Google Calendar Commands
#[tauri::command]
fn get_google_auth(state: State<'_, ManagedState>) -> GoogleAuthStatus {
    get_google_auth_status(&state.storage)
}

#[tauri::command]
fn save_google_oauth_client(
    state: State<'_, ManagedState>,
    client_id: String,
    client_secret: String,
) -> Result<GoogleAuthStatus, String> {
    save_google_client_config(&state.storage, client_id, client_secret)
}

#[tauri::command]
async fn connect_google_account(
    app: AppHandle,
    state: State<'_, ManagedState>,
) -> Result<GoogleAuthStatus, String> {
    start_google_oauth_flow(app, state.storage.clone()).await
}

#[tauri::command]
fn disconnect_google_account(
    app: AppHandle,
    state: State<'_, ManagedState>,
) -> Result<GoogleAuthStatus, String> {
    disconnect_google(&app, &state.storage)
}

#[tauri::command]
async fn get_gmail_inbox(state: State<'_, ManagedState>) -> Result<Vec<GmailMessage>, String> {
    fetch_gmail_messages(&state.storage).await
}

#[tauri::command]
async fn get_google_calendar_week(
    state: State<'_, ManagedState>,
) -> Result<Vec<CalendarEvent>, String> {
    fetch_week_calendar_events(&state.storage).await
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open_url_in_browser(&url)
}

struct SingleInstanceGuard(windows::Win32::Foundation::HANDLE);

impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

fn acquire_single_instance_guard() -> Option<SingleInstanceGuard> {
    use windows::core::w;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    unsafe {
        let handle = CreateMutexW(None, true, w!("Local\\MyIslandSingleInstanceMutex")).ok()?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            let _ = windows::Win32::Foundation::CloseHandle(handle);
            return None;
        }
        Some(SingleInstanceGuard(handle))
    }
}

fn main() {
    let Some(_instance_guard) = acquire_single_instance_guard() else {
        return;
    };
    init_aumid();
    let storage = AppStorage::init().expect("Failed to initialize SQLite storage");
    let shared_geom: SharedOverlayGeometry = Arc::new(Mutex::new(OverlayGeometry::default()));
    let shared_hit: SharedHitTestState = Arc::new(Mutex::new(HitTestState::default()));
    let shared_detach: SharedDetachState = Arc::new(Mutex::new(DetachState::default()));
    let clipboard_ctrl = ClipboardController::new();
    let media_engine = MediaEngineState::new();
    let agy_bridge = AntigravityBridgeState::new();

    let saved_monitor: usize = storage
        .get_setting("monitor_index")
        .ok()
        .flatten()
        .unwrap_or(0);
    // Always open docked at center top on launch
    if let Ok(mut g) = shared_geom.lock() {
        g.dock = DockPosition::default();
    }

    let setup_geom = shared_geom.clone();
    let setup_hit = shared_hit.clone();
    let setup_detach = shared_detach.clone();
    let setup_storage = storage.clone();
    let setup_clip = clipboard_ctrl.clone();
    let setup_media = media_engine.clone();
    let setup_agy = agy_bridge.clone();

    tauri::Builder::default()
        .manage(ManagedState {
            geom: shared_geom,
            hit: shared_hit,
            detach: shared_detach,
            storage,
            clipboard_ctrl,
            media_engine,
            agy_bridge,
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            if let Some(win) = app.get_webview_window("island") {
                disable_dwm_transitions(&win);
                let _ = configure_overlay_window(&win, &setup_geom, saved_monitor);
            }
            if let Some(dwin) = app.get_webview_window("detach-stage") {
                let _ = configure_detach_window(&dwin, &setup_geom, &setup_detach);
            }

            // Retry tray registration briefly if launched at Windows boot before Explorer shell finishes
            for _ in 0..8 {
                if tray::setup_system_tray(
                    &handle,
                    setup_geom.clone(),
                    setup_detach.clone(),
                    setup_storage.clone(),
                )
                .is_ok()
                {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(400));
            }

            spawn_hit_test_loop(
                handle.clone(),
                setup_geom.clone(),
                setup_hit.clone(),
                setup_detach.clone(),
            );
            spawn_clipboard_listener(handle.clone(), setup_storage.clone(), setup_clip.clone());
            spawn_inbox_listener(handle.clone(), setup_storage.clone());
            spawn_media_engine(handle.clone(), setup_media.clone());
            spawn_antigravity_bridge(handle.clone(), setup_agy.clone());

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_hit_region,
            update_popup_region,
            set_keyboard_focus,
            list_monitors,
            set_target_monitor,
            start_detach_session,
            confirm_detach_visible,
            update_detach_mode,
            finish_detach_to_island,
            hide_detach_stage,
            resume_perimeter_drag,
            get_dock_position,
            get_perimeter_ctx,
            get_cursor_logical,
            set_overlay_window_pos,
            set_drag_active,
            save_dock_position,
            quit_app,
            get_kv_setting,
            set_kv_setting,
            list_notes,
            upsert_note,
            delete_note,
            restore_note,
            list_clips,
            copy_text_to_clipboard,
            paste_clip_item,
            toggle_clip_pin,
            delete_clip_item,
            clear_clipboard_history,
            set_clipboard_paused,
            get_clipboard_paused,
            list_inbox_items,
            mark_inbox_read,
            dismiss_inbox,
            clear_inbox_history,
            trigger_test_notification,
            get_current_media,
            media_control,
            get_mixer_state,
            set_master_audio_volume,
            set_master_audio_mute,
            set_app_channel_audio,
            switch_audio_device,
            get_antigravity_state,
            jump_to_antigravity,
            answer_antigravity_gate,
            connect_antigravity_hooks,
            send_antigravity_prompt,
            stop_antigravity_prompt,
            revert_antigravity_changes,
            clear_antigravity_reply,
            get_google_auth,
            save_google_oauth_client,
            connect_google_account,
            disconnect_google_account,
            get_gmail_inbox,
            get_google_calendar_week,
            open_external_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MyIsland");
}
