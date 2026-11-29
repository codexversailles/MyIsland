# MyIsland

Native Windows 10/11 Dynamic Island desktop overlay built with **Tauri v2**, **Rust (`windows` crate)**, **React 19**, and **SQLite**.

## Features & Panels (10-Dot Switcher Rail)

0. **Clock**: Live date, `72px` mist-transition digits, live seconds progress hairline, day/night zone badge, 4 customizable world cities, and 12h/24h + seconds toggles.
1. **Now Playing (Desktop + Web)**: Multi-session Windows `SMTC` + WASAPI audio-peak arbitration + blurred album-art ambient glow + Chromium MV3 companion extension (`browser-extension/`) for YouTube Web, YouTube Music, Spotify Web, and HTML5 players.
2. **Zen / Focus Timer**: Zen & Pomodoro modes with live progress bar and local procedural `White`, `Pink`, and `Brown` ambient noise (`AudioWorkletNode`). Mutually exclusive with active music playback.
3. **Notes**: SQLite-backed 3-column note gallery, live search, interactive checklists with progress bars, formatting toolbar, pinning, copy, and undoable delete.
4. **Inbox**: Live Windows toast notification capture (`UserNotificationListener` + Action Center `wpndatabase.db` reader) with `306×32` toast peek, app filter pills, and dismiss/clear controls.
5. **Clipboard**: Event-driven (`WM_CLIPBOARDUPDATE`) history for text, links, images, and files with password-manager exclusion (`ExcludeClipboardContentFromMonitorProcessing`), pinning, and click-to-recopy.
6. **Volume Mixer**: 27-tick metallic rotary master knob, per-app vertical faders with real `.exe` icons, and instant Windows default audio device switching (`IPolicyConfig`).
7. **Gmail**: Native Google OAuth 2.0 + PKCE sign-in (`127.0.0.1` auto-port) with unread badge, sender/subject preview, and one-click open in browser.
8. **Google Calendar**: 7-day agenda grouped by day with color-coded bars and direct Google Meet join links.
9. **Antigravity / Gemini**: Live `~/.gemini/antigravity/brain/` watcher and prompt runner with a neural CLI/thought trace viewport, completion notifications, stop/revert controls, and optional lifecycle hook shim (`MyIsland-hook.exe`).

## Edge Docking & Liquid Physics

- **Dockable on Top, Left, or Right** screen bezels (never Bottom).
- **1D Perimeter Flow**: Dragging smoothly contracts the pill into a sleek liquid capsule that bends cleanly around 90° top corners without snapping into corners, and carries subtle momentum on release.
- **Double-Click Return**: Double-clicking the closed pill flows strictly along the screen edges and around the top corner back to top-center.
- **Side-Edge Icon Mode**: Collapsed pills on Left/Right edges display compact icons only (zero horizontal text overflow).

## Setup & Privacy

- All personal data, notes, clipboard history, and Google OAuth tokens are stored locally in `%LOCALAPPDATA%\NavisleIsland\island.db` and never committed to git.
- To connect Gmail, Google Calendar, and Antigravity, create a Desktop App OAuth 2.0 client in Google Cloud Console and enter your Client ID & Client Secret in the Gmail panel.

### Optional: Chromium Web Media Extension
Native Windows `SMTC` works automatically. To enable **Shuffle**, **Repeat**, and sub-second timeline scrubbing in Chrome, Edge, or Brave:
1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the `browser-extension/` folder.

## Building & Running (`MyIsland.exe`)

```powershell
# 1. Install frontend dependencies & build dist/
npm install
npm run build

# 2. Build standalone release binaries (MyIsland.exe + MyIsland-hook.exe)
cd src-tauri
cargo build --release --bins

# 3. Launch MyIsland
.\target\release\MyIsland.exe
```
