<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Codex-style 60 fps Floating PiP, Virtual Displays, X-Ray AX Picker &amp; Lean Desktop MCP for Google Antigravity — built on <a href="https://github.com/trycua/cua"><code>cua-driver</code></a>.</strong><br/>
  Zero npm dependencies · Requires <code>cua-driver &gt;= 0.88.0</code> (verified on <code>0.88.2</code>) · Auto-popup 60 fps macOS PiP (SCStream Hardware Frame Bridge, HEVC/H.264 MP4 Recording Gallery + Action Bookmarks, Smart Rescue, Virtual Cursor) · Native HD Region Crop &amp; Multi-Point Takeover Drag · Driver Runtime Tuning, Live Browser Grants &amp; Capture Stage Timing Waterfall · Native <code>0.88+</code> 3-Tool Packed &amp; 38-Tool Legacy MCP (-34.4% to -95.8% vs 228 KB baseline)
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文文档</a>
</p>

---

> **Minimum Runtime Requirement (`v0.8.0`): [`cua-driver >= 0.88.0`](https://github.com/trycua/cua) (Verified on `0.88.2`)**
>
> **AGY Computer Use `v0.8.0`** targets the modern **`cua-driver >= 0.88.0`** protocol exclusively (verified end-to-end on **`0.88.2`**). Older `<= 0.87` drivers are no longer supported in `v0.8.0` — if an older driver is detected, Settings displays an inline upgrade banner so you can upgrade in one click.
>
> **AGY Computer Use** is an independent Antigravity plugin packaged directly on top of the open-source **[`cua-driver`](https://github.com/trycua/cua)** (MIT License) cross-platform runtime, combining a zero-dependency lean desktop MCP proxy, a Codex-style live desktop & virtual-display preview Sidecar, and declarative Computer Use agent guidance into a single drop-in plugin.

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
      <br /><sub><b>X-Ray AX Picker &amp; Right Split Console</b> — 1600px HD Lightbox with Native HD Region Crop, live SSE timeline, <code>run_steps</code> export &amp; session manager</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-en.png" alt="AGY Computer Use Settings and Diagnostics (English)" width="100%" />
      <br /><sub><b>Host-Themed Settings &amp; Diagnostics</b> — Live KPIs, PiP controls, <code>cua-driver 0.88+</code> cockpit, live browser grants, runtime tuning &amp; capture timing waterfall</sub>
    </td>
  </tr>
</table>

### Visual MCP Tool Filtering (`-34.4%` to `-95.8%` Schema Size vs `228 KB` Baseline)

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

## What's New in `v0.8.0` (`cua-driver >= 0.88.0` / Verified on `0.88.2`)

- **Native `cua-driver 0.88+` 3-Tool Packed & 38-Tool Legacy MCP Surfaces**: Fully aligned to `cua-driver 0.88.2` — `apps`, `computer`, and declarative `browser` (`profile: "isolated"` / `"isolated:<name>"` + 1–20 ordered `steps`) in packed mode, and the consolidated 38-tool legacy surface (`click` with `button`/`count`/`hold`, `press_key` with `modifiers` / `"cmd+c"`, `drag` with continuous multi-point `path`, dedicated `hover`, `get_desktop_state` with `metadata_only` & `region`, `get_window_state` with `capture_timeout_ms` & `region`, unified `set_agent_cursor`, and 3-tool `browser_prepare`/`get_browser_state`/`browser_cdp`).
- **Driver Runtime Tuning, Cursor Badges & MCP Runtime Policies**: Configure persisted `cua-driver config` settings directly in Settings (`image.format`, `image.quality`, `max_image_dimension`, `cursor.badges`, `get_window_state.max_elements` / `max_depth` / `timeout_ms`, plus 1-click Reset), and control upstream MCP flags (`--allow-foreground`, `--foreground`, `--text-only`, and `capture_timeout_ms`) with automatic upstream hot-restart.
- **Browser Live Grants (`existing-profile`)**: Manage live in-memory `cua-driver grant existing-profile` sessions — copy the local Touch ID terminal grant CLI in one click, inspect active grants in real time, and revoke grants + close attached browser connections instantaneously from Settings (isolated browsers work out-of-the-box without grants).
- **Capture Stage Timing Waterfall, Structured `doctor --json` & macOS 27.3+ `per_app` Guidance**: Inspect per-stage capture latency (`timings_ms`: AX / Capture / Encode), active backend (`capture_backend`), hard `capture_timeout_ms` status, and `capture_ready` SCK warm-up telemetry; view structured `cua-driver doctor --json` probe summaries and run `cua-driver doctor --fix` to clear duplicate macOS LaunchServices app registrations; detect macOS 27.3+ `accessibility_scope: "per_app"` ("Choose Apps") scoping with actionable remediation hints.
- **Lightbox Native HD Region Crop & Multi-Point Takeover Drag Paths**: Toggle **HD Crop** inside the zoomed HD Lightbox to fetch an unscaled native-resolution pixel crop (`get_window_state.region`) of your zoomed viewport, and perform smooth freeform multi-point pointer drags in Takeover backed by `drag.path`.

---

## Why AGY Computer Use?

Compared to the historical **65-tool / 228 KB** upstream baseline, `cua-driver 0.88.2` streamlines its MCP surface while still lacking a built-in live preview UI, human-in-the-loop safety guardrails, or Antigravity host integration when operating background apps or macOS virtual displays (`agent_display`).

**AGY Computer Use** packages the full workflow cleanly on top of `trycua/cua`:

### 1. Flagship Codex-Style 60 fps Floating PiP (macOS Native, ON by Default) (`src/pip/`)
- **Native Non-Activating `NSPanel`, 60 fps GPU Stream, Hardware Frame Bridge & Privacy-Isolated HEVC/H.264 Recording Gallery**: Built with modular Swift (`src/pip/swift/*.swift`) + Cocoa + `ScreenCaptureKit` + `WKWebView` (async prewarmed & SHA-256 hash-cached) — zero Dock icon, floats across all Spaces, renders zero-copy `IOSurface` frames up to **60 fps** with single-slot backpressure coalescing, feeds `<10ms` Tier-0 hardware JPEG frames directly into `/api/frame` (`X-Frame-Source: scstream`), and **never steals keyboard/mouse focus**. Includes **60 fps privacy-isolated single-window 1080p H.264 / HEVC (H.265, ~42% smaller) MP4 recording** with `.events.json` action bookmarks, an in-pane **Recording Gallery** (`HTTP Range 206` playback + clickable bookmark jump), and cross-platform `cua-driver` recording fallback on Windows/Linux.
- **Timeline One-Click Replay, Parameterized Desktop Macros, Dual-Mode X-Ray & Mission Control**: Replay any captured action timeline directly through fail-closed Guardrails, save reusable parameterized macros (`<INPUT_TEXT>` / `{{param}}`, opt-in `run_macro` MCP tool), switch Lightbox X-Ray between **AX Tree** and **`cua-perception` Vision** with a 3-action quick bar (**Copy Locator | Direct Click | Annotate**), monitor multi-session runs in the **Mission Control** topbar pill, customize **Guardrail sensitive window title/URL keywords & per-tool switches** with timeline audit badges, pick the **`390×844` mobile virtual display preset**, and inspect real-time P50/P95 latency, SCStream hits, and **capture stage timing waterfall (`timings_ms` + `capture_ready`)** in Settings.
- **Cross-Platform Host Double-Esc**: Persistent CDP WebSocket pool with `Runtime.addBinding` pushes instant conversation context and cross-platform host **Double-Esc** emergency pause on macOS, Windows, and Linux.
- **Smart Rescue, Native `NSMenu`, Ghost Opacity & Tactile Physics**: Features **Smart Rescue** (`#pip-focus` rescues virtual-display windows back to the main display and focuses them), a native `NSMenu` window switcher and right-click context menu, idle **Resting Ghost Opacity (`0.55`)**, **magnetic corner snap**, and **content rubber-band spring** bounce-back — alongside one-click cross-app pin, lossless PNG clipboard copy, and cursor-pivot zoom with a live zoom pill.
- **Smart `Auto` Adaptive FPS & Content-Area Anchoring**: Starts at maximum smooth frame rate (60 fps on macOS GPU stream) and smoothly steps down under thermal pressure, Low Power Mode, or static `304` screens, snapping right back on motion (manual `60 / 30 / 15 / 10 / 6 / 3 fps` gears selectable). Anchors cleanly inside Antigravity's main content area (`top-left` default), tracks host window moves/resizes, and remembers dragged positions.
- **Per-Chat Isolation, Browser-Aware Tracking & Live Action Timeline**: The bundled MCP proxy pushes ordered in-flight (`start`/`finish`) activity signals to the Sidecar — resolving `pid`, `window_id`, `element_token` handles, `browser` isolated/step badges & `target_id` bindings, nested `run_steps`, localized app aliases (`Calculator` ↔ `计算器`), and deterministic per-conversation attribution — with automatic fallback to the Right Split Console on Windows/Linux.

### 2. Native `cua-driver 0.88+` Lean Desktop MCP Proxy with Hot Sync (`mcp_config.json` + `src/mcp/`)
- **Strict `cua-driver >= 0.88.0` Discovery, Runtime Policy Flags & Hot Restart**: Dynamically locates `cua-driver` on macOS, Windows, and Linux, launches `['mcp']` for packed profiles and `['mcp', '--legacy-mcp']` for classic profiles, and appends configurable **`--allow-foreground`**, **`--foreground`**, and **`--text-only`** flags — automatically hot-restarting upstream whenever profile mode, foreground policy, text-only mode, or custom binary path changes.
- **6 curated tool profiles** (`AGY_CU_TOOL_PROFILE`, live `notifications/tools/list_changed` hot-sync; schema reductions measured against the historical **228 KB** full-legacy baseline):
  - `packed` *(0.88+ ultra-lean)*: **4 tools (9.6 KB, -95.8% vs 228 KB baseline)** — `apps`, `computer`, plus local synthetic `annotate_screen` & `wait_for_user_step`, with full Floating PiP auto-pop, Virtual Cursor (`point`/`hover`/`drag`/`scroll`), Pause/Resume, Watchdog, and Protected-App Guardrail parity.
  - `packed+browser` *(0.88+ ultra-lean + declarative browser)*: **5 tools (11.1 KB, -95.1% vs 228 KB baseline)** — `packed` plus the declarative `browser` tool (`profile: "isolated"` / `"isolated:<name>"` and 1–20 ordered `steps`: `navigate`, `click`, `type`, `scroll`, `eval`, `cdp`, `tab`).
  - `desktop` *(default)*: **37 core desktop tools (-34.4% legacy desktop reduction vs 228 KB baseline)** — all 35 non-browser `cua-driver 0.88.2` desktop tools (`click` with `button`/`count`/`hold`, `hover`, `drag` with multi-point `path`, `press_key` with `modifiers`, `get_desktop_state` with `metadata_only`/`region`, `get_window_state` with `capture_timeout_ms`/`region`, `set_agent_cursor`, `parse_visual_regions`, `agent_display`, etc.) plus local synthetic `annotate_screen` & `wait_for_user_step`.
  - `desktop+browser`: **40 tools (-18.0% legacy desktop+browser reduction vs 228 KB baseline)** — `desktop` core plus the 3 `cua-driver 0.88.2` browser tools (`browser_prepare`, `get_browser_state`, `browser_cdp`) with full target attribution.
  - `minimal`: **18 essential tools (-69.5% vs 228 KB baseline)** — 16 essential classic desktop tools (`list_apps`, `list_windows`, `get_window_state`, `get_desktop_state`, `launch_app`, `bring_to_front`, `agent_display`, `set_window_frame`, `click`, `hover`, `drag`, `scroll`, `type_text`, `press_key`, `set_value`, `run_steps`) plus `annotate_screen` & `wait_for_user_step`.
  - `full`: **All 38 upstream `cua-driver 0.88.2` legacy tools + `annotate_screen` + `wait_for_user_step` (40 total)** passed through unchanged.
  - Optional fine-grained overrides via `AGY_CU_EXTRA_TOOLS` (including opt-in `run_macro`) and `AGY_CU_DISABLE_TOOLS` (comma-separated tool names).
- **Resilient & Fail-Closed**: Byte-exact NDJSON framing (`src/shared/ndjson.mjs`), strict `conversation_id` stripping before forwarding upstream (preserving `additionalProperties: false` on `apps`/`computer`/`browser`/`parse_visual_regions`), local rejection of stripped/malformed calls, automatic upstream crash recovery with transparent MCP `initialize` re-handshake, and graceful missing-runtime install guidance.

### 3. Host-Themed Right Split Console, X-Ray AX Picker & Dual-Layer HD View (`sidecars/live_pane` + `src/sidecar/`)
- **Live Antigravity Theme Sync, Active Sessions & SSE Audit Timeline**: Dynamically inherits Antigravity's live theme tokens (`--background`, `--primary`, `--card-border`, `--success`, `--warning`, `--error`) — shows a calm standby card (1-click **Floating PiP** / **Pop Out**, macOS virtual display toggle, 2-step Emergency Stop), an **Active Sessions Manager** with 2-step per-session revoke (Admin-only), **SSE real-time events** with instant `autoFollow`, a 16-frame **Recent Actions** filmstrip & 40-item on-demand timeline (with isolated browser & step-count badges) plus privacy-redacted **`run_steps` export**, and a filterable window list.
- **Unified Virtual Cursor, Lightbox Native HD Region Crop & X-Ray AX Picker ("Point & Prompt")**: Synchronized **Virtual Cursor overlay** renders live agent pointer motion and click cues consistently across PiP, Aux Pane, HD Lightbox, and standalone HD `/viewer`. Expanding any preview into the HD Lightbox (`1600px`, shortcuts `Space`, `+`/`-`/`0`, `C`, `S`, lossless PNG download & 1-click clipboard copy) unlocks both **HD Crop** (unscaled native pixel crop of the zoomed viewport via `cua-driver region`) and the **X-Ray AX / Vision Element Picker ("Point & Prompt")**.
- **Zero-Interference Fast Streaming & Read-Only HD Pop-out (`⤢`, `/viewer`)**: Streams over a single persistent `cua-driver mcp` bridge in JPEG (`q=82`, **3.5×–4.3× smaller** than PNG) with hard `capture_timeout_ms` protection, single-flight + micro-cache coalescing, SHA-1 ETag `304` deduplication, idle polling backoff, and least-privilege `viewerToken` isolation for standalone pop-outs.

### 4. Human-in-the-Loop Coop, Step-by-Step Coaching, Watchdog & Complete Takeover (zero API keys)
- **Click-Through Screen Annotations & Step-by-Step Coaching (`annotate_screen` + `wait_for_user_step`)**: Native macOS non-activating `ignoresMouseEvents` overlay panel (with cross-platform UI fallback in Aux Pane / Lightbox) draws boxes, arrows, pulse dots, and step labels mapped to target windows or displays (`Esc` clears immediately), plus optional `annotateOnAction` step bubbles. Pair with `wait_for_user_step` for interactive multi-step coaching via a 1-line **Guided Step Capsule** that auto-advances on target window UI/title changes or manual **Next / Skip / Cancel**.
- **Lightweight Background Watchdog (Default ON, Zero External API Keys)**: Deterministic local watcher (`src/sidecar/watchdog.mjs`, zero screenshots/LLM) detects newly appeared system auth/permission dialogs (`SecurityAgent`, `CoreServicesUIAgent`, `UserNotificationCenter`, `universalAccessAuthWarn`), blocking login/CAPTCHA/2FA titles, and activity stalls (`10..120s`, default `25s`) during active runs — surfacing a 1-line alert capsule with 1-click **Take Over**, **Pause**, and per-run deduped **Dismiss**.
- **Instant Pause/Resume, Double-`Esc` Stop, Opt-In Mouse Yield & Multi-Point Takeover Hand-Back Loop**: Independent Agent Pause/Resume gate (suspends MCP write calls up to 120s with optional resume steering notes or abort), active-run-gated Double-`Esc` instant pause, opt-in (default OFF) foreground main-display-only physical mouse yield (`>=80pt` relative HID movement within 300ms, ignoring software pointer warps and virtual-display parallel work), and Admin-only direct **Takeover** (click, multi-point `drag.path` gestures with live preview, scroll, type, and `Cmd`/`Ctrl` hotkey chords via opt-in PiP key input) inside PiP Expanded & HD Lightbox — backed by a privacy-safe action journal (never storing typed text) and 1-line **Hand Back to Agent** resume summary.
- **Fail-Closed Sensitive Action Guardrails**: Intercepts `kill_app`, destructive shortcuts (`Cmd+Backspace`, `Cmd+Shift+Backspace`, `Cmd+Q`, `Cmd+Option+Esc`, `Ctrl+Alt+Del`, including `press_key` with `modifiers` and nested `run_steps`), and writes to customizable protected apps (`1Password`, `Keychain Access`, `System Settings`, `Bitwarden`) or sensitive window titles/URLs with a compact 1-line confirmation capsule (**Allow Once / Allow Session / Deny** + countdown) that fails closed on timeout or Sidecar unavailability.

### 5. Streamlined Host-Themed Settings, `0.88+` Driver Cockpit & Runtime Tuning (`src/cdp/` + `/settings`)
- **Clean Borderless Settings Canvas**: Mounts a monochrome **Computer Use** entry in Antigravity's left sidebar (sharing local `DevToolsActivePort` cleanly), opening a streamlined single-column canvas with underline tabs, host-aligned typography & theme colors, clickable quick-jump KPIs, default-collapsed power panels, and real-time bilingual (`zh-CN` / `en`) sync.
- **`cua-driver 0.88+` Runtime Cockpit, Live Browser Grants & Runtime Tuning**: Inspect live driver version (`>= 0.88.0` verification badge + 1-click upgrade), view structured `doctor --json` probe summaries & run **`doctor --fix`** to clean duplicate macOS LaunchServices registrations, manage **`existing-profile` Browser Live Grants** (copy Touch ID CLI / 1-click instant revoke), inspect **macOS 27.3+ `accessibility_scope` (`all_apps` vs `per_app`)** and **`capture_ready` SCK warm-up** + **per-stage `timings_ms` waterfall**, tune persisted `cua-driver config` (`agent_cursor.enabled`, `cursor.badges`, `image.format`/`quality`, `max_image_dimension`, `get_window_state` AX budgets), check optional `cua-perception` extension health, and run the on-demand 4-check self-test & TCC attribution diagnostics.
- **Built-In Update Checker, Interactive MCP Directory & Graceful Fallback**: Non-blocking GitHub update checks with redirect/symlink/dirty-worktree guards, recording-safe hot-reload, JSON backup export/import, visual MCP profile/override & foreground-policy controls, and seamless standalone fallback via **`⚙`** when CDP is off.

---

## Quick Start & Installation

### Prerequisites
1. **Node.js 20.11+** (Node 22 recommended)
2. Open-source **[`cua-driver >= 0.88.0` (`trycua/cua`)](https://github.com/trycua/cua)** signed system runtime (MIT; verified on **`0.88.2`**):
   - **macOS / Linux**:
     ```bash
     /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
     ```
   - **Windows (PowerShell)**:
     ```powershell
     irm https://cua.ai/driver/install.ps1 | iex
     ```
   - **Already installed an older `<= 0.87` driver?** Upgrade cleanly in place:
     ```bash
     cua-driver update --apply
     ```
3. **macOS only** — grant **Accessibility** and **Screen Recording** permissions to `CuaDriver.app`:
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```
   - **macOS 27.3+ note**: If Accessibility is scoped to **Selected apps only (`per_app`)**, add target apps under **System Settings → Privacy & Security → Accessibility → System & App Protection Override → Choose Apps** (Settings detects `per_app` automatically).
   - **Optional — Logged-in Chromium browser attachment**: Isolated driver-owned browsers (`profile: "isolated"`) work immediately without grants. To attach to your existing logged-in browser profile, enable `chrome://inspect/#remote-debugging` and run the Touch ID-confirmed live grant in your local terminal (can be revoked anytime with one click in Settings):
     ```bash
     cua-driver grant existing-profile
     ```

> No manual global `mcp_config.json` edits needed — enabling **AGY Computer Use** activates both the lean desktop MCP proxy and the live preview Sidecar together.

### Option 1: One-Prompt Install Inside Antigravity (Recommended)
Paste this directly into an Antigravity chat:
> Help me install the Antigravity plugin `https://github.com/LuisTheAbysswalker/agy-computer-use`: install or upgrade `cua-driver` to `>= 0.88.0` if missing/outdated, clone the repo into `~/.gemini/config/plugins/agy-computer-use` (on Windows: `%USERPROFILE%\.gemini\config\plugins\agy-computer-use`), verify with `npm test`, and guide me through enabling it in Customizations and granting macOS permissions if needed.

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
├── plugin.json                  # Antigravity plugin manifest (v0.8.0)
├── agy-market.json              # AGY Market metadata
├── mcp_config.json              # Bundled lean desktop MCP server registration
├── bin/mcp-proxy.mjs            # Executable stdio MCP filtering proxy
├── sidecars/live_pane/
│   ├── sidecar.json             # AUX_PANE Sidecar registration
│   └── main.mjs                 # Sidecar lifecycle & virtual-display cleanup
├── skills/agy-computer-use/
│   └── SKILL.md                 # Declarative GUI workflow & live preview skill
├── src/
│   ├── shared/                  # Constants, cua-driver >= 0.88.0 discovery, atomic settings, NDJSON framer, child cleanup
│   ├── mcp/                     # Curated 0.88+ tool profiles & crash-recovering fail-closed MCP proxy
│   ├── cua/                     # Persistent MCP bridge, target discovery, coalesced JPEG/PNG ETag & region capture
│   ├── pip/                     # Native macOS always-on-top NSPanel PiP helper, lifecycle manager & activity bridge
│   ├── cdp/                     # Antigravity left-sidebar CDP settings entry injector
│   └── sidecar/                 # Loopback auth, SSE events, replay exporter, driver cockpit/grants/tuning APIs, server & UI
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

- Runtime engine: **[`trycua/cua`](https://github.com/trycua/cua)** (`cua-driver >= 0.88.0`, MIT License) — this plugin is directly packaged on top of the open-source `cua-driver` runtime for Google Antigravity.

## License

MIT
