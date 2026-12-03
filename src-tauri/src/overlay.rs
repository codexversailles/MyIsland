use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, WebviewWindow};
use windows::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFO, MONITORINFOEXW,
};
use windows::Win32::UI::HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowLongPtrW, SetForegroundWindow, SetWindowLongPtrW, SetWindowPos,
    GWL_EXSTYLE, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    SWP_SHOWWINDOW, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};

pub const STAGE_WIDTH_LOGICAL: f64 = 460.0;
pub const STAGE_HEIGHT_LOGICAL: f64 = 280.0;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerimeterContext {
    pub mon_width: f64,
    pub mon_height: f64,
    pub scale_factor: f64,
    pub win_x_logical: f64,
    pub win_y_logical: f64,
    pub dock: DockPosition,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CursorLogicalPos {
    pub x: f64,
    pub y: f64,
    pub left_down: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DockPosition {
    pub edge: String,      // "top" | "left" | "right" (never "bottom")
    pub offset_ratio: i32, // 0..1000 permille along the docked edge
    #[serde(default)]
    pub corner_bend: i32,  // -100..100 asymmetric corner bend intensity while dragging near top corners
}

impl Default for DockPosition {
    fn default() -> Self {
        Self {
            edge: "top".into(),
            offset_ratio: 500,
            corner_bend: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorDescriptor {
    pub index: usize,
    pub name: String,
    pub is_primary: bool,
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone)]
pub struct OverlayGeometry {
    pub monitor_index: usize,
    pub monitor_rect: RECT,
    pub window_x: i32,
    pub window_y: i32,
    pub window_w: i32,
    pub window_h: i32,
    pub scale_factor: f64,
    pub keyboard_focus: bool,
    pub dock: DockPosition,
}

impl Default for OverlayGeometry {
    fn default() -> Self {
        Self {
            monitor_index: 0,
            monitor_rect: RECT {
                left: 0,
                top: 0,
                right: 1920,
                bottom: 1080,
            },
            window_x: 730,
            window_y: 0,
            window_w: 460,
            window_h: 280,
            scale_factor: 1.0,
            keyboard_focus: false,
            dock: DockPosition::default(),
        }
    }
}

pub type SharedOverlayGeometry = Arc<Mutex<OverlayGeometry>>;

unsafe extern "system" fn enum_monitors_proc(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _lprect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    let list = &mut *(lparam.0 as *mut Vec<MonitorDescriptor>);
    let mut info = MONITORINFOEXW {
        monitorInfo: MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFOEXW>() as u32,
            ..Default::default()
        },
        szDevice: [0; 32],
    };

    if GetMonitorInfoW(hmonitor, &mut info.monitorInfo as *mut MONITORINFO).as_bool() {
        let mut dpi_x: u32 = 96;
        let mut dpi_y: u32 = 96;
        let _ = GetDpiForMonitor(hmonitor, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y);
        let scale = (dpi_x as f64 / 96.0).max(1.0);
        let rc = info.monitorInfo.rcMonitor;
        let is_primary = (info.monitorInfo.dwFlags & 1) != 0;
        let raw_name = String::from_utf16_lossy(&info.szDevice);
        let name = raw_name.trim_end_matches('\0').to_string();

        list.push(MonitorDescriptor {
            index: list.len(),
            name,
            is_primary,
            left: rc.left,
            top: rc.top,
            width: rc.right - rc.left,
            height: rc.bottom - rc.top,
            scale_factor: scale,
        });
    }
    BOOL(1)
}

pub fn enumerate_monitors() -> Vec<MonitorDescriptor> {
    let mut monitors: Vec<MonitorDescriptor> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            HDC::default(),
            None,
            Some(enum_monitors_proc),
            LPARAM(&mut monitors as *mut Vec<MonitorDescriptor> as isize),
        );
    }
    if !monitors.is_empty() {
        // Ensure primary monitor is index 0 if user hasn't picked another
        monitors.sort_by_key(|m| if m.is_primary { 0 } else { 1 });
        for (idx, m) in monitors.iter_mut().enumerate() {
            m.index = idx;
        }
    }
    monitors
}

pub fn configure_overlay_window(
    window: &WebviewWindow,
    shared_geom: &SharedOverlayGeometry,
    monitor_index: usize,
) -> Result<MonitorDescriptor, String> {
    let dock = shared_geom
        .lock()
        .map(|g| g.dock.clone())
        .unwrap_or_default();
    apply_overlay_dock(window, shared_geom, monitor_index, dock)
}

pub fn apply_overlay_dock(
    window: &WebviewWindow,
    shared_geom: &SharedOverlayGeometry,
    monitor_index: usize,
    mut dock: DockPosition,
) -> Result<MonitorDescriptor, String> {
    // Island is locked strictly to the top edge of the monitor
    dock.edge = "top".into();
    dock.corner_bend = 0;
    dock.offset_ratio = dock.offset_ratio.clamp(0, 1000);

    let monitors = enumerate_monitors();
    let chosen = monitors
        .get(monitor_index)
        .or_else(|| monitors.first())
        .cloned()
        .ok_or_else(|| "No display monitors detected".to_string())?;

    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(hwnd_raw.0);

    let win_w = (STAGE_WIDTH_LOGICAL * chosen.scale_factor).round() as i32;
    let win_h = (STAGE_HEIGHT_LOGICAL * chosen.scale_factor).round() as i32;
    let ratio = (dock.offset_ratio as f64) / 1000.0;

    let (win_x, win_y) = match dock.edge.as_str() {
        "left" => {
            let bottom_guard = (56.0 * chosen.scale_factor).round() as i32;
            let usable_h = (chosen.height - win_h - bottom_guard).max(0);
            let y = chosen.top + (usable_h as f64 * ratio).round() as i32;
            (chosen.left, y)
        }
        "right" => {
            let bottom_guard = (56.0 * chosen.scale_factor).round() as i32;
            let usable_h = (chosen.height - win_h - bottom_guard).max(0);
            let y = chosen.top + (usable_h as f64 * ratio).round() as i32;
            (chosen.left + chosen.width - win_w, y)
        }
        _ => {
            let usable_w = (chosen.width - win_w).max(0);
            let x = chosen.left + (usable_w as f64 * ratio).round() as i32;
            (x, chosen.top)
        }
    };

    unsafe {
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let desired_ex = ex_style
            | (WS_EX_TOPMOST.0 as isize)
            | (WS_EX_TOOLWINDOW.0 as isize)
            | (WS_EX_NOACTIVATE.0 as isize)
            | (WS_EX_LAYERED.0 as isize);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired_ex);

        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            win_x,
            win_y,
            win_w,
            win_h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }

    if let Ok(mut g) = shared_geom.lock() {
        g.monitor_index = chosen.index;
        g.monitor_rect = RECT {
            left: chosen.left,
            top: chosen.top,
            right: chosen.left + chosen.width,
            bottom: chosen.top + chosen.height,
        };
        g.window_x = win_x;
        g.window_y = win_y;
        g.window_w = win_w;
        g.window_h = win_h;
        g.scale_factor = chosen.scale_factor;
        g.dock = dock;
    }

    Ok(chosen)
}

/// Returns logical monitor metrics and current window origin for the 1D perimeter physics engine.
pub fn get_perimeter_context(shared_geom: &SharedOverlayGeometry) -> Result<PerimeterContext, String> {
    let g = shared_geom.lock().map_err(|e| e.to_string())?;
    let scale = g.scale_factor.max(1.0);
    let mon_w = ((g.monitor_rect.right - g.monitor_rect.left) as f64) / scale;
    let mon_h = ((g.monitor_rect.bottom - g.monitor_rect.top) as f64) / scale;
    let win_x = ((g.window_x - g.monitor_rect.left) as f64) / scale;
    let win_y = ((g.window_y - g.monitor_rect.top) as f64) / scale;
    Ok(PerimeterContext {
        mon_width: mon_w.max(STAGE_WIDTH_LOGICAL),
        mon_height: mon_h.max(STAGE_HEIGHT_LOGICAL + 60.0),
        scale_factor: scale,
        win_x_logical: win_x,
        win_y_logical: win_y,
        dock: g.dock.clone(),
    })
}

/// Returns cursor coordinates in monitor-relative logical pixels plus live left-button state.
pub fn get_cursor_logical_pos(shared_geom: &SharedOverlayGeometry) -> Result<CursorLogicalPos, String> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};

    let mut pt = POINT::default();
    let left_down = unsafe {
        GetCursorPos(&mut pt).map_err(|e| e.to_string())?;
        ((GetAsyncKeyState(VK_LBUTTON.0 as i32) as u16) & 0x8000) != 0
    };
    let (rc, scale) = shared_geom
        .lock()
        .map(|g| (g.monitor_rect, g.scale_factor.max(1.0)))
        .map_err(|e| e.to_string())?;
    Ok(CursorLogicalPos {
        x: (pt.x - rc.left) as f64 / scale,
        y: (pt.y - rc.top) as f64 / scale,
        left_down,
    })
}

/// Moves the constant 460x280 overlay window using SWP_NOSIZE (zero WebView2 resize stalls).
pub fn set_overlay_window_pos_logical(
    window: &WebviewWindow,
    shared_geom: &SharedOverlayGeometry,
    logical_x: f64,
    logical_y: f64,
) -> Result<(), String> {
    let (rc, win_w, win_h, scale) = shared_geom
        .lock()
        .map(|g| (g.monitor_rect, g.window_w, g.window_h, g.scale_factor.max(1.0)))
        .map_err(|e| e.to_string())?;

    let max_x = (rc.right - win_w).max(rc.left);
    let max_y = (rc.bottom - win_h).max(rc.top);
    let px = (rc.left + (logical_x * scale).round() as i32).clamp(rc.left, max_x);
    let py = (rc.top + (logical_y * scale).round() as i32).clamp(rc.top, max_y);

    let hwnd_raw = window.hwnd().map_err(|e| e.to_string())?;
    let hwnd = HWND(hwnd_raw.0);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            px,
            py,
            0,
            0,
            SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }

    if let Ok(mut g) = shared_geom.lock() {
        g.window_x = px;
        g.window_y = py;
    }
    Ok(())
}

pub fn set_window_keyboard_focus(
    app: &AppHandle,
    shared_geom: &SharedOverlayGeometry,
    want_focus: bool,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window("island") else {
        return Ok(());
    };
    let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0);

    unsafe {
        let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        if want_focus {
            let updated = ex_style & !(WS_EX_NOACTIVATE.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, updated);
            let _ = SetForegroundWindow(hwnd);
        } else {
            let updated = ex_style | (WS_EX_NOACTIVATE.0 as isize);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, updated);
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

    if let Ok(mut g) = shared_geom.lock() {
        g.keyboard_focus = want_focus;
    }
    Ok(())
}
