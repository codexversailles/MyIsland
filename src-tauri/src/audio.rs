use base64::Engine;
use image::{ImageBuffer, Rgba};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Mutex, OnceLock};
use windows::core::{Interface, GUID, HRESULT, PCWSTR, PWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, MAX_PATH};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS,
};
use windows::Win32::Media::Audio::Endpoints::{IAudioEndpointVolume, IAudioMeterInformation};
use windows::Win32::Media::Audio::{
    eCapture, eCommunications, eConsole, eMultimedia, eRender, EDataFlow, ERole, IMMDevice,
    IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE, IAudioSessionControl2,
    IAudioSessionManager2, ISimpleAudioVolume,
};
use windows::Win32::System::Com::StructuredStorage::PropVariantToStringAlloc;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Shell::{SHGetFileInfoW, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON};
use windows::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

static ICON_CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub flow: String, // "output" | "input"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerChannelInfo {
    pub id: String,
    pub name: String,
    pub volume: u32, // 0..100
    pub muted: bool,
    pub peak: f32,
    pub icon_data_url: Option<String>,
    pub is_system: bool,
    pub pids: Vec<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixerSnapshot {
    pub flow: String,
    pub active_device_id: String,
    pub active_device_name: String,
    pub master_volume: u32,
    pub master_muted: bool,
    pub master_peak: f32,
    pub devices: Vec<AudioDeviceInfo>,
    pub channels: Vec<MixerChannelInfo>,
}

// Undocumented Windows COM interface used by EarTrumpet / SoundSwitch to switch default audio endpoint
#[repr(C)]
struct IPolicyConfig_Vtbl {
    pub base__: windows_core::IUnknown_Vtbl,
    pub GetMixFormat: usize,
    pub GetDeviceFormat: usize,
    pub ResetDeviceFormat: usize,
    pub SetDeviceFormat: usize,
    pub GetProcessingPeriod: usize,
    pub SetProcessingPeriod: usize,
    pub GetShareMode: usize,
    pub SetShareMode: usize,
    pub GetPropertyValue: usize,
    pub SetPropertyValue: usize,
    pub SetDefaultEndpoint: unsafe extern "system" fn(*mut core::ffi::c_void, PCWSTR, ERole) -> HRESULT,
    pub SetEndpointVisibility: usize,
}

#[repr(transparent)]
#[derive(Clone)]
struct IPolicyConfig(windows_core::IUnknown);

unsafe impl Interface for IPolicyConfig {
    type Vtable = IPolicyConfig_Vtbl;
    const IID: GUID = GUID::from_u128(0xf8679f50_850a_41cf_9c72_430f290290c8);
}

const CLSID_POLICY_CONFIG_CLIENT: GUID = GUID::from_u128(0x870af99c_171d_4f9e_af0d_e63df40c2bc9);

fn ensure_com() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    }
}

unsafe fn read_device_friendly_name(device: &IMMDevice) -> String {
    if let Ok(store) = device.OpenPropertyStore(STGM_READ) {
        if let Ok(prop) = store.GetValue(&PKEY_Device_FriendlyName) {
            if let Ok(pwstr) = PropVariantToStringAlloc(&prop) {
                let s = pwstr.to_string().unwrap_or_default();
                return clean_device_label(&s);
            }
        }
    }
    "Audio Device".to_string()
}

fn clean_device_label(raw: &str) -> String {
    // Trim verbose driver parens like "Speakers (Realtek(R) Audio)" -> "Speakers" if short, or keep concise
    if let Some(idx) = raw.find(" (") {
        let prefix = raw[..idx].trim();
        if !prefix.is_empty() {
            return prefix.to_string();
        }
    }
    raw.trim().to_string()
}

pub fn get_process_exe_and_name(pid: u32) -> Option<(String, String)> {
    if pid == 0 {
        return None;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; MAX_PATH as usize * 2];
        let mut size = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(handle);
        ok.ok()?;
        let full_path = String::from_utf16_lossy(&buf[..size as usize]);
        let stem = std::path::Path::new(&full_path)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("App")
            .to_string();
        let display = prettify_process_name(&stem);
        Some((full_path, display))
    }
}

fn prettify_process_name(stem: &str) -> String {
    match stem.to_lowercase().as_str() {
        "chrome" => "Chrome".into(),
        "msedge" => "Edge".into(),
        "brave" => "Brave".into(),
        "firefox" => "Firefox".into(),
        "spotify" => "Spotify".into(),
        "discord" => "Discord".into(),
        "steam" | "steamwebhelper" => "Steam".into(),
        "vlc" => "VLC".into(),
        "music.ui" => "Media Player".into(),
        _ => {
            let mut chars = stem.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => "App".into(),
            }
        }
    }
}

pub fn extract_exe_icon_data_url(exe_path: &str) -> Option<String> {
    let cache = ICON_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(cached) = guard.get(exe_path) {
            return cached.clone();
        }
    }

    let encoded = unsafe { extract_hicon_png_uncached(exe_path) };
    if let Ok(mut guard) = cache.lock() {
        guard.insert(exe_path.to_string(), encoded.clone());
    }
    encoded
}

unsafe fn extract_hicon_png_uncached(exe_path: &str) -> Option<String> {
    let wide: Vec<u16> = exe_path.encode_utf16().chain(std::iter::once(0)).collect();
    let mut shfi = SHFILEINFOW::default();
    let res = SHGetFileInfoW(
        PCWSTR(wide.as_ptr()),
        windows::Win32::Storage::FileSystem::FILE_FLAGS_AND_ATTRIBUTES(0),
        Some(&mut shfi),
        std::mem::size_of::<SHFILEINFOW>() as u32,
        SHGFI_ICON | SHGFI_LARGEICON,
    );
    if res == 0 || shfi.hIcon.0.is_null() {
        return None;
    }
    let png = hicon_to_png_data_url(shfi.hIcon, 32);
    let _ = DestroyIcon(shfi.hIcon);
    png
}

unsafe fn hicon_to_png_data_url(hicon: HICON, dim: u32) -> Option<String> {
    let mut icon_info = ICONINFO::default();
    GetIconInfo(hicon, &mut icon_info).ok()?;

    let hdc = GetDC(None);
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: dim as i32,
            biHeight: -(dim as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };

    let mut pixels = vec![0u8; (dim * dim * 4) as usize];
    let lines = GetDIBits(
        hdc,
        icon_info.hbmColor,
        0,
        dim,
        Some(pixels.as_mut_ptr() as *mut _),
        &mut bmi,
        DIB_RGB_COLORS,
    );

    ReleaseDC(None, hdc);
    if !icon_info.hbmColor.0.is_null() {
        let _ = DeleteObject(icon_info.hbmColor);
    }
    if !icon_info.hbmMask.0.is_null() {
        let _ = DeleteObject(icon_info.hbmMask);
    }
    if lines == 0 {
        return None;
    }

    // BGRA -> RGBA
    for chunk in pixels.chunks_exact_mut(4) {
        chunk.swap(0, 2);
    }

    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(dim, dim, pixels)?;
    let mut buf = Cursor::new(Vec::new());
    img.write_to(&mut buf, image::ImageFormat::Png).ok()?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Some(format!("data:image/png;base64,{}", b64))
}

pub fn get_mixer_snapshot(flow_str: &str) -> Result<MixerSnapshot, String> {
    ensure_com();
    let flow: EDataFlow = if flow_str == "input" { eCapture } else { eRender };
    let normalized_flow = if flow_str == "input" { "input" } else { "output" };

    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;

        let default_dev = enumerator
            .GetDefaultAudioEndpoint(flow, eMultimedia)
            .map_err(|e| e.to_string())?;
        let default_id = default_dev
            .GetId()
            .ok()
            .and_then(|p| p.to_string().ok())
            .unwrap_or_default();
        let default_name = read_device_friendly_name(&default_dev);

        // Master volume, mute & peak
        let endpoint_vol: IAudioEndpointVolume = default_dev
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| e.to_string())?;
        let scalar = endpoint_vol.GetMasterVolumeLevelScalar().unwrap_or(0.72);
        let master_volume = (scalar * 100.0).round() as u32;
        let master_muted = endpoint_vol
            .GetMute()
            .map(|b| b.as_bool())
            .unwrap_or(false);

        let master_peak = default_dev
            .Activate::<IAudioMeterInformation>(CLSCTX_ALL, None)
            .ok()
            .and_then(|m| m.GetPeakValue().ok())
            .unwrap_or(0.0);

        // All active devices for this flow
        let mut devices = Vec::new();
        if let Ok(collection) = enumerator.EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE) {
            let count = collection.GetCount().unwrap_or(0);
            for i in 0..count {
                if let Ok(dev) = collection.Item(i) {
                    let id = dev
                        .GetId()
                        .ok()
                        .and_then(|p| p.to_string().ok())
                        .unwrap_or_default();
                    let name = read_device_friendly_name(&dev);
                    devices.push(AudioDeviceInfo {
                        is_default: id == default_id,
                        id,
                        name,
                        flow: normalized_flow.to_string(),
                    });
                }
            }
        }

        // Per-app audio sessions (for output flow)
        let mut grouped: HashMap<String, MixerChannelInfo> = HashMap::new();
        if normalized_flow == "output" {
            if let Ok(mgr) = default_dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) {
                if let Ok(session_enum) = mgr.GetSessionEnumerator() {
                    let count = session_enum.GetCount().unwrap_or(0);
                    for i in 0..count {
                        let Ok(ctrl) = session_enum.GetSession(i) else {
                            continue;
                        };
                        let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else {
                            continue;
                        };
                        let Ok(simple_vol) = ctrl.cast::<ISimpleAudioVolume>() else {
                            continue;
                        };

                        let vol = (simple_vol.GetMasterVolume().unwrap_or(1.0) * 100.0).round() as u32;
                        let muted = simple_vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
                        let peak = ctrl
                            .cast::<IAudioMeterInformation>()
                            .ok()
                            .and_then(|m| m.GetPeakValue().ok())
                            .unwrap_or(0.0);

                        let is_sys = ctrl2.IsSystemSoundsSession().is_ok();
                        if is_sys {
                            grouped.entry("system".to_string()).or_insert(MixerChannelInfo {
                                id: "system".to_string(),
                                name: "System sounds".to_string(),
                                volume: vol,
                                muted,
                                peak,
                                icon_data_url: None,
                                is_system: true,
                                pids: vec![0],
                            });
                            continue;
                        }

                        let pid = ctrl2.GetProcessId().unwrap_or(0);
                        let Some((exe_path, app_name)) = get_process_exe_and_name(pid) else {
                            continue;
                        };
                        let key = exe_path.to_lowercase();
                        let entry = grouped.entry(key.clone()).or_insert_with(|| {
                            let icon = extract_exe_icon_data_url(&exe_path);
                            MixerChannelInfo {
                                id: key,
                                name: app_name,
                                volume: vol,
                                muted,
                                peak,
                                icon_data_url: icon,
                                is_system: false,
                                pids: Vec::new(),
                            }
                        });
                        if peak > entry.peak {
                            entry.peak = peak;
                        }
                        if !entry.pids.contains(&pid) {
                            entry.pids.push(pid);
                        }
                    }
                }
            }
        }

        let mut channels: Vec<MixerChannelInfo> = grouped.into_values().collect();
        channels.sort_by(|a, b| {
            b.is_system
                .cmp(&a.is_system)
                .then_with(|| b.peak.partial_cmp(&a.peak).unwrap_or(std::cmp::Ordering::Equal))
                .then_with(|| a.name.cmp(&b.name))
        });

        Ok(MixerSnapshot {
            flow: normalized_flow.to_string(),
            active_device_id: default_id,
            active_device_name: default_name,
            master_volume,
            master_muted,
            master_peak,
            devices,
            channels,
        })
    }
}

pub fn set_master_volume(flow_str: &str, volume: u32, mute: Option<bool>) -> Result<(), String> {
    ensure_com();
    let flow = if flow_str == "input" { eCapture } else { eRender };
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = enumerator
            .GetDefaultAudioEndpoint(flow, eMultimedia)
            .map_err(|e| e.to_string())?;
        let ep: IAudioEndpointVolume = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let scalar = (volume.min(100) as f32) / 100.0;
        ep.SetMasterVolumeLevelScalar(scalar, std::ptr::null())
            .map_err(|e| e.to_string())?;
        if let Some(m) = mute {
            ep.SetMute(m, std::ptr::null()).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

pub fn set_master_mute(flow_str: &str, muted: bool) -> Result<(), String> {
    ensure_com();
    let flow = if flow_str == "input" { eCapture } else { eRender };
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = enumerator
            .GetDefaultAudioEndpoint(flow, eMultimedia)
            .map_err(|e| e.to_string())?;
        let ep: IAudioEndpointVolume = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        ep.SetMute(muted, std::ptr::null()).map_err(|e| e.to_string())
    }
}

pub fn set_channel_volume_or_mute(
    channel_id: &str,
    volume: Option<u32>,
    muted: Option<bool>,
) -> Result<(), String> {
    ensure_com();
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = enumerator
            .GetDefaultAudioEndpoint(eRender, eMultimedia)
            .map_err(|e| e.to_string())?;
        let mgr: IAudioSessionManager2 = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let session_enum = mgr.GetSessionEnumerator().map_err(|e| e.to_string())?;
        let count = session_enum.GetCount().unwrap_or(0);

        for i in 0..count {
            let Ok(ctrl) = session_enum.GetSession(i) else { continue };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else { continue };
            let Ok(simple) = ctrl.cast::<ISimpleAudioVolume>() else { continue };

            let matches = if channel_id == "system" {
                ctrl2.IsSystemSoundsSession().is_ok()
            } else {
                let pid = ctrl2.GetProcessId().unwrap_or(0);
                get_process_exe_and_name(pid)
                    .map(|(exe, _)| exe.to_lowercase() == channel_id)
                    .unwrap_or(false)
            };

            if matches {
                if let Some(v) = volume {
                    let _ = simple.SetMasterVolume((v.min(100) as f32) / 100.0, std::ptr::null());
                }
                if let Some(m) = muted {
                    let _ = simple.SetMute(m, std::ptr::null());
                }
            }
        }
        Ok(())
    }
}

pub fn switch_default_audio_device(device_id: &str) -> Result<(), String> {
    ensure_com();
    unsafe {
        let policy: IPolicyConfig =
            CoCreateInstance(&CLSID_POLICY_CONFIG_CLIENT, None, CLSCTX_ALL)
                .map_err(|e| e.to_string())?;
        let wide: Vec<u16> = device_id.encode_utf16().chain(std::iter::once(0)).collect();
        let ptr = PCWSTR(wide.as_ptr());
        for role in [eConsole, eMultimedia, eCommunications] {
            let hr = (Interface::vtable(&policy).SetDefaultEndpoint)(
                Interface::as_raw(&policy),
                ptr,
                role,
            );
            if hr.is_err() {
                return Err(format!("SetDefaultEndpoint failed: {:?}", hr));
            }
        }
        Ok(())
    }
}

/// Returns `(pid, exe_path_lower, app_name, peak)` for all active audio-outputting apps
pub fn list_active_audio_peaks() -> Vec<(u32, String, String, f32)> {
    ensure_com();
    let mut results = Vec::new();
    unsafe {
        let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else {
            return results;
        };
        let Ok(dev) = enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia) else {
            return results;
        };
        let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return results;
        };
        let Ok(session_enum) = mgr.GetSessionEnumerator() else {
            return results;
        };
        let count = session_enum.GetCount().unwrap_or(0);
        for i in 0..count {
            let Ok(ctrl) = session_enum.GetSession(i) else { continue };
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else { continue };
            if ctrl2.IsSystemSoundsSession().is_ok() {
                continue;
            }
            let pid = ctrl2.GetProcessId().unwrap_or(0);
            let peak = ctrl
                .cast::<IAudioMeterInformation>()
                .ok()
                .and_then(|m| m.GetPeakValue().ok())
                .unwrap_or(0.0);
            if let Some((exe, name)) = get_process_exe_and_name(pid) {
                results.push((pid, exe.to_lowercase(), name, peak));
            }
        }
    }
    results
}
