# MyIsland

Native Windows 10/11 Dynamic Island desktop overlay built with **Tauri v2**, **Rust (`windows` crate)**, **React 19**, **WebGL2 SDF**, and **SQLite**.

## Features & Panels (10-Dot Switcher Rail)

0. **Clock**: Split horological stage with world-city pills, `MistDigits` blur-mist transitions, daylight indicator, relative hour offset, and 12h/24h toggle.
1. **Now Playing (Desktop + Web)**: Multi-session Windows `SMTC` + WASAPI audio-peak arbitration, closed-state blur-mist edge marquee, live elapsed timeline, and Chromium MV3 companion extension (`browser-extension/`) for YouTube Web, YouTube Music, Spotify Web, and HTML5 players.
2. **Zen / Focus Timer**: Zen & Pomodoro modes with SVG progress ring and local procedural `White`, `Pink`, and `Brown` ambient noise (`AudioWorkletNode`). Mutually exclusive with active music playback.
3. **Notes**: SQLite-backed editorial note list and editor, live search, interactive checklists with progress counts, pinning, copy, and undoable delete.
4. **Inbox**: Live Windows toast notification capture (`UserNotificationListener` + Action Center `wpndatabase.db` reader) with `306×32` toast peek, app filter pills, and dismiss/clear controls.
5. **Clipboard**: Event-driven (`WM_CLIPBOARDUPDATE`) 3-column Apple Dark Bento history for text, links, images, and files with password-manager exclusion (`ExcludeClipboardContentFromMonitorProcessing`), pinning, and click-to-copy.
6. **Volume Mixer**: Borderless minimal matte rotary master knob, per-app vertical faders with real `.exe` icons, and instant Windows default audio device switching (`IPolicyConfig`).
7. **Gmail**: Native Google OAuth 2.0 + PKCE sign-in (`127.0.0.1` auto-port) with unread badge, sender/subject preview, and one-click open in browser.
8. **Google Calendar**: 7-day agenda grouped by day with color-coded bars and direct Google Meet join links.
9. **Antigravity / Gemini**: Live `~/.gemini/antigravity/brain/` watcher and prompt runner with a 5-line live CLI feed, completion notifications, stop/revert controls, and optional lifecycle hook shim (`MyIsland-hook.exe`).

## Top-Edge Interactions, Liquid Pull & G2 Geometry

- **Locked to Top Edge**: Opens centered at the top bezel and slides smoothly along the top edge (double-click to glide back to center).
- **Pull-Off Detached Window (WebGL2 SDF)**:
  - Pull downward from the collapsed pill (or from the grab lip at the bottom of the expanded island) to stretch a shadowless catenoid capillary bridge that pinches down and snaps free into a floating horizontal pill.
  - Releasing while pulled/snapped blooms smoothly into a centered `760×500` matte `#0a0a0a` window; pushing back up toward the top bezel re-wets and re-docks it.
  - Clicking outside the detached window or pressing `Esc` crumples it into a droplet, drops it to top-center, and settles with a capillary water-blop animation back into the collapsed island.
- **Right-Click Menu & Edge-Swallow Hide**:
  - Right-click the island for **Hide for now**, **Open Window**, **Center on top**, or **Quit MyIsland**.
  - Hiding tucks the island cleanly into the top screen edge; hovering at the top edge reveals a subtle curved obsidian bump that can be pulled downward (or clicked) to bring the island back.
- **G2-Continuous Corners**: Both the SVG island shell (`useIslandSpring` / `perimeterTrack`) and the WebGL2 SDF renderer (`liquidShader`) use G2-continuous curves (`n = 3.4` superellipse squircles and symmetric 2-segment cubic splines).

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
