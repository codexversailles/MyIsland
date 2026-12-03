use crate::detach::{configure_detach_window, hide_detach_window, SharedDetachState};
use crate::overlay::{configure_overlay_window, enumerate_monitors, SharedOverlayGeometry};
use crate::storage::{now_unix_secs, InboxRecord, SharedStorage};
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use windows::core::{w, PCWSTR};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE, REG_SZ,
};

const RUN_SUBKEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
const RUN_VALUE: PCWSTR = w!("NavisleIsland");

pub fn is_autostart_enabled() -> bool {
    unsafe {
        let mut hkey = HKEY::default();
        if RegOpenKeyExW(HKEY_CURRENT_USER, RUN_SUBKEY, 0, KEY_READ, &mut hkey).is_err() {
            return false;
        }
        let exists = RegQueryValueExW(hkey, RUN_VALUE, None, None, None, None).is_ok();
        let _ = RegCloseKey(hkey);
        exists
    }
}

pub fn set_autostart_enabled(enable: bool) -> Result<(), String> {
    unsafe {
        let mut hkey = HKEY::default();
        RegOpenKeyExW(HKEY_CURRENT_USER, RUN_SUBKEY, 0, KEY_SET_VALUE, &mut hkey)
            .ok()
            .map_err(|e| e.to_string())?;

        let res = if enable {
            let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
            let quoted = format!("\"{}\"", exe_path.display());
            let wide: Vec<u16> = quoted.encode_utf16().chain(std::iter::once(0)).collect();
            let byte_slice = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
            RegSetValueExW(hkey, RUN_VALUE, 0, REG_SZ, Some(byte_slice))
                .ok()
                .map_err(|e| e.to_string())
        } else {
            let _ = RegDeleteValueW(hkey, RUN_VALUE);
            Ok(())
        };

        let _ = RegCloseKey(hkey);
        res
    }
}

pub fn setup_system_tray(
    app: &AppHandle,
    shared_geom: SharedOverlayGeometry,
    shared_detach: SharedDetachState,
    storage: SharedStorage,
) -> Result<(), String> {
    let toggle_item = MenuItem::with_id(app, "toggle", "Open / Close Island", true, None::<&str>)
        .map_err(|e| e.to_string())?;
    let test_notif_item = MenuItem::with_id(
        app,
        "test_notif",
        "Send Test Notification",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let monitor_item =
        MenuItem::with_id(app, "next_monitor", "Switch Display Monitor", true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let autostart_item = CheckMenuItem::with_id(
        app,
        "autostart",
        "Start with Windows",
        true,
        is_autostart_enabled(),
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit MyIsland", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_item,
            &test_notif_item,
            &monitor_item,
            &autostart_item,
            &quit_item,
        ],
    )
    .map_err(|e| e.to_string())?;

    let autostart_ref = autostart_item.clone();

    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| "Missing default app icon".to_string())?;

    let detach_for_click = shared_detach.clone();
    let detach_for_menu = shared_detach;

    TrayIconBuilder::new()
        .icon(icon)
        .tooltip("MyIsland")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(move |tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let is_detached = detach_for_click.lock().map(|d| d.active).unwrap_or(false);
                if is_detached {
                    let _ = tray.app_handle().emit_to("detach-stage", "detach://dismiss", ());
                } else {
                    let _ = tray.app_handle().emit("island://toggle-expand", ());
                }
            }
        })
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            "toggle" => {
                let is_detached = detach_for_menu.lock().map(|d| d.active).unwrap_or(false);
                if is_detached {
                    let _ = app_handle.emit_to("detach-stage", "detach://dismiss", ());
                } else {
                    let _ = app_handle.emit("island://toggle-expand", ());
                }
            }
            "test_notif" => {
                let sample = InboxRecord {
                    id: format!("test-{}", now_unix_secs()),
                    notif_id: 0,
                    app_id: "com.navisle.island".into(),
                    app_name: "MyIsland".into(),
                    app_icon: None,
                    title: "Island Ready".into(),
                    body: "Live notifications appear right at the top of your screen".into(),
                    unread: true,
                    created_at: now_unix_secs(),
                };
                let _ = storage.upsert_inbox_item(&sample);
                let _ = app_handle.emit("island://inbox-updated", vec![sample.clone()]);
                let _ = app_handle.emit("island://toast", sample);
            }
            "next_monitor" => {
                let monitors = enumerate_monitors();
                if monitors.len() > 1 {
                    let next_idx = shared_geom
                        .lock()
                        .map(|g| (g.monitor_index + 1) % monitors.len())
                        .unwrap_or(0);
                    if let Some(win) = app_handle.get_webview_window("island") {
                        hide_detach_window(app_handle, &detach_for_menu);
                        let _ = app_handle.emit_to("island", "island://detach-hidden", false);
                        let _ = configure_overlay_window(&win, &shared_geom, next_idx);
                    }
                    if let Some(dwin) = app_handle.get_webview_window("detach-stage") {
                        let _ = configure_detach_window(&dwin, &shared_geom, &detach_for_menu);
                    }
                }
            }
            "autostart" => {
                let next = !is_autostart_enabled();
                if set_autostart_enabled(next).is_ok() {
                    let _ = autostart_ref.set_checked(next);
                }
            }
            "quit" => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .build(app)
        .map_err(|e| e.to_string())?;

    Ok(())
}
