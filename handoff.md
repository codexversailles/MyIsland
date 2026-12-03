# MyIsland: Full System & Session Handoff

This document provides complete technical, architectural, UI/UX, and historical context for **MyIsland** so any AI coding agent or developer can pick up work immediately without missing constraints or repeating past pitfalls.

---

## 1. Project Identity & Key Paths

- **Product Name**: `MyIsland` (Tauri identifier: `com.navisle.island`, originally inspired by https://navisle.com/)
- **What It Is**: A native Windows 10/11 Dynamic Island desktop overlay HUD housing 10 interactive utility panels, driven by spring physics, Navisle-matched blur-mist transitions, WebGL2 SDF fluid mechanics, raw Win32 APIs, and live Antigravity / Gemini CLI telemetry.
- **Project Root**: `C:\Users\eijoj\Projects\navisle-island`
  - *Important*: Even if an IDE workspace opens in another folder, **all project source edits, builds, and git operations belong in `C:\Users\eijoj\Projects\navisle-island`**.
- **GitHub Repository**: `https://github.com/codexversailles/MyIsland` (Private, branch `main`)
- **Local App Data & SQLite DB**: `%LOCALAPPDATA%\NavisleIsland\island.db` (plus `%LOCALAPPDATA%\NavisleIsland\clips\` for full-resolution clipboard PNGs)
  - *Security Rule*: **Never** delete `%LOCALAPPDATA%\NavisleIsland\island.db`, and **never** stage or commit `.db` files, OAuth client secrets, or tokens to Git.
- **Gemini Hook Config**: `%USERPROFILE%\.gemini\config\hooks.json`

---

## 2. Technology Stack

### Backend (`src-tauri/`)
- **Framework**: Tauri v2 (`tauri = "2"` with `tray-icon`, `image-png`, `custom-protocol`)
- **Language / Toolchain**: Rust (2021 edition, MSVC `x64` toolchain via Visual Studio 2022 `vcvars64.bat`)
- **Binaries**:
  1. `MyIsland.exe` (`src-tauri/src/main.rs`): Main desktop overlay application.
  2. `MyIsland-hook.exe` (`src-tauri/src/bin/island-agy-hook.rs`): Lightweight stdin-to-TCP hook shim invoked by Gemini/Antigravity hooks.
- **Key Crates**:
  - `windows = "0.58"` & `windows-core = "0.58"`: Win32 windowing (`WS_EX_NOACTIVATE`, `WS_EX_TOPMOST`, `WS_EX_LAYERED`, `WS_EX_TOOLWINDOW`, `WS_EX_TRANSPARENT`), `DwmSetWindowAttribute` (`DWMWA_TRANSITIONS_FORCEDISABLED`), `CreateMutexW` single-instance lock, WinRT SMTC (`GlobalSystemMediaTransportControlsSessionManager`), WASAPI (`IAudioEndpointVolume`, `IAudioSessionManager2`, `IPolicyConfig`), Win32 Clipboard (`AddClipboardFormatListener`, `CF_UNICODETEXT`, `CF_DIB`, `CF_HDROP`), WinRT `UserNotificationListener`.
  - `rusqlite = "0.32"` (`bundled`): Persistent local SQLite storage for notes, clipboard history, inbox notifications, OAuth tokens, and KV settings.
  - `tokio = "1"`, `tokio-tungstenite = "0.24"`, `reqwest = "0.12"` (`rustls-tls`): Async runtime, local TCP hook server, browser media WebSocket bridge, and Google OAuth / Gmail / Calendar REST calls.
  - `image = "0.25"`, `sha2 = "0.10"`, `base64 = "0.22"`, `chrono = "0.4"`, `notify = "7"`.

### Frontend (`src/`)
- **Framework**: React 19 + TypeScript 5.7 + Vite 6
- **Icons**: `@phosphor-icons/react`
- **IPC**: `@tauri-apps/api` (`invoke`, `listen`)
- **Rendering**: SVG `clipPath` + WebGL2 2D Signed Distance Field (`LiquidRenderer`) with premultiplied alpha and G2-continuous squircle/spline corners.
- **Styling**: Hand-crafted modular CSS (`tokens.css`, `island.css`, `detach-stage.css`, `clipboard-bento.css`, `volume-minimal.css`, `agy-cli.css`) + self-hosted `Geist` variable font (`public/fonts/geist-latin*.woff2`).

---

## 3. Directory & Architecture Map

```text
C:\Users\eijoj\Projects\navisle-island
├── handoff.md                     # Living system & session handoff guide
├── public/fonts/                  # Self-hosted Geist variable woff2 fallback fonts
├── src/
│   ├── main.tsx                   # React root entry (?window=detach routes to DetachStage) + CSS imports
│   ├── App.tsx                    # Top-level island state, 10-widget switcher, atomic swap stage, hide/restore state
│   ├── components/
│   │   ├── IslandStage.tsx        # Morphing pill/expanded shell, top-edge slide, right-click Hide menu & pull-back grab
│   │   ├── DetachStage.tsx        # Full-monitor pre-warmed WebGL2 stage for pull-off, 760x500 blank window, & drop-to-top blop
│   │   ├── SwitcherRail.tsx       # Top 10-panel switcher rail
│   │   ├── MistDigits.tsx         # Colon-segment right-aligned blur-mist digit crossfader
│   │   └── AudioMeter.tsx         # Live reactive audio equalizer bars
│   ├── engine/
│   │   ├── useIslandSpring.ts     # Asymmetric expand/contract spring physics, G2 2-segment SVG corners, & edge-swallow hide
│   │   ├── perimeterTrack.ts      # Top-edge sliding & G2-continuous flowing pill SVG path math
│   │   ├── liquidPhysics.ts       # Rayleigh-Lamb modes, Young-Laplace collapse, gravity fall, & t^(1/2) capillary blop
│   │   ├── liquidShader.ts        # Premultiplied-alpha WebGL2 2D SDF renderer (G2 squircles + catenoid top bridge)
│   │   ├── priorityMachine.ts     # Closed-pill priority state machine (toast, AGY, focus, media, clock)
│   │   └── noiseSynth.ts          # WebAudio gapless White / Pink / Brown ambient noise synthesizer
│   ├── widgets/                   # The 10 Switcher Panels (indices 0..9)
│   │   ├── ClockWidget.tsx        # [0] World city pill rail + split horological stage (no seconds)
│   │   ├── NowPlayingWidget.tsx   # [1] Closed blur-mist marquee + expanded media player & live timer
│   │   ├── FocusWidget.tsx        # [2] Zen / Pomodoro timer, SVG progress ring, ambient noise controls
│   │   ├── NotesWidget.tsx        # [3] Editorial index list + rich text/checklist note editor
│   │   ├── InboxWidget.tsx        # [4] Windows notification center mirror
│   │   ├── ClipboardWidget.tsx    # [5] 3-column Apple Dark Bento clipboard history (copy-only on click)
│   │   ├── VolumeMixerWidget.tsx  # [6] Minimal borderless skeuomorphic rotary Master + vertical app faders
│   │   ├── GmailWidget.tsx        # [7] Google OAuth PKCE inbox reader with cache & auto-refresh
│   │   ├── CalendarWidget.tsx     # [8] 7-day Google Calendar agenda view
│   │   └── AntigravityWidget.tsx  # [9] Live 5-line AGY/Gemini CLI stream, prompt runner & hook gates
│   └── styles/
│       ├── tokens.css             # Swiss font stack, dark matte surface tokens, easing curves
│       ├── island.css             # Core island shell, swap-mist animations, context menu, hidden grab strip
│       ├── detach-stage.css       # Full-monitor transparent WebGL2 canvas & hit-test shell
│       ├── clipboard-bento.css    # Borderless 3-column Apple Dark Bento grid & card tints
│       ├── volume-minimal.css     # Borderless minimal matte recessed wells, rotary dial & faders
│       └── agy-cli.css            # Borderless Swiss monospace 5-line flashing CLI feed
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json            # 460x280 `island` + pre-warmed full-monitor hidden `detach-stage` window
    ├── capabilities/default.json  # Capabilities enabled for ["island", "detach-stage"]
    └── src/
        ├── main.rs                # Single-instance mutex, Tauri setup, tray, DWM transition disable, commands
        ├── overlay.rs             # Win32 extended styles, top-edge locked placement, keyboard focus toggle
        ├── detach.rs              # Pre-warmed `detach-stage` window lifecycle, DWMWA_TRANSITIONS_FORCEDISABLED, IPC
        ├── hit_test.rs            # Dynamic click-through outside island/context-menu + outside-click/Esc dismiss for detach
        ├── storage.rs             # SQLite schema & CRUD (notes, clips, inbox, kv_settings)
        ├── media.rs               # WinRT SMTC + WebSocket media bridge + WASAPI window fallback + elapsed timer
        ├── audio.rs               # WASAPI master volume, per-app sessions & default audio output switching
        ├── clipboard.rs           # WM_CLIPBOARDUPDATE listener, PNG disk store, native CF_* writers (copy-only)
        ├── inbox.rs               # WinRT UserNotificationListener background sync
        ├── google_auth.rs         # Loopback PKCE OAuth, concurrent Gmail metadata fetch, 401 auto-refresh, Calendar
        ├── antigravity_bridge.rs  # TCP hook server (:47822), brain transcript scanner, agy CLI runner
        ├── tray.rs                # System tray menu (Show/Reset position, Quit)
        ├── fullscreen.rs          # Fullscreen detection module
        └── bin/
            └── island-agy-hook.rs # Fast fail-open stdin -> HTTP POST 127.0.0.1:47822 shim
```

---

## 4. UI/UX Design Language & Non-Negotiable Constraints

1. **Swiss Neo-Grotesque Typography**:
   - Font stack in `tokens.css`: `"PP Neue Montreal", "Neue Montreal", "Geist", "Helvetica Neue", Helvetica, Arial, sans-serif` (with self-hosted `Geist` variable `.woff2` files so typography stays crisp even if Neue Montreal isn't installed locally).
   - Tabular numerals (`font-variant-numeric: tabular-nums`) on all clocks, timers, volume percentages, and telemetry counters.
   - **Never** introduce soft/rounded display fonts (such as Outfit, Quicksand, or Nunito).
   - Closed-state top pill clock uses centered bold `13px` numerals (`letter-spacing: -0.02em`) with a subtle `9px` `AM`/`PM` meridiem tag.

2. **Strict Borderless & Shadowless Surfaces**:
   - The **Clipboard Bento** (`clipboard-bento.css`), **Minimal Volume Mixer** (`volume-minimal.css`), and **Antigravity CLI** (`agy-cli.css`) panels have **zero borders** (`border: 0` / `outline: none`).
   - Collapsed pills, pulled pills, detached `760×500` window, falling droplets, and capillary blops are **shadowless** (`#0a0a0a` matte obsidian). Only the expanded widget deck retains a subtle ambient shadow.

3. **G2-Continuous Corners Everywhere**:
   - **WebGL2 SDF (`liquidShader.ts`)**: `sdRoundBox` uses a superellipse squircle (`n = 3.4`, `rr = r * 1.16`) so straight edges transition into corners with zero curvature discontinuity.
   - **SVG Shell (`useIslandSpring.ts`, `perimeterTrack.ts`)**: `buildTopPath` and top-edge `buildFlowingBlobPath` use symmetric 2-segment G2 cubic Bezier splines (`C1` and `C2` collinear along each straight edge, meeting at 45° with matched curvature) for both outer corners and concave bezel ears.

4. **Top-Edge Lock, Pull-Off Detached Window, & Hide/Restore**:
   - **Top-Locked Placement**: Opens **centered at the top bezel** (`edge: "top", offset_ratio: 500`) on launch (`DockPosition::default()` in `main.rs`) and stays locked strictly to the **Top** screen edge (`overlay.rs`, `detach.rs`, `perimeterTrack.ts`). Can slide horizontally along the top bezel or double-click to glide back to center.
   - **Pull-Down Break-Free & Detached Window (`DetachStage.tsx`)**:
     - Grabbing and pulling downward from the collapsed pill (or from the `.island-pull-handle` lip at the bottom of the expanded island) stretches a WebGL2 catenoid capillary bridge (`uTopBridge*`) between `y = 0` and the full-width horizontal obsidian pill, pinching down to a central filament and snapping free (`42px` collapsed / `40px` expanded; `17px` gap at snap, `19–26px` max).
     - Pushing back up above `16px` re-wets the meniscus; **releasing while pulled/snapped** (`>= 28px` / `26px`) blooms seamlessly into a centered blank `760×500` matte `#0a0a0a` window.
     - Clicking outside the detached window or pressing `Esc` (`hit_test.rs`) triggers a Young-Laplace surface-tension crumple into a dense droplet, constant-acceleration fall straight to **top-center** (`offsetRatio: 500`), inertial-capillary $t^{1/2}$ water blop on the top bezel, and blur-mist UI reveal (`compactRevealSeq` / `.compact-mist-enter.is-return-reveal`).
     - Zero-flicker show/hide uses `DWMWA_TRANSITIONS_FORCEDISABLED`, `preserveDrawingBuffer: true`, and a 2-rAF WebGL swap-chain clear before hiding `detach-stage`.
   - **Right-Click Context Menu & Edge-Swallow Hide (`IslandStage.tsx`)**:
     - Right-clicking the island opens a compact `#0d0d0d` menu (`Hide for now`, `Open Window`, `Center on top`, `Quit MyIsland`).
     - **Hide for now** retracts the island upward into `y = 0` (`h → 0`, zero visible pixels) leaving a thin top-edge sensor strip. Hovering at the top edge reveals a `8px` curved obsidian bump that can be **pulled back down** (`>= 18px`) or clicked to restore the island.
   - Enforces a **single running instance** at startup via Win32 `CreateMutexW` (`Local\MyIslandSingleInstanceMutex`) held by `SingleInstanceGuard` for the lifetime of the process.
   - Non-activating overlay (`WS_EX_NOACTIVATE`) by default so clicking buttons/sliders never steals focus from the user's active app; `set_keyboard_focus(true/false)` temporarily toggles `WS_EX_NOACTIVATE` only while an `<input>` or `<textarea>` inside the island is focused.

---

## 5. Deep-Dive Subsystem Details

### Panel 0: Clock (`ClockWidget.tsx`)
- Seconds meter intentionally removed.
- Top horizontal world-city pill rail + split horological stage (large `MistDigits` time + meridiem on the left; sun/moon daylight icon, relative hour offset, concise date, and UTC tag on the right).
- Module-level `cachedClockConfig` prevents default-timezone flashes when remounting during widget swaps.

### Panel 1: Now Playing (`media.rs` + `NowPlayingWidget.tsx`)
- **Closed-State Edge Blur-Mist Marquee**: `CompactMediaRow` measures real DOM width (`useLayoutEffect` + `ResizeObserver` + `document.fonts.ready`). Short track titles stay static and centered; overflowing titles loop in a seamless dual-copy marquee with bidirectional alpha `mask-image` fades and `.compact-marquee-mist` (`backdrop-filter: blur(2.5px)` + surface gradient) overlays on both edges so text dissolves into mist instead of clipping abruptly.
- **Elapsed Time Tracking**: `media.rs` validates SMTC `LastUpdatedTime` (`UniversalTime > UNIX_EPOCH_100NS`, `-5s..=12h` window), extrapolates by `PlaybackRate`, and uses `FallbackTimelineState` (`Instant`-based elapsed tracker) for players that report `Playing` with a stuck `0:00` SMTC position or via `wasapi-window`.

### Panel 2: Zen / Focus Timer (`FocusWidget.tsx` + `noiseSynth.ts`)
- Segmented `Zen` / `Pomodoro` mode switch, `15m / 25m / 45m / 60m` preset pills, SVG completion ring while running, centered Pomodoro number inputs (native WebKit spin buttons stripped), and local WebAudio White/Pink/Brown ambient noise synthesis.

### Panel 3: Notes (`NotesWidget.tsx`)
- Full-width editorial index list with hairline dividers, pin icons, inline snippets, checklist completion pills (`done/total`), relative timestamps, and `+ New` pill.

### Panel 5: Apple Dark Bento Clipboard (`clipboard.rs` + `ClipboardWidget.tsx` + `clipboard-bento.css`)
- **Layout**: 3-column Apple Dark Bento grid (`repeat(3, minmax(0, 1fr))`, `grid-auto-rows: 74px`, `6px` gap, zero borders, subtle radial glow tints, gradient top accent bar on pinned tiles).
- **Content-Driven Sizing (No Snap on Delete)**: Tile spans are computed strictly from clip content/kind (`tileSpan(clip)`), **never** from array index (`2x1` `.is-wide`, `1x1` `.is-unit`, `1x2` `.is-tall`).
- **Copy-Only Behavior on Click (CRITICAL USER PREFERENCE)**: Clicking a bento card writes native clipboard formats (`CF_UNICODETEXT`, 32bpp `CF_DIB` + `"PNG"`, `CF_HDROP`) and shows `"Copied"` without synthesizing `Ctrl+V`.

### Panel 6: Minimal Skeuomorphic Volume Mixer (`audio.rs` + `VolumeMixerWidget.tsx` + `volume-minimal.css`)
- Borderless minimal skeuomorphic aesthetic: soft recessed matte wells (inset shadows only, `border: 0`), 15-tick matte rotary Master dial, plain mute button + tabular percentage readout, and recessed vertical fader slots for per-app WASAPI audio sessions + output device switcher.

### Panels 7 & 8: Gmail & Google Calendar (`google_auth.rs` + `GmailWidget.tsx` + `CalendarWidget.tsx`)
- Loopback PKCE OAuth (`127.0.0.1:<ephemeral_port>`) storing `google_tokens` and `google_client_config` in SQLite `kv_settings`.
- Concurrent `join_all` Gmail metadata fetch, `12s` timeout, automatic `401` token refresh retry, cached messages across tab switches, and one-click **Reconnect**.

### Panel 9: Antigravity / Gemini CLI Integration (`antigravity_bridge.rs` + `island-agy-hook.rs` + `AntigravityWidget.tsx` + `agy-cli.css`)
- Two-path telemetry: Rust hook relay (`MyIsland-hook.exe` -> `127.0.0.1:47822`) + real-time brain transcript scanner with anti-flicker hysteresis (`idle_confirm_streak >= 2`).
- Live 5-line Swiss monospace CLI feed that clears immediately when `status !== "working"`.

---

## 6. Chronological Summary of Conversation Decisions

To avoid re-introducing designs the user rejected, keep these decisions in mind:

1. **Typography & Panel Redesigns**: Replaced rounded soft fonts with Swiss neo-grotesque typography; removed seconds from Clock and redesigned Clock, Zen/Pomodoro (centered numerals), and Notes; suppressed duplicate `"Antigravity"` header pill; enforced top-center startup placement and single-instance mutex.
2. **Navisle Blur-Mist Audit**: Matched https://navisle.com/ overlapping `.swap-stage` blur-mist transitions and spring curves; refined `MistDigits` (segment-keyed synchronous diffing), circular `--swap-dir`, and flattened descendant compositing.
3. **Volume Mixer**: Minimal, borderless matte recessed design (`volume-minimal.css`).
4. **Clipboard Bento**: 3-column Apple Dark Bento grid (`clipboard-bento.css`) with zero borders, content-derived spans + FLIP gliding, and **copy-only** on click (no auto-paste).
5. **Music UI & Timer**: DOM-measured closed-state marquee with blur-mist edge dissolve and SMTC `LastUpdatedTime` + `PlaybackRate` + `Instant` fallback timer.
6. **AGY Live CLI**: Replaced Swarm Hive with a 5-line flashing CLI stream that clears immediately when work finishes.
7. **Gmail Retrieval**: Concurrent `join_all` metadata requests, `12s` timeouts, `401` refresh retry, cached messages, and one-click **Reconnect**.
8. **Pull-Off Blank Window & Droplet Return (`DetachStage`)**: Replaced cartoonish SVG gooey blobs with a pre-warmed full-monitor WebGL2 2D SDF renderer (`liquidShader.ts` + `liquidPhysics.ts`) using Rayleigh-Lamb modes, Young-Laplace crumple, gravity fall, and $t^{1/2}$ capillary water blop back to **top-center** on outside click / `Esc`; **removed drop shadows** on collapsed/pulled/detached surfaces; window opens **only on release** after pull.
9. **Navisle Catenoid Pull, Top-Edge Lock, Hide/Restore, & G2 Corners**:
   - Locked the island strictly to the **Top** screen edge (no side/corner docking).
   - Tuned the pull-down to match Navisle's tight, horizontal-pill catenoid filament snap (`42px`/`40px` pull, `17px` snap gap, `19–26px` max, re-wets on push-back).
   - Added a right-click `#0d0d0d` context menu with **Hide for now** (edge-swallow hide into `y = 0`, `8px` curved obsidian peek bump on hover, pull down `>= 18px` or click to restore).
   - Upgraded all WebGL2 SDF and SVG corners + bezel ears to **true G2 continuity** (`n = 3.4` superellipse squircles + symmetric 2-segment G2 cubic Bezier splines).

---

## 7. Windows Build, Stop & Relaunch Playbook

### Environment Quirks on This Machine
1. PowerShell blocks `npm.ps1` execution policy -> invoke npm/npx via `cmd /c "npm run build"` or `cmd /c "npx tsc --noEmit"`.
2. PowerShell 5.1 does not support `&&` outside `cmd /c` -> chain PowerShell statements with `;` and `$LASTEXITCODE`.
3. Cargo requires MSVC linker environment (`vcvars64.bat`) and `%USERPROFILE%\.cargo\bin` on `PATH`.
4. Always terminate `MyIsland.exe` before `cargo build --release --bin MyIsland`, otherwise MSVC `link.exe` will fail with `os error 5` (Access is denied) because the running binary locks `target\release\MyIsland.exe`.

### Standard Rebuild & Detached Relaunch Sequence

1. **Typecheck & build frontend**:
   ```powershell
   cd "C:\Users\eijoj\Projects\navisle-island"; cmd /c "npm run build"
   ```

2. **Stop running instance & build release Rust binary**:
   ```powershell
   taskkill /F /T /IM MyIsland.exe 2>$null; Start-Sleep -Milliseconds 800; cmd /c "`"C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat`" && set PATH=%USERPROFILE%\.cargo\bin;%PATH% && cd /d C:\Users\eijoj\Projects\navisle-island\src-tauri && cargo build --release --bin MyIsland"
   ```
   *(If hook shim changes were made, also pass `--bin MyIsland-hook` or `--bins`.)*

3. **Launch `MyIsland.exe` detached & verify single process**:
   ```powershell
   ([wmiclass]"Win32_Process").Create("C:\Users\eijoj\Projects\navisle-island\src-tauri\target\release\MyIsland.exe") | Out-Null; Start-Sleep -Milliseconds 600; Get-Process MyIsland | Select-Object ProcessName, Id, WorkingSet64
   ```
