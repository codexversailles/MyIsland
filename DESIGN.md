# Navisle Island Design Direction

Reading this as: Always-on-top Windows desktop Dynamic Island utility for power users and developers, in a calm hardware-blended obsidian notch language (1:1 Navisle specification), dial `ENERGY 1 / RHYTHM 2 / MOTION 3`.

## Three Dials
- **ENERGY 1**: Quiet peripheral utility that stays completely empty when nothing is active and never competes with foreground work.
- **RHYTHM 2**: Consistent `336×148` expanded deck with deliberate per-widget layouts (2-column clock, 3-row media deck, 3-column masonry galleries, rotary + vertical fader mixer).
- **MOTION 3**: Frame-synchronized Bezier spring morphing (`w, h, e, r`), blur-mist crossfades on shell expand/collapse and widget switches, and `.mist-digits` character dissolves.

## One-Line Decision Log (R-04, R-06, R-21, R-29, R-31)
- **Surface (`#0a0a0a`)**: Blends cleanly into the top physical display bezel and camera housing so the notch reads as hardware, not a floating popup (fixed dark surface by hardware-integration design).
- **Palette & Single Accent**: Neutral obsidian (`#0a0a0a`), white (`#f5f5f5`), muted grey (`#b3b3b3`), plus one primary accent (`#6ea8fe`) reserved strictly for focus rings, unread dots, and active links; semantic status accents (`#ff453a` unread badge, `#ffb340` attention/saving).
- **Typography (`Segoe UI Variable Display` / `Segoe UI Variable Text`)**: Matches Windows 11 native OS chrome with optical display weights (`350` at `72px`) and tabular numerals (`tabular-nums`) to prevent jitter during live countdowns.
- **Icons (`@phosphor-icons/react`, Bold & Fill)**: Matches the 1:1 Navisle reference iconography with crisp geometric legibility at `10px..24px` (transport controls, pin, trash, speaker/mic, clock settings, send prompt) and zero decorative AI glyphs.
- **Radius Hierarchy**: `38px` outer squircle notch, `10px` inner cards and artwork, `8px` inputs and list rows, `999px` circular icon buttons and status pills.
- **Elevation**: Single blurred backdrop shadow (`blur(15px)`, `0.38` opacity) rendered only when expanded to separate the deck from bright app titlebars underneath.
