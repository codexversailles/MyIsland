use crate::overlay::SharedOverlayGeometry;
use serde::Deserialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_LAYERED, WS_EX_TRANSPARENT,
};

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HitRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone)]
pub struct HitTestState {
    pub primary_rect: HitRegion,
    pub popup_rect: Option<HitRegion>,
    pub fullscreen_hidden: bool,
    pub is_expanded: bool,
    pub is_dragging: bool,
}

impl Default for HitTestState {
    fn default() -> Self {
        Self {
            primary_rect: HitRegion {
                x: 134.0,
                y: 0.0,
                width: 192.0,
                height: 34.0,
            },
            popup_rect: None,
            fullscreen_hidden: false,
            is_expanded: false,
            is_dragging: false,
        }
    }
}

pub type SharedHitTestState = Arc<Mutex<HitTestState>>;

fn contains_logical(region: &HitRegion, lx: f64, ly: f64) -> bool {
    lx >= region.x - 4.0
        && lx <= region.x + region.width + 4.0
        && ly >= region.y - 2.0
        && ly <= region.y + region.height + 4.0
}

pub fn spawn_hit_test_loop(
    app: AppHandle,
    shared_geom: SharedOverlayGeometry,
    shared_hit: SharedHitTestState,
) {
    let currently_passthrough = Arc::new(AtomicBool::new(true));

    tauri::async_runtime::spawn(async move {
        // Initial setup: enable cursor passthrough outside pill
        if let Some(win) = app.get_webview_window("island") {
            let _ = win.set_ignore_cursor_events(true);
        }

        let mut was_inside = false;
        let mut prev_mouse_down = false;
        let mut z_order_tick: u32 = 0;

        loop {
            let mut pt = POINT::default();
            let got_cursor = unsafe { GetCursorPos(&mut pt).is_ok() };

            if !got_cursor {
                tokio::time::sleep(Duration::from_millis(80)).await;
                continue;
            }

            let (win_x, win_y, win_w, win_h, scale, has_kb_focus) = {
                match shared_geom.lock() {
                    Ok(g) => (
                        g.window_x,
                        g.window_y,
                        g.window_w,
                        g.window_h,
                        g.scale_factor,
                        g.keyboard_focus,
                    ),
                    Err(_) => (0, 0, 460, 280, 1.0, false),
                }
            };

            let lx = (pt.x - win_x) as f64 / scale;
            let ly = (pt.y - win_y) as f64 / scale;

            let (inside_pill, fs_hidden, is_expanded, is_dragging) = {
                match shared_hit.lock() {
                    Ok(st) => {
                        if st.fullscreen_hidden {
                            (false, true, st.is_expanded, false)
                        } else {
                            let in_main = contains_logical(&st.primary_rect, lx, ly);
                            let in_popup = st
                                .popup_rect
                                .as_ref()
                                .map(|r| contains_logical(r, lx, ly))
                                .unwrap_or(false);
                            (in_main || in_popup, false, st.is_expanded, st.is_dragging)
                        }
                    }
                    Err(_) => (false, false, false, false),
                }
            };

            // Keep window non-passthrough while actively dragging so pointerup is never missed
            if is_dragging {
                if currently_passthrough.load(Ordering::Relaxed) {
                    set_passthrough(&app, false, &currently_passthrough);
                }
                tokio::time::sleep(Duration::from_millis(16)).await;
                continue;
            }

            // Detect fresh outside click anywhere on screen while expanded -> close island
            if is_expanded {
                let mouse_down = unsafe {
                    ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000) != 0
                        || ((GetAsyncKeyState(VK_RBUTTON.0 as i32) as u16) & 0x8000) != 0
                };
                if mouse_down && !prev_mouse_down && !inside_pill {
                    let _ = app.emit("island://close", ());
                }
                prev_mouse_down = mouse_down;
            } else {
                prev_mouse_down = false;
            }

            // Fast sleep path whenever collapsed and cursor is outside the overlay window band
            let near_window_band = pt.x >= win_x - 24
                && pt.x <= win_x + win_w + 24
                && pt.y >= win_y - 24
                && pt.y <= win_y + win_h + 24;

            if !is_expanded && !near_window_band && !was_inside {
                if !currently_passthrough.load(Ordering::Relaxed) && !has_kb_focus {
                    set_passthrough(&app, true, &currently_passthrough);
                }
                z_order_tick = z_order_tick.wrapping_add(1);
                if z_order_tick % 5 == 0 {
                    reassert_topmost(&app);
                }
                tokio::time::sleep(Duration::from_millis(90)).await;
                continue;
            }

            z_order_tick = z_order_tick.wrapping_add(1);
            if z_order_tick % 28 == 0 {
                reassert_topmost(&app);
            }

            let should_passthrough = fs_hidden || !inside_pill;
            if should_passthrough != currently_passthrough.load(Ordering::Relaxed) {
                set_passthrough(&app, should_passthrough, &currently_passthrough);
            }

            if inside_pill != was_inside {
                was_inside = inside_pill;
                let _ = app.emit("island://hover", inside_pill);
            }

            tokio::time::sleep(Duration::from_millis(16)).await;
        }
    });
}

fn set_passthrough(app: &AppHandle, passthrough: bool, flag: &AtomicBool) {
    if let Some(window) = app.get_webview_window("island") {
        let _ = window.set_ignore_cursor_events(passthrough);
        if let Ok(raw) = window.hwnd() {
            let hwnd = HWND(raw.0);
            unsafe {
                let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                let next = if passthrough {
                    ex | (WS_EX_TRANSPARENT.0 as isize) | (WS_EX_LAYERED.0 as isize)
                } else {
                    (ex | (WS_EX_LAYERED.0 as isize)) & !(WS_EX_TRANSPARENT.0 as isize)
                };
                SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next);
            }
        }
        flag.store(passthrough, Ordering::Relaxed);
    }
}

fn reassert_topmost(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("island") {
        if let Ok(raw) = window.hwnd() {
            let hwnd = HWND(raw.0);
            unsafe {
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }
    }
}
