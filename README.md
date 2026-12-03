<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>All-in-one Computer Use plugin for Google Antigravity — packaged directly on top of the open-source <a href="https://github.com/trycua/cua"><code>cua-driver</code> (<code>trycua/cua</code>)</a> runtime.</strong><br/>
  Zero npm dependencies · Lean MCP filtering proxy (-38% to -71% schema bloat) · Auto-popup Codex-style floating macOS PiP · Ultra-clean companion pane &amp; full-width Settings
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文文档</a>
</p>

---

> **Built Directly on Open-Source [`cua-driver` (`trycua/cua`)](https://github.com/trycua/cua)**  
> **AGY Computer Use** is an independent Antigravity plugin packaged directly on top of the open-source **[`cua-driver`](https://github.com/trycua/cua)** (MIT License) cross-platform runtime. It bundles a zero-dependency lean desktop MCP proxy, a Codex-style live desktop & virtual-display preview Sidecar, and declarative Computer Use agent guidance into a single drop-in Antigravity plugin.

---

## Why AGY Computer Use?

Raw `cua-driver` exposes **63 MCP tools (~212 KB of JSON schemas)** — including 12 browser tools that overlap with Antigravity's built-in `/browser` and Chrome DevTools plugin, deprecated endpoints, and cursor-animation knobs — and ships no built-in live preview UI inside Antigravity when operating background apps or macOS virtual displays (`agent_display`).

**AGY Computer Use** packages both capabilities cleanly on top of `trycua/cua`:

### 1. Lean Desktop MCP Proxy (`mcp_config.json` + `src/mcp/`)
- **Automatic cross-platform runtime discovery**: Dynamically locates `cua-driver` on macOS, Windows, and Linux (zero hardcoded paths; re-checks lazily if installed after launch).
- **Curated tool profiles** (`AGY_CU_TOOL_PROFILE`):
  - `desktop` *(default)*: **33 core desktop tools (~132 KB, -37.8% schema size)** — removes browser-conflicting tools, deprecated endpoints, and vanity cursor controls while keeping full background automation (`run_steps`, `run_script`, `get_window_state`, `invoke_menu`, `agent_display`, `set_window_frame`, clipboard, sessions).
  - `minimal`: **16 essential tools (~62 KB, -70.6% schema size)** for ultra-low context overhead.
  - `full`: Passes all upstream `cua-driver` tools through unchanged.
  - Optional fine-grained overrides via `AGY_CU_EXTRA_TOOLS` and `AGY_CU_DISABLE_TOOLS` (comma-separated tool names).
- **Resilient & Fail-Closed**:
  - Byte-exact NDJSON framing (`src/shared/ndjson.mjs`) with zero quadratic string copies.
  - Stripped or malformed `tools/call` requests are rejected locally before touching upstream.
  - Automatic upstream crash recovery with transparent MCP `initialize` re-handshake.
  - Missing runtimes degrade gracefully with install instructions instead of crash-looping.

### 2. Automatic Always-on-Top Floating PiP (macOS, Codex-Style, ON by Default) (`src/pip/`)
- **Native Non-Activating `NSPanel`**: Built directly with Swift + Cocoa + `WKWebView` (auto-compiled & hash-cached on first run) — zero Dock icon (`NSApplication.ActivationPolicy.accessory`), floats across all Spaces (`canJoinAllSpaces`), and **never steals keyboard/mouse focus**.
- **Automatic Popup & Idle Auto-Hide**: The bundled MCP proxy pushes non-blocking activity signals to the Sidecar whenever Antigravity runs a Computer Use tool; the floating PiP pops up automatically (adaptive portrait/landscape aspect ratio), shows live status badges, and gently fades away after configurable idle seconds (default `8s`). Dismissing with `✕` suppresses re-popping for the current task run.
- **Minimal Codex Controls**: Edge-to-edge frameless glass card, drag anywhere to reposition, double-click for smooth animated expand ↔ compact (with wheel zoom & drag pan), and hover-only translucent actions (Expand / Pause / 2-step Emergency Stop / Hide).
- **Configured in Settings (`autoPip: true` by default)**: Toggle auto-popup, choose screen corner (`top-right` / `bottom-right` / `top-left` / `bottom-left`), size (`compact` / `medium` / `large`), auto-hide delay, or test-pop immediately in 1 click.

### 3. Ultra-Clean Right Aux Pane Companion & Dual-Layer HD View (`sidecars/live_pane` + `src/sidecar/`)
- **Minimal Companion Layout**: Single-row header with live status + 1-click **Floating PiP** toggle + **`⚙`** Settings shortcut, a frameless preview viewport with hover-only quick buttons (`PiP` / `Pause` / lossless `PNG` snapshot / HD pop-out), and a slim single-row bottom dock (window picker with `✦ Auto-follow`, macOS virtual display toggle, 2-step Emergency Stop).
- **Zero-Interference Fast Streaming**: Streams over a single persistent `cua-driver mcp` bridge using `display_only: true, include_accessibility_tree: false` in JPEG (`q=82`, **3.5×–4.3× smaller** than PNG) with single-flight + 40 ms micro-cache coalescing, SHA-1 ETag `304` deduplication, `max_image_dimension` `1600px` HD zoom, and on-demand lossless **PNG** snapshots.
- **Read-Only Standalone HD Pop-out (`⤢`)**: Launches a chromeless monitor window scoped with a read-only `viewerToken` (scrubbed from browser history, backed by `HttpOnly; SameSite=Strict` reload cookies while APIs strictly enforce header tokens).

### 4. Native Left-Sidebar Full-Width Settings & Diagnostics Page (`src/cdp/` + `/settings`)
- **Powertools-Style Left-Sidebar Entry**: When Antigravity runs with `--remote-debugging-port` (reusing the same local `DevToolsActivePort` alongside `agy-powertools` with zero React/router patching and zero conflicts), a native **Computer Use** button mounts directly in Antigravity's left sidebar and opens a full-width Settings & Diagnostics view inside the main canvas.
- **Graceful Fallback**: Even without a CDP debug port, clicking the **`⚙`** icon in the right Aux Pane opens the exact same Settings page cleanly in a standalone window.
- **Shared Atomic Config (`settings.json`)**: Stored at `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json` and hot-read by **both** the Sidecar and the MCP proxy — visually switch tool profiles (`minimal` / `desktop` / `full`), toggle any of the 63 individual tools, tune FPS/JPEG quality/resolution, pick macOS virtual-display presets, toggle `cua-driver` telemetry, launch macOS permission grants, or copy full diagnostics JSON.

---

## Prerequisites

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
3. On macOS, grant **Accessibility** and **Screen Recording** permissions to `CuaDriver.app`:
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```

> No manual global `mcp_config.json` edits needed — enabling **AGY Computer Use** activates both the lean desktop MCP proxy and the live preview Sidecar together.

---

## Installation

### Option 1: Install via AGY Market (GitHub URL)
Open **AGY Market** in Antigravity → click **Add URL (`链接添加`)** → paste this repository URL.

### Option 2: Manual / Local Development Symlink
```bash
git clone https://github.com/<your-username>/agy-computer-use.git
ln -s "$(pwd)/agy-computer-use" ~/.gemini/config/plugins/agy-computer-use
```
Enable **AGY Computer Use** in Antigravity Customizations (`customization://agy-computer-use`), then open the live preview panel via `sidecar://agy-computer-use/live_pane/`.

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
│   ├── cdp/                     # Antigravity left-sidebar CDP settings entry injector (coexists with Powertools)
│   └── sidecar/                 # Loopback auth, HTTP asset cache, popout launcher, server, PiP/Settings/Companion UI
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
