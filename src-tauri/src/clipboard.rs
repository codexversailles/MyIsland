use crate::storage::{now_unix_secs, ClipRecord, SharedStorage};
use base64::Engine;
use image::{imageops::FilterType, ImageBuffer, Rgba};
use sha2::{Digest, Sha256};
use std::io::Cursor;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{
    GlobalFree, BOOL, HANDLE, HGLOBAL, HWND, LPARAM, LRESULT, POINT, WPARAM,
};
use windows::Win32::Graphics::Gdi::{BITMAPINFOHEADER, BI_RGB};
use windows::Win32::System::DataExchange::{
    AddClipboardFormatListener, CloseClipboard, EmptyClipboard, GetClipboardData,
    IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Memory::{
    GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT,
};
use windows::Win32::System::Ole::{CF_DIB, CF_HDROP, CF_UNICODETEXT};
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW,
    TranslateMessage, HWND_MESSAGE, MSG, WM_CLIPBOARDUPDATE, WNDCLASSW,
};

pub struct ClipboardController {
    pub paused: AtomicBool,
    pub ignore_next: AtomicBool,
}

pub type SharedClipboardController = Arc<ClipboardController>;

impl ClipboardController {
    pub fn new() -> SharedClipboardController {
        Arc::new(Self {
            paused: AtomicBool::new(false),
            ignore_next: AtomicBool::new(false),
        })
    }
}

thread_local! {
    static THREAD_CTX: std::cell::RefCell<Option<(AppHandle, SharedStorage, SharedClipboardController)>> =
        const { std::cell::RefCell::new(None) };
}

unsafe extern "system" fn clip_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_CLIPBOARDUPDATE {
        THREAD_CTX.with(|cell| {
            if let Some((app, storage, ctrl)) = cell.borrow().as_ref() {
                if ctrl.ignore_next.swap(false, Ordering::SeqCst) {
                    return;
                }
                if ctrl.paused.load(Ordering::Relaxed) {
                    return;
                }
                if let Some(record) = capture_clipboard_snapshot(storage) {
                    let _ = app.emit("island://clipboard", record);
                }
            }
        });
        return LRESULT(0);
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

pub fn spawn_clipboard_listener(
    app: AppHandle,
    storage: SharedStorage,
    ctrl: SharedClipboardController,
) {
    std::thread::spawn(move || unsafe {
        THREAD_CTX.with(|cell| {
            *cell.borrow_mut() = Some((app, storage, ctrl));
        });

        let hinstance = GetModuleHandleW(None).unwrap_or_default();
        let class_name = w!("NavisleClipboardListenerClass");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(clip_wnd_proc),
            hInstance: hinstance.into(),
            lpszClassName: class_name,
            ..Default::default()
        };
        let _ = RegisterClassW(&wc);

        let Ok(hwnd) = CreateWindowExW(
            Default::default(),
            class_name,
            w!("NavisleClipHidden"),
            Default::default(),
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            None,
            hinstance,
            None,
        ) else {
            return;
        };

        let _ = AddClipboardFormatListener(hwnd);

        let mut msg = MSG::default();
        while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    });
}

unsafe fn is_excluded_from_history() -> bool {
    let fmt_exclude = RegisterClipboardFormatW(w!("ExcludeClipboardContentFromMonitorProcessing"));
    if fmt_exclude != 0 && IsClipboardFormatAvailable(fmt_exclude).is_ok() {
        return true;
    }
    let fmt_can_include = RegisterClipboardFormatW(w!("CanIncludeInClipboardHistory"));
    if fmt_can_include != 0 && IsClipboardFormatAvailable(fmt_can_include).is_ok() {
        if let Ok(handle) = GetClipboardData(fmt_can_include) {
            let hglobal = HGLOBAL(handle.0);
            let ptr = GlobalLock(hglobal) as *const u32;
            if !ptr.is_null() {
                let allowed = *ptr != 0;
                let _ = GlobalUnlock(hglobal);
                if !allowed {
                    return true;
                }
            }
        }
    }
    false
}

unsafe fn open_clipboard_with_retry() -> Result<(), String> {
    for _ in 0..10 {
        if OpenClipboard(HWND::default()).is_ok() {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Err("Clipboard is busy and could not be opened".into())
}

unsafe fn capture_clipboard_snapshot(storage: &SharedStorage) -> Option<ClipRecord> {
    if open_clipboard_with_retry().is_err() {
        return None;
    }

    let result = (|| -> Option<(ClipRecord, String)> {
        if is_excluded_from_history() {
            return None;
        }

        // 1. File drop list (CF_HDROP)
        if IsClipboardFormatAvailable(CF_HDROP.0 as u32).is_ok() {
            if let Ok(handle) = GetClipboardData(CF_HDROP.0 as u32) {
                let hdrop = HDROP(handle.0);
                let count = DragQueryFileW(hdrop, 0xFFFFFFFF, None);
                if count > 0 {
                    let mut paths = Vec::new();
                    for idx in 0..count {
                        let len = DragQueryFileW(hdrop, idx, None);
                        let mut buf = vec![0u16; (len + 1) as usize];
                        let copied = DragQueryFileW(hdrop, idx, Some(&mut buf));
                        if copied > 0 {
                            paths.push(String::from_utf16_lossy(&buf[..copied as usize]));
                        }
                    }
                    if let Some(first) = paths.first() {
                        let first_name = std::path::Path::new(first)
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or(first)
                            .to_string();
                        let display = if paths.len() > 1 {
                            format!("{} (+{} more)", first_name, paths.len() - 1)
                        } else {
                            first_name
                        };
                        let joined = paths.join("\n");
                        let hash = sha256_hex(joined.as_bytes());
                        let now = now_unix_secs();
                        return Some((
                            ClipRecord {
                                id: format!("clip-{}", now_millis()),
                                kind: "files".into(),
                                content: joined,
                                subtitle: display,
                                preview_data_url: None,
                                aspect_ratio: 1.5,
                                pinned: false,
                                created_at: now,
                            },
                            hash,
                        ));
                    }
                }
            }
        }

        // 2. Bitmap image (CF_DIB)
        if IsClipboardFormatAvailable(CF_DIB.0 as u32).is_ok() {
            if let Ok(handle) = GetClipboardData(CF_DIB.0 as u32) {
                let hglobal = HGLOBAL(handle.0);
                let total_bytes = GlobalSize(hglobal);
                let ptr = GlobalLock(hglobal) as *const u8;
                if !ptr.is_null() && total_bytes > std::mem::size_of::<BITMAPINFOHEADER>() {
                    let slice = std::slice::from_raw_parts(ptr, total_bytes);
                    let decoded = decode_dib_to_image(slice);
                    let _ = GlobalUnlock(hglobal);
                    if let Some((full_png, data_url, aspect, hash)) = decoded {
                        let img_path = storage.clips_dir.join(format!("{}.png", hash));
                        let stored_content = if img_path.exists()
                            || std::fs::write(&img_path, &full_png).is_ok()
                        {
                            img_path.to_string_lossy().to_string()
                        } else {
                            data_url.clone()
                        };
                        let now = now_unix_secs();
                        return Some((
                            ClipRecord {
                                id: format!("clip-{}", now_millis()),
                                kind: "image".into(),
                                content: stored_content,
                                subtitle: "Image".into(),
                                preview_data_url: Some(data_url),
                                aspect_ratio: aspect,
                                pinned: false,
                                created_at: now,
                            },
                            hash,
                        ));
                    }
                }
            }
        }

        // 3. Unicode text / URL (CF_UNICODETEXT)
        if IsClipboardFormatAvailable(CF_UNICODETEXT.0 as u32).is_ok() {
            if let Ok(handle) = GetClipboardData(CF_UNICODETEXT.0 as u32) {
                let hglobal = HGLOBAL(handle.0);
                let ptr = GlobalLock(hglobal) as *const u16;
                if !ptr.is_null() {
                    let max_u16 = GlobalSize(hglobal) / 2;
                    let mut len = 0;
                    while len < max_u16 && *ptr.add(len) != 0 {
                        len += 1;
                    }
                    let slice = std::slice::from_raw_parts(ptr, len);
                    let text = String::from_utf16_lossy(slice);
                    let _ = GlobalUnlock(hglobal);

                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        let is_url = (trimmed.starts_with("https://") || trimmed.starts_with("http://"))
                            && !trimmed.contains(char::is_whitespace);
                        let subtitle = if is_url {
                            trimmed
                                .trim_start_matches("https://")
                                .trim_start_matches("http://")
                                .trim_start_matches("www.")
                                .split('/')
                                .next()
                                .unwrap_or(trimmed)
                                .to_string()
                        } else {
                            String::new()
                        };
                        let hash = sha256_hex(trimmed.as_bytes());
                        let now = now_unix_secs();
                        return Some((
                            ClipRecord {
                                id: format!("clip-{}", now_millis()),
                                kind: if is_url { "link".into() } else { "text".into() },
                                content: text,
                                subtitle,
                                preview_data_url: None,
                                aspect_ratio: 1.5,
                                pinned: false,
                                created_at: now,
                            },
                            hash,
                        ));
                    }
                }
            }
        }

        None
    })();

    let _ = CloseClipboard();

    if let Some((record, hash)) = result {
        let _ = storage.insert_or_bump_clip(&record, &hash);
        return Some(record);
    }
    None
}

unsafe fn decode_dib_to_image(dib: &[u8]) -> Option<(Vec<u8>, String, f64, String)> {
    let hdr = &*(dib.as_ptr() as *const BITMAPINFOHEADER);
    let w = hdr.biWidth.unsigned_abs();
    let top_down = hdr.biHeight < 0;
    let h = hdr.biHeight.unsigned_abs();
    if w == 0 || h == 0 || (hdr.biBitCount != 32 && hdr.biBitCount != 24) {
        return None;
    }

    let offset = hdr.biSize as usize;
    let bytes_per_px = (hdr.biBitCount / 8) as usize;
    let row_stride = ((w as usize * bytes_per_px + 3) / 4) * 4;
    if dib.len() < offset + row_stride * (h as usize) {
        return None;
    }

    let mut rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..(h as usize) {
        let src_y = if top_down { y } else { (h as usize) - 1 - y };
        let src_row = &dib[offset + src_y * row_stride..];
        for x in 0..(w as usize) {
            let sp = x * bytes_per_px;
            let dp = (y * (w as usize) + x) * 4;
            rgba[dp] = src_row[sp + 2];
            rgba[dp + 1] = src_row[sp + 1];
            rgba[dp + 2] = src_row[sp];
            rgba[dp + 3] = if bytes_per_px == 4 && src_row[sp + 3] != 0 {
                src_row[sp + 3]
            } else {
                255
            };
        }
    }

    let hash = sha256_hex(&rgba[..rgba.len().min(65536)]);
    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(w, h, rgba)?;
    let aspect = (w as f64) / (h.max(1) as f64);

    let mut full_out = Cursor::new(Vec::new());
    img.write_to(&mut full_out, image::ImageFormat::Png).ok()?;
    let full_png = full_out.into_inner();

    let max_w = 260u32;
    let resized = if w > max_w {
        let nh = ((h as f64) * (max_w as f64 / w as f64)).round().max(1.0) as u32;
        image::imageops::resize(&img, max_w, nh, FilterType::Triangle)
    } else {
        img
    };

    let mut out = Cursor::new(Vec::new());
    resized.write_to(&mut out, image::ImageFormat::Png).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(out.into_inner());
    Some((full_png, format!("data:image/png;base64,{}", b64), aspect, hash))
}

unsafe fn set_clipboard_bytes(format: u32, data: &[u8]) -> Result<(), String> {
    let hmem = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, data.len())
        .map_err(|e| format!("GlobalAlloc failed: {e}"))?;
    let dst = GlobalLock(hmem) as *mut u8;
    if dst.is_null() {
        let _ = GlobalFree(hmem);
        return Err("GlobalLock returned null".into());
    }
    std::ptr::copy_nonoverlapping(data.as_ptr(), dst, data.len());
    let _ = GlobalUnlock(hmem);
    if SetClipboardData(format, HANDLE(hmem.0)).is_err() {
        let _ = GlobalFree(hmem);
        return Err(format!("SetClipboardData failed for format {format}"));
    }
    Ok(())
}

unsafe fn write_unicode_text_locked(text: &str) -> Result<(), String> {
    let utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = std::slice::from_raw_parts(utf16.as_ptr() as *const u8, utf16.len() * 2);
    set_clipboard_bytes(CF_UNICODETEXT.0 as u32, bytes)
}

unsafe fn write_files_locked(content: &str) -> Result<(), String> {
    let paths: Vec<&str> = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    if paths.is_empty() {
        return Err("No file paths in clip".into());
    }

    let mut wide_list: Vec<u16> = Vec::new();
    for p in paths {
        wide_list.extend(p.encode_utf16());
        wide_list.push(0);
    }
    wide_list.push(0); // double-null terminator

    let header_size = std::mem::size_of::<DROPFILES>();
    let total_size = header_size + wide_list.len() * 2;
    let mut buf = vec![0u8; total_size];

    let df = DROPFILES {
        pFiles: header_size as u32,
        pt: POINT { x: 0, y: 0 },
        fNC: BOOL(0),
        fWide: BOOL(1),
    };
    std::ptr::copy_nonoverlapping(
        &df as *const DROPFILES as *const u8,
        buf.as_mut_ptr(),
        header_size,
    );
    std::ptr::copy_nonoverlapping(
        wide_list.as_ptr() as *const u8,
        buf.as_mut_ptr().add(header_size),
        wide_list.len() * 2,
    );

    set_clipboard_bytes(CF_HDROP.0 as u32, &buf)
}

fn load_image_png_bytes(content: &str) -> Result<Vec<u8>, String> {
    if let Some(rest) = content.strip_prefix("data:image/") {
        let (_, b64) = rest
            .split_once(";base64,")
            .ok_or_else(|| "Invalid image data URL".to_string())?;
        base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("Failed to decode image base64: {e}"))
    } else {
        std::fs::read(content).map_err(|e| format!("Failed to read cached clip image: {e}"))
    }
}

unsafe fn write_image_locked(content: &str) -> Result<(), String> {
    let png_bytes = load_image_png_bytes(content)?;
    let img = image::load_from_memory(&png_bytes)
        .map_err(|e| format!("Failed to decode PNG image: {e}"))?
        .to_rgba8();
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 {
        return Err("Empty image dimensions".into());
    }

    let hdr_size = std::mem::size_of::<BITMAPINFOHEADER>();
    let pixel_bytes = (w as usize) * (h as usize) * 4;
    let mut dib = vec![0u8; hdr_size + pixel_bytes];

    let hdr = BITMAPINFOHEADER {
        biSize: hdr_size as u32,
        biWidth: w as i32,
        biHeight: h as i32, // bottom-up DIB for maximum Windows app compatibility
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB.0,
        biSizeImage: pixel_bytes as u32,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
    };
    std::ptr::copy_nonoverlapping(
        &hdr as *const BITMAPINFOHEADER as *const u8,
        dib.as_mut_ptr(),
        hdr_size,
    );

    let raw = img.as_raw();
    for y in 0..(h as usize) {
        let dst_y = (h as usize) - 1 - y;
        let dst_row = hdr_size + dst_y * (w as usize) * 4;
        let src_row = y * (w as usize) * 4;
        for x in 0..(w as usize) {
            let sp = src_row + x * 4;
            let dp = dst_row + x * 4;
            dib[dp] = raw[sp + 2];     // B
            dib[dp + 1] = raw[sp + 1]; // G
            dib[dp + 2] = raw[sp];     // R
            dib[dp + 3] = raw[sp + 3]; // A
        }
    }

    set_clipboard_bytes(CF_DIB.0 as u32, &dib)?;

    let png_fmt = RegisterClipboardFormatW(w!("PNG"));
    if png_fmt != 0 {
        let _ = set_clipboard_bytes(png_fmt, &png_bytes);
    }
    Ok(())
}

pub fn write_text_to_clipboard(ctrl: &SharedClipboardController, text: &str) -> Result<(), String> {
    write_clip_to_clipboard(ctrl, "text", text)
}

pub fn write_clip_to_clipboard(
    ctrl: &SharedClipboardController,
    kind: &str,
    content: &str,
) -> Result<(), String> {
    unsafe {
        open_clipboard_with_retry()?;
        ctrl.ignore_next.store(true, Ordering::SeqCst);
        let _ = EmptyClipboard();

        let res = match kind {
            "files" => write_files_locked(content),
            "image" => write_image_locked(content),
            _ => write_unicode_text_locked(content),
        };

        let _ = CloseClipboard();
        if res.is_err() {
            ctrl.ignore_next.store(false, Ordering::SeqCst);
        }
        res
    }
}

/// Writes the clip to the Windows system clipboard (preserving text, image DIB/PNG, or file HDROP)
/// without sending Ctrl+V, leaving the user in control of when and where to paste.
pub fn paste_clip(
    _app: &AppHandle,
    _storage: &SharedStorage,
    ctrl: &SharedClipboardController,
    _id: &str,
    kind: &str,
    content: &str,
) -> Result<(), String> {
    write_clip_to_clipboard(ctrl, kind, content)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

#[allow(dead_code)]
fn _keep_pcwstr(_p: PCWSTR) {}
