<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Codex-style 60 fps Floating PiP, Virtual Displays, X-Ray AX Picker &amp; Lean Desktop MCP for Google Antigravity — built on <a href="https://github.com/trycua/cua"><code>cua-driver</code></a>.</strong><br/>
  Zero npm dependencies · Auto-popup 60 fps macOS PiP (SCStream Hardware Frame Bridge, HEVC/H.264 MP4 Recording Gallery + Action Bookmarks, Smart Rescue, Virtual Cursor) · Timeline One-Click Replay &amp; Parameterized Desktop Macros · Dual-Mode X-Ray (AX + Vision) · Customizable Guardrail Policy · Full `cua-driver 0.77.1–0.84.0+` Packed MCP Support (-34.4% to -96.6% schema)
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文文档</a>
</p>

---

> **Built Directly on Open-Source [`cua-driver` (`trycua/cua`)](https://github.com/trycua/cua)**  
> **AGY Computer Use** is an independent Antigravity plugin packaged directly on top of the open-source **[`cua-driver`](https://github.com/trycua/cua)** (MIT License) cross-platform runtime. It bundles a zero-dependency lean desktop MCP proxy, a Codex-style live desktop & virtual-display preview Sidecar, and declarative Computer Use agent guidance into a single drop-in Antigravity plugin.

---

## Visual Preview

### Always-on-Top Floating PiP (macOS Native `NSPanel`, Per-Chat Isolated)

<p align="center">
  <img src="assets/screenshots/pip-en.png" alt="AGY Computer Use Floating PiP inside Antigravity (English)" width="100%" />
</p>

### HD Lightbox X-Ray AX Picker + Host-Themed Settings & Diagnostics

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-en.png" alt="AGY Computer Use HD Lightbox X-Ray AX Picker and Right Split Console (English)" width="100%" />
      <br /><sub><b>X-Ray AX Picker &amp; Right Split Console</b> — 1600px HD Lightbox, live SSE timeline, <code>run_steps</code> / <code>cua_script</code> export &amp; session manager</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-en.png" alt="AGY Computer Use Settings and Diagnostics (English)" width="100%" />
      <br /><sub><b>Host-Themed Settings &amp; Diagnostics</b> — Live KPIs, PiP controls, <code>cua-driver</code> cockpit, macOS permissions &amp; one-click updates</sub>
    </td>
  </tr>
</table>

### Visual MCP Tool Filtering (`-34.4%` to `-95.8%` Schema Size)

<p align="center">
  <img src="assets/screenshots/mcp-tools-en.png" alt="AGY Computer Use MCP Tool Profiles (English)" width="100%" />
</p>

<details>
<summary><b>Preview Simplified Chinese UI (简体中文界面预览)</b></summary>
<br />
<p align="center">
  <img src="assets/screenshots/pip-zh.png" alt="AGY Computer Use Floating PiP (Simplified Chinese)" width="100%" />
</p>
<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-zh.png" alt="AGY Computer Use HD Lightbox X-Ray AX Picker and Right Split Console (Simplified Chinese)" width="100%" />
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-zh.png" alt="AGY Computer Use Settings (Simplified Chinese)" width="100%" />
    </td>
  </tr>
</table>
<p align="center">
  <img src="assets/screenshots/mcp-tools-zh.png" alt="AGY Computer Use MCP Tools (Simplified Chinese)" width="100%" />
</p>
</details>

---

## Why AGY Computer Use?

Raw `cua-driver` exposes **63 legacy MCP tools (228 KB baseline across all 65 tools with synthetic coop tools)** — including 12 browser tools that overlap with Antigravity's built-in `/browser` and Chrome DevTools plugin, deprecated endpoints, and cursor-animation knobs — and ships no built-in live preview UI inside Antigravity when operating background apps or macOS virtual displays (`agent_display`).

**AGY Computer Use** packages both capabilities cleanly on top of `trycua/cua`:

### 1. Flagship Codex-Style 60 fps Floating PiP (macOS Native, ON by Default) (`src/pip/`)
- **Native Non-Activating `NSPanel`, 60 fps GPU Stream, Hardware Frame Bridge & Privacy-Isolated HEVC/H.264 Recording Gallery**: Built with modular Swift (`src/pip/swift/*.swift`) + Cocoa + `ScreenCaptureKit` + `WKWebView` (async prewarmed & SHA-256 hash-cached) — zero Dock icon, floats across all Spaces, renders zero-copy `IOSurface` frames up to **60 fps** with single-slot backpressure coalescing, feeds `<10ms` Tier-0 hardware JPEG frames directly into `/api/frame` (`X-Frame-Source: scstream`), and **never steals keyboard/mouse focus**. Includes **60 fps privacy-isolated single-window 1080p H.264 / HEVC (H.265, ~42% smaller) MP4 recording** with `.events.json` action bookmarks, an in-pane **Recording Gallery** (`HTTP Range 206` playback + clickable bookmark jump), and cross-platform `cua-driver` recording fallback on Windows/Linux.
- **Timeline One-Click Replay, Parameterized Desktop Macros, Dual-Mode X-Ray & Mission Control (`v0.7.0`)**: Replay any captured action timeline directly through fail-closed Guardrails, save reusable parameterized macros (`<INPUT_TEXT>` / `{{param}}`, opt-in `run_macro` MCP tool), switch Lightbox X-Ray between **AX Tree** and **`cua-perception` Vision** with a 3-action quick bar (**Copy Locator | Direct Click | Annotate**), monitor multi-session runs in the **Mission Control** topbar pill, customize **Guardrail sensitive window title/URL keywords & per-tool switches** with timeline audit badges, pick the **`390×844` mobile virtual display preset**, and inspect real-time P50/P95 latency & SCStream hits in Settings' **pure SVG Performance Sparkline** + **`packed` 96.6% token-savings guide**.
- **Cross-Platform Host Double-Esc & `cua-driver 0.84.0+` Ready**: Persistent CDP WebSocket pool with `Runtime.addBinding` pushes instant conversation context and cross-platform host **Double-Esc** emergency pause on macOS, Windows, and Linux; `FrameCaptureService` omits legacy `max_dimension` on modern drivers for full `cua-driver 0.82–0.84+` strict-schema compatibility while keeping legacy fallback intact.
- **Smart Rescue, Native `NSMenu`, Ghost Opacity & Tactile Physics**: Features **Smart Rescue** (`#pip-focus` rescues virtual-display windows back to the main display and focuses them), a native `NSMenu` window switcher and right-click context menu, idle **Resting Ghost Opacity (`0.55`)**, **magnetic corner snap**, and **content rubber-band spring** bounce-back — alongside one-click cross-app pin, lossless PNG clipboard copy, and cursor-pivot zoom with a live zoom pill.
- **Smart `Auto` Adaptive FPS & Content-Area Anchoring**: Starts at maximum smooth frame rate (60 fps on macOS GPU stream) and smoothly steps down under thermal pressure, Low Power Mode, or static `304` screens, snapping right back on motion (manual `60 / 30 / 15 / 10 / 6 / 3 fps` gears selectable). Anchors cleanly inside Antigravity's main content area (`top-left` default), tracks host window moves/resizes, and remembers dragged positions.
- **Per-Chat Isolation, Browser-Aware Tracking & Live Action Timeline**: The bundled MCP proxy pushes ordered in-flight (`start`/`finish`) activity signals to the Sidecar — resolving `pid`, `window_id`, `element_token` handles, `desktop+browser` `target_id` bindings, nested `run_steps`, localized app aliases (`Calculator` ↔ `计算器`), and deterministic per-conversation attribution — with automatic fallback to the Right Split Console on Windows/Linux.

### 2. Manifest-Aware Lean Desktop MCP Proxy with Hot Sync (`mcp_config.json` + `src/mcp/`)
- **Automatic `cua-driver 0.77.1+` manifest probing & cross-platform discovery**: Dynamically locates `cua-driver` on macOS, Windows, and Linux and probes `cua-driver manifest` (cached by binary `mtime`/`size`) to automatically pass `['mcp', '--legacy-mcp']` for classic profiles and `['mcp']` for packed profiles while remaining 100% backwards-compatible with `cua-driver <= 0.76`. Hot-restarts upstream automatically when switching between `packed` and classic profiles or changing custom binary path.
- **6 curated tool profiles** (`AGY_CU_TOOL_PROFILE`, live `notifications/tools/list_changed` hot-sync):
  - `packed` *(0.77.1+ ultra-lean)*: **4 tools (9.6 KB, -95.8% schema size)** — `apps`, `computer`, plus local synthetic `annotate_screen` & `wait_for_user_step`, with full Floating PiP auto-pop, Virtual Cursor (`point`/`drag`/`scroll`), Pause/Resume, Watchdog, and Protected-App Guardrail parity (automatically downgrades to `desktop` with a warning log on `cua-driver <= 0.76`).
  - `packed+browser` *(0.77.1+ ultra-lean + browser)*: **5 tools (11.1 KB, -95.1% schema size)** — `packed` plus the unified `browser` dispatcher (gracefully downgrades to `desktop+browser` on `<= 0.76`).
  - `desktop` *(default)*: **36 core desktop tools (-34.4% schema size)** — 34 core `cua-driver` desktop tools (including `parse_visual_regions` for the optional `cua-perception` extension) plus local synthetic `annotate_screen` & `wait_for_user_step`; preserves `agent_display` virtual display across all driver versions while stripping browser-conflicting, deprecated, and cursor-knob tools.
  - `desktop+browser`: **48 tools (-18.0% schema size)** — `desktop` core plus **12 real `cua-driver` browser automation tools** (`page`, `get_browser_state`, `browser_prepare`, `browser_navigate`, `browser_motion_policy`, `browser_click`, `browser_type`, `browser_select`, `browser_dialog`, `browser_set_input_files`, `browser_download`, `browser_pointer`) with full target attribution.
  - `minimal`: **18 essential tools (-69.5% schema size)** — 16 essential classic desktop tools plus `annotate_screen` & `wait_for_user_step` for low context overhead.
  - `full`: **All 63 upstream legacy `cua-driver` tools + `annotate_screen` + `wait_for_user_step` (65 total, 228 KB baseline)** passed through unchanged.
  - Optional fine-grained overrides via `AGY_CU_EXTRA_TOOLS` and `AGY_CU_DISABLE_TOOLS` (comma-separated tool names).
- **Resilient & Fail-Closed**: Byte-exact NDJSON framing (`src/shared/ndjson.mjs`), strict `conversation_id` stripping before forwarding upstream (preserving `additionalProperties: false` on `apps`/`computer`/`parse_visual_regions`), local rejection of stripped/malformed calls, automatic upstream crash recovery with transparent MCP `initialize` re-handshake, and graceful missing-runtime install guidance.

### 3. Host-Themed Right Split Console, X-Ray AX Picker & Dual-Layer HD View (`sidecars/live_pane` + `src/sidecar/`)
- **Live Antigravity Theme Sync, Active Sessions & SSE Audit Timeline**: Dynamically inherits Antigravity's live theme tokens (`--background`, `--primary`, `--card-border`, `--success`, `--warning`, `--error`) — shows a calm standby card (1-click **Floating PiP** / **Pop Out**, macOS virtual display toggle, 2-step Emergency Stop), an **Active Sessions Manager** with 2-step per-session revoke (Admin-only), **SSE real-time events** with instant `autoFollow`, a 16-frame **Recent Actions** filmstrip & 40-item on-demand timeline with privacy-redacted **`run_steps` / `cua_script` (15-tool `run_script` sandbox) export**, and a filterable window list.
- **Unified Virtual Cursor & Lightbox X-Ray AX Picker ("Point & Prompt")**: Synchronized **Virtual Cursor overlay** renders live agent pointer motion and click cues consistently across PiP, Aux Pane, HD Lightbox, and standalone HD `/viewer`. Expanding any preview into the HD Lightbox (`1600px`, shortcuts `Space`, `+`/`-`/`0`, `C`, `S`, lossless PNG download & 1-click clipboard copy) unlocks the **X-Ray AX Element Picker ("Point & Prompt")** to inspect live accessibility boxes and click any UI element to copy a structured prompt locator.
- **Zero-Interference Fast Streaming & Read-Only HD Pop-out (`⤢`, `/viewer`)**: Streams over a single persistent `cua-driver mcp` bridge in JPEG (`q=82`, **3.5×–4.3× smaller** than PNG) with single-flight + micro-cache coalescing, SHA-1 ETag `304` deduplication, idle polling backoff, and least-privilege `viewerToken` isolation for standalone pop-outs.

### 4. Human-in-the-Loop Coop, Step-by-Step Coaching, Watchdog & Complete Takeover (`v0.4.0`–`v0.5.0`, zero API keys)
- **Click-Through Screen Annotations & Step-by-Step Coaching (`annotate_screen` + `wait_for_user_step`)**: Native macOS non-activating `ignoresMouseEvents` overlay panel (with cross-platform UI fallback in Aux Pane / Lightbox) draws boxes, arrows, pulse dots, and step labels mapped to target windows or displays (`Esc` clears immediately), plus optional `annotateOnAction` step bubbles. Pair with `wait_for_user_step` for interactive multi-step coaching via a 1-line **Guided Step Capsule** that auto-advances on target window UI/title changes or manual **Next / Skip / Cancel**.
- **Lightweight Background Watchdog (Default ON, Zero External API Keys)**: Deterministic local watcher (`src/sidecar/watchdog.mjs`, zero screenshots/LLM) detects newly appeared system auth/permission dialogs (`SecurityAgent`, `CoreServicesUIAgent`, `UserNotificationCenter`, `universalAccessAuthWarn`), blocking login/CAPTCHA/2FA titles, and activity stalls (`10..120s`, default `25s`) during active runs — surfacing a 1-line alert capsule with 1-click **Take Over**, **Pause**, and per-run deduped **Dismiss**.
- **Instant Pause/Resume, Double-`Esc` Stop, Opt-In Mouse Yield & Full Takeover Hand-Back Loop**: Independent Agent Pause/Resume gate (suspends MCP write calls up to 120s with optional resume steering notes or abort), active-run-gated Double-`Esc` instant pause, opt-in (default OFF) foreground main-display-only physical mouse yield (`>=80pt` relative HID movement within 300ms, ignoring software pointer warps and virtual-display parallel work), and Admin-only direct **Takeover** (click, drag with preview line, scroll, type, and `Cmd`/`Ctrl` hotkey chords via opt-in PiP key input) inside PiP Expanded & HD Lightbox — backed by a privacy-safe action journal (never storing typed text) and 1-line **Hand Back to Agent** resume summary.
- **Fail-Closed Sensitive Action Guardrails**: Intercepts `kill_app`, destructive shortcuts (`Cmd+Backspace`, `Cmd+Shift+Backspace`, `Cmd+Q`, `Cmd+Option+Esc`, `Ctrl+Alt+Del`, including nested `run_steps`), and writes to customizable protected apps (`1Password`, `Keychain Access`, `System Settings`, `Bitwarden`) with a compact 1-line confirmation capsule (**Allow Once / Allow Session / Deny** + countdown) that fails closed on timeout or Sidecar unavailability.

### 5. Streamlined Host-Themed Settings, Driver Cockpit & Virtual Cursor Workshop (`src/cdp/` + `/settings`)
- **Clean Borderless Settings Canvas**: Mounts a monochrome **Computer Use** entry in Antigravity's left sidebar (sharing local `DevToolsActivePort` cleanly), opening a streamlined single-column canvas with underline tabs, host-aligned typography & theme colors, clickable quick-jump KPIs, default-collapsed power panels, and real-time bilingual (`zh-CN` / `en`) sync.
- **`cua-driver` Runtime Cockpit, Optional Extensions & Virtual Cursor Workshop**: Inspect live driver version & capabilities (`packedMcp` / `legacyMcpFlag`), view truthful status of optional signed extensions (`cua-perception` via `cua-driver extension list --json`), switch `stable` / `nightly` channels, apply inline driver updates with automatic MCP bridge reconnect, run the on-demand **4-check end-to-end self-test** & **TCC attribution diagnostics**, and customize native virtual cursor **style**, **timing**, **effects**, **badges**, and **themes**.
- **Built-In Update Checker, Interactive MCP Directory & Graceful Fallback**: Non-blocking GitHub update checks with redirect/symlink/dirty-worktree guards, recording-safe hot-reload, JSON backup export/import, visual 65-tool profile/override directory, and seamless standalone fallback via **`⚙`** when CDP is off.

---

## Quick Start & Installation

### Prerequisites
1. **Node.js 20.11+** (Node 22 recommended)
2. Open-source **[`cua-driver` (`trycua/cua`)](https://github.com/trycua/cua)** signed system runtime (MIT):
   - **macOS / Linux**:
     ```bash
     /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
     ```
   - **Windows (PowerShell)**:
     ```powershell
     irm https://cua.ai/driver/install.ps1 | iex
     ```
3. **macOS only** — grant **Accessibility** and **Screen Recording** permissions to `CuaDriver.app`:
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```

> No manual global `mcp_config.json` edits needed — enabling **AGY Computer Use** activates both the lean desktop MCP proxy and the live preview Sidecar together.

### Option 1: One-Prompt Install Inside Antigravity (Recommended)
Paste this directly into an Antigravity chat:
> Help me install the Antigravity plugin `https://github.com/LuisTheAbysswalker/agy-computer-use`: install the `cua-driver` runtime if missing, clone the repo into `~/.gemini/config/plugins/agy-computer-use` (on Windows: `%USERPROFILE%\.gemini\config\plugins\agy-computer-use`), verify with `npm test`, and guide me through enabling it in Customizations and granting macOS permissions if needed.

### Option 2: Install via AGY Market (GitHub URL)
Open **AGY Market** in Antigravity → click **Add URL (`链接添加`)** → paste:
```text
https://github.com/LuisTheAbysswalker/agy-computer-use
```

### Option 3: Manual CLI Install
- **macOS / Linux**:
  ```bash
  mkdir -p ~/.gemini/config/plugins
  git clone https://github.com/LuisTheAbysswalker/agy-computer-use.git ~/.gemini/config/plugins/agy-computer-use
  ```
- **Windows (PowerShell)**:
  ```powershell
  New-Item -ItemType Directory -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
  git clone https://github.com/LuisTheAbysswalker/agy-computer-use.git "$env:USERPROFILE\.gemini\config\plugins\agy-computer-use"
  ```

### Enable & Verify
1. Open Antigravity **Customizations → Plugins** (`customization://agy-computer-use`) and enable **AGY Computer Use** (reload/refresh MCP once if Antigravity was already running).
2. Try a quick smoke prompt in chat:
   > `Use computer use to open Calculator and calculate 17 * 23.`
   - On **macOS**, the floating PiP pops up automatically in the top-left of the conversation area and tracks Calculator live.
   - On **Windows / Linux**, the Right Split Console opens automatically to stream the target window live.

---

## Architecture

```text
agy-computer-use/
├── plugin.json                  # Antigravity plugin manifest
├── agy-market.json              # AGY Market metadata
├── mcp_config.json              # Bundled lean desktop MCP server registration
├── bin/mcp-proxy.mjs            # Executable stdio MCP filtering proxy
├── sidecars/live_pane/
│   ├── sidecar.json             # AUX_PANE Sidecar registration
│   └── main.mjs                 # Sidecar lifecycle & virtual-display cleanup
├── skills/agy-computer-use/
│   └── SKILL.md                 # Declarative GUI workflow & live preview skill
├── src/
│   ├── shared/                  # Constants, cua-driver discovery, atomic settings, NDJSON framer, child cleanup
│   ├── mcp/                     # Curated tool profiles & crash-recovering fail-closed MCP proxy
│   ├── cua/                     # Persistent MCP bridge, target discovery, coalesced JPEG/PNG ETag capture
│   ├── pip/                     # Native macOS always-on-top NSPanel PiP helper, lifecycle manager & activity bridge
│   ├── cdp/                     # Antigravity left-sidebar CDP settings entry injector
│   └── sidecar/                 # Loopback auth, SSE events, replay exporter, driver cockpit APIs, popout launcher, server, PiP/Settings/Companion UI
└── tests/                       # Built-in `node --test` unit & integration suite
```

## Development & Testing

```bash
# Run unit & integration tests (zero third-party dependencies)
npm test

# Preview the Sidecar UI standalone in your browser
npm run dev
# Open http://127.0.0.1:47321/?token=dev-token
```

## Credits & Upstream Foundation

- Runtime engine: **[`trycua/cua`](https://github.com/trycua/cua)** (`cua-driver`, MIT License) — this plugin is directly packaged on top of the open-source `cua-driver` runtime for Google Antigravity.

## License

MIT
