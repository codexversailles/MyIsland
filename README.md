# Navisle Island (Windows Dynamic Island Overlay)

1:1 desktop Dynamic Island overlay for Windows 10/11 built with **Tauri v2**, **Rust (`windows` crate)**, **React 19**, and **SQLite**.

## Features & Widgets (8-Dot Rail)
0. **Clock**: Live date, `72px` `.mist-digits` clock, UTC offset, 4 customizable world cities, 12h/24h & seconds toggle.
1. **Now Playing (Universal Desktop + Web)**: Multi-session Windows `SMTC` + WASAPI audio-peak arbitration + Chromium MV3 companion bridge (`browser-extension/`) for YouTube Web, YouTube Music, Spotify Web, and any HTML5 `<video>`/`<audio>` player.
2. **Focus Timer**: Zen & Pomodoro modes with real-time procedural `White`, `Pink`, and `Brown` ambient noise (`AudioWorkletNode`) and compact progress arc.
3. **Notes**: SQLite-backed 3-column note gallery, live search, interactive checklists with progress bars, formatting toolbar, pin, copy, and undoable delete.
4. **Inbox**: Reads live Windows system toast notifications (`UserNotificationListener` + Action Center `wpndatabase.db` reader) with `306×32` toast peek, app filter pills, and dismiss/clear controls.
5. **Clipboard**: Event-driven (`WM_CLIPBOARDUPDATE`) history for text, links, images, and files with password-manager exclusion (`ExcludeClipboardContentFromMonitorProcessing`), pinning, and click-to-recopy.
6. **Volume Mixer**: 27-tick SVG rotary master knob, per-app vertical faders with real `.exe` icons, and instant Windows default audio endpoint switching (`IPolicyConfig`).
7. **Antigravity Workspace**: Auto-detects active conversations in `~/.gemini/antigravity/brain/` (`update_focus`, `update_steps`, `ask_question`) plus optional `~/.gemini/config/hooks.json` lifecycle bridge (`island-agy-hook.exe`) and one-click `Go to Antigravity` window focus.

## Enabling Full YouTube Web & Spotify Web Controls (Shuffle / Repeat / Sub-Second Seek)
Native Windows `SMTC` works automatically with zero browser setup. To also unlock **Shuffle**, **Repeat**, and sub-second timeline scrubbing inside Chrome, Edge, or Brave:
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select `C:\Users\eijoj\Projects\navisle-island\browser-extension`.

## Running & Building
```powershell
# Build frontend
cmd /c "npm run build"

# Build native Windows overlay + Antigravity hook shim
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
cd src-tauri
cargo build --bins
```
