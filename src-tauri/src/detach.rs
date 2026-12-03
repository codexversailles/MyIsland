use crate::hit_test::{HitRegion, SharedHitTestState};
use crate::overlay::{
    apply_overlay_dock, set_overlay_window_pos_logical, DockPosition, SharedOverlayGeometry,
};
use crate::storage::AppStorage;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_TOPMOST,
    SWP_HIDEWINDOW, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, WS_EX_LAYERED,
    WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
};

#[link(name = "dwmapi")]
extern "system" {
    fn DwmSetWindowAttribute(
        hwnd: *mut core::ffi::c_void,
        dw_attribute: u32,
        pv_attribute: *const core::ffi::c_void,
        cb_attribute: u32,
    ) -> i32;
}

const DWMWA_TRANSITIONS_FORCEDISABLED: u32 = 3;

/// Disables Windows DWM's automatic ~200ms fade-in/fade-out animation on show/hide.
pub fn disable_dwm_transitions(window: &WebviewWindow) {
    if let Ok(raw) = window.hwnd() {
        let disable: i32 = 1;
        unsafe {
            let _ = DwmSetWindowAttribute(
                raw.0,
                DWMWA_TRANSITIONS_FORCEDISABLED,
                &disable as *const i32 as *const core::ffi::c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetachStartPayload {
    pub dock: DockPosition,
    pub start_variant: String, // "collapsed" | "expanded"
    #[serde(default)]
    pub instant_open: bool,
    pub anchor_x: f64,
    pub anchor_y: f64,
    pub pill_w: f64,
    pub pill_h: f64,
    pub pill_e: f64,
    pub pill_r: f64,
    pub rest_w: f64,
    pub rest_h: f64,
    pub rest_e: f64,
    pub rest_r: f64,
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub mon_width: f64,
    pub mon_height: f64,
    pub scale_factor: f64,
}

#[derive(Debug, Clone)]
pub struct DetachState {
    pub active: bool,
    pub dragging: bool,
    pub interactive_rect: Option<HitRegion>,
    pub allow_outside_dismiss: bool,
    pub is_passthrough: bool,
    pub configured_rect: (i32, i32, i32, i32), // (left, top, width, height) in physical pixels
}

impl Default for DetachState {
    fn default() -> Self {
        Self {
            active: false,
            dragging: false,
            interactive_rect: None,
            allow_outside_dismiss: false,
            is_passthrough: true,
            configured_rect: (0, 0, 0, 0),
        }
    }
}

pub type SharedDetachState = Arc<Mutex<DetachState>>;

pub fn set_detach_passthrough(
    app: &AppHandle,
    shared_detach: &SharedDetachState,
    passthrough: bool,
    force: bool,
) {
    let needs_change = if force {
        true
    } else {
        shared_detach
            .lock()
            .map(|d| d.is_passthrough != passthrough)
            .unwrap_or(true)
    };
    if !needs_change {
        return;
    }
    if let Some(window) = app.get_webview_window("detach-stage") {
        set_window_passthrough_raw(&window, passthrough);
    }
    if let Ok(mut d) = shared_detach.lock() {
        d.is_passthrough = passthrough;
    }
}

pub fn set_window_passthrough_raw(window: &WebviewWindow, passthrough: bool) {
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
}

/// Sizes the pre-warmed full-monitor transparent `detach-stage` window once per monitor while hidden.
pub fn configure_detach_window(
    window: &WebviewWindow,
    shared_geom: &SharedOverlayGeometry,
    shared_detach: &SharedDetachState,
) -> Result<(), String> {
    let rc = shared_geom
        .lock()
        .map(|g| g.monitor_rect)
        .map_err(|e| e.to_string())?;
    let mon_w = (rc.right - rc.left).max(460);
    let mon_h = (rc.bottom - rc.top).max(280);

    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(hwnd_raw.0);

    let is_active = shared_detach.lock().map(|d| d.active).unwrap_or(false);

    disable_dwm_transitions(window);

    // Sync both HWND and Wry's WebView2 controller bounds to exact monitor physical pixels
    let _ = window.set_position(PhysicalPosition::new(rc.left, rc.top));
    let _ = window.set_size(PhysicalSize::new(mon_w as u32, mon_h as u32));

    unsafe {
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired_ex = ex_style
            | (WS_EX_TOPMOST.0 as isize)
            | (WS_EX_TOOLWINDOW.0 as isize)
            | (WS_EX_NOACTIVATE.0 as isize)
            | (WS_EX_LAYERED.0 as isize)
            | (WS_EX_TRANSPARENT.0 as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired_ex);

        let flags = if is_active {
            SWP_NOACTIVATE | SWP_SHOWWINDOW
        } else {
            SWP_NOACTIVATE | SWP_HIDEWINDOW
        };
        let _ = SetWindowPos(hwnd, HWND_TOPMOST, rc.left, rc.top, mon_w, mon_h, flags);
    }

    if !is_active {
        let _ = window.set_ignore_cursor_events(true);
    }

    if let Ok(mut d) = shared_detach.lock() {
        d.configured_rect = (rc.left, rc.top, mon_w, mon_h);
    }

    Ok(())
}

pub fn begin_detach_session(
    app: &AppHandle,
    shared_geom: &SharedOverlayGeometry,
    shared_detach: &SharedDetachState,
    payload: DetachStartPayload,
) -> Result<(), String> {
    let window = app
        .get_webview_window("detach-stage")
        .ok_or_else(|| "Missing detach-stage window".to_string())?;

    let rc = shared_geom
        .lock()
        .map(|g| g.monitor_rect)
        .map_err(|e| e.to_string())?;
    let mon_w = (rc.right - rc.left).max(460);
    let mon_h = (rc.bottom - rc.top).max(280);

    let same_bounds = shared_detach
        .lock()
        .map(|d| d.configured_rect == (rc.left, rc.top, mon_w, mon_h))
        .unwrap_or(false);

    if let Ok(mut d) = shared_detach.lock() {
        d.active = true;
        d.dragging = true;
        d.interactive_rect = None;
        d.allow_outside_dismiss = false;
        d.is_passthrough = false;
        d.configured_rect = (rc.left, rc.top, mon_w, mon_h);
    }

    // Absorb mouse release during peel/mid-air drag so dropping the blob never clicks desktop windows underneath
    set_window_passthrough_raw(&window, false);

    if !same_bounds {
        let _ = window.set_position(PhysicalPosition::new(rc.left, rc.top));
        let _ = window.set_size(PhysicalSize::new(mon_w as u32, mon_h as u32));
    }

    disable_dwm_transitions(&window);

    // Must call Tauri `window.show()` so Wry sets WebView2 ICoreWebView2Controller::IsVisible(TRUE)
    let _ = window.show();

    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(hwnd_raw.0);
    unsafe {
        if same_bounds {
            // Zero-resize show: WebView2 DirectX swap chain stays intact with zero flicker
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        } else {
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                rc.left,
                rc.top,
                mon_w,
                mon_h,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
    }

    let _ = app.emit_to("detach-stage", "detach://start", payload);
    Ok(())
}

pub fn update_detach_interaction(
    app: &AppHandle,
    shared_detach: &SharedDetachState,
    dragging: bool,
    interactive_rect: Option<HitRegion>,
    allow_outside_dismiss: bool,
) {
    if let Ok(mut d) = shared_detach.lock() {
        d.dragging = dragging;
        d.interactive_rect = interactive_rect;
        d.allow_outside_dismiss = allow_outside_dismiss;
    }

    if dragging {
        set_detach_passthrough(app, shared_detach, false, true);
    } else if interactive_rect.is_none() {
        // Immediately pass through clicks during bloom / crumple / droplet / blop animations
        set_detach_passthrough(app, shared_detach, true, true);
    }
}

pub fn restore_island_after_detach(
    app: &AppHandle,
    shared_geom: &SharedOverlayGeometry,
    storage: &AppStorage,
    dock: Option<DockPosition>,
) -> Result<(), String> {
    if let Some(mut next_dock) = dock {
        next_dock.edge = "top".into();
        next_dock.corner_bend = 0;
        let mon_idx = shared_geom.lock().map(|g| g.monitor_index).unwrap_or(0);
        if let Some(island_win) = app.get_webview_window("island") {
            let _ = apply_overlay_dock(&island_win, shared_geom, mon_idx, next_dock.clone());
        }
        let _ = storage.set_setting("dock_position", &next_dock);
        let _ = app.emit_to("island", "island://dock", next_dock);
    }
    let _ = app.emit_to("island", "island://detach-hidden", false);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumePerimeterPayload {
    pub cursor_x: f64,
    pub cursor_y: f64,
    pub win_x: f64,
    pub win_y: f64,
    pub dock: DockPosition,
}

pub fn resume_island_perimeter_drag(
    app: &AppHandle,
    shared_geom: &SharedOverlayGeometry,
    shared_hit: &SharedHitTestState,
    payload: ResumePerimeterPayload,
) -> Result<(), String> {
    if let Some(island_win) = app.get_webview_window("island") {
        let _ = set_overlay_window_pos_logical(
            &island_win,
            shared_geom,
            payload.win_x,
            payload.win_y,
        );
    }
    if let Ok(mut h) = shared_hit.lock() {
        h.is_dragging = true;
        h.is_expanded = false;
    }
    let _ = app.emit_to("island", "island://resume-perimeter-drag", payload);
    Ok(())
}

pub fn hide_detach_window(app: &AppHandle, shared_detach: &SharedDetachState) {
    if let Ok(mut d) = shared_detach.lock() {
        d.active = false;
        d.dragging = false;
        d.interactive_rect = None;
        d.allow_outside_dismiss = false;
        d.is_passthrough = true;
    }

    if let Some(window) = app.get_webview_window("detach-stage") {
        set_window_passthrough_raw(&window, true);
        // Call Tauri `window.hide()` so Wry sets WebView2 IsVisible(FALSE) and drops idle GPU usage to 0
        let _ = window.hide();
    }
}
