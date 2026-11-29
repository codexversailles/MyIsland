use crate::hit_test::SharedHitTestState;
use crate::overlay::SharedOverlayGeometry;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetWindowRect, IsWindowVisible,
};

pub fn spawn_fullscreen_watcher(
    app: AppHandle,
    shared_geom: SharedOverlayGeometry,
    shared_hit: SharedHitTestState,
) {
    tauri::async_runtime::spawn(async move {
        let mut last_fullscreen = false;

        loop {
            let island_hwnd = app
                .get_webview_window("island")
                .and_then(|w| w.hwnd().ok())
                .map(|h| HWND(h.0));

            let monitor_rc = shared_geom
                .lock()
                .map(|g| g.monitor_rect)
                .unwrap_or(RECT {
                    left: 0,
                    top: 0,
                    right: 1920,
                    bottom: 1080,
                });

            let is_fs = detect_fullscreen_on_monitor(island_hwnd, monitor_rc);

            if is_fs != last_fullscreen {
                last_fullscreen = is_fs;
                if let Ok(mut hit) = shared_hit.lock() {
                    hit.fullscreen_hidden = is_fs;
                }
                let _ = app.emit("island://fullscreen", is_fs);
            }

            tokio::time::sleep(Duration::from_millis(450)).await;
        }
    });
}

fn detect_fullscreen_on_monitor(island_hwnd: Option<HWND>, monitor_rc: RECT) -> bool {
    unsafe {
        if let Ok(state) = SHQueryUserNotificationState() {
            if state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE {
                return true;
            }
        }

        let fg = GetForegroundWindow();
        if fg.0.is_null() {
            return false;
        }
        if let Some(own) = island_hwnd {
            if fg == own {
                return false;
            }
        }
        if !IsWindowVisible(fg).as_bool() {
            return false;
        }

        // Ignore desktop shell classes (Progman / WorkerW / Shell_TrayWnd)
        let mut class_buf = [0u16; 64];
        let len = GetClassNameW(fg, &mut class_buf);
        if len > 0 {
            let class_name = String::from_utf16_lossy(&class_buf[..len as usize]);
            if matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return false;
            }
        }

        let mut win_rc = RECT::default();
        if GetWindowRect(fg, &mut win_rc).is_ok() {
            // Borderless fullscreen check (e.g. YouTube / Spotify / browser F11 / borderless games)
            let covers_monitor = win_rc.left <= monitor_rc.left
                && win_rc.top <= monitor_rc.top
                && win_rc.right >= monitor_rc.right
                && win_rc.bottom >= monitor_rc.bottom;
            return covers_monitor;
        }
        false
    }
}
