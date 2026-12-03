<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>All-in-one Computer Use plugin for Google Antigravity — packaged directly on top of the open-source <a href="https://github.com/trycua/cua"><code>cua-driver</code> (<code>trycua/cua</code>)</a> runtime.</strong><br/>
  Zero npm dependencies · Lean MCP filtering proxy (-38% to -71% schema bloat) · Fast JPEG live preview + lossless PNG snapshots · Dual-layer zoom &amp; HD pop-out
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

### 2. Codex-Style Live Preview Sidecar (`sidecars/live_pane` + `src/sidecar/`)
- **Zero-Interference Live Streaming**: Streams over a single persistent `cua-driver mcp` bridge using `display_only: true, include_accessibility_tree: false` — never steals focus and never invalidates active agent `element_token` snapshots.
- **Fast JPEG Streaming + True HD + Lossless PNG Snapshots**:
  - Streams live previews in JPEG (`q=82`, **3.5×–4.3× smaller** than PNG) with automatic schema fallback for older `cua-driver` releases.
  - Passes `max_image_dimension` alongside `max_dimension` so HD views deliver crisp `1600px` resolution beyond the default `1366px` global cap.
  - Clicking **Snapshot (`📷`)** captures a fresh lossless HD **PNG** while live (or saves the exact frozen frame when paused).
- **Dual-Layer Expand**:
  1. **In-Pane Zoom & Pan Lightbox**: Click the preview card to fill the Aux Pane at `1600px` HD, wheel-zoom, drag-pan (`ResizeObserver` + rAF-throttled HiDPI canvas), double-click to reset, `Esc` to exit.
  2. **Standalone HD Pop-out Window**: Click `⤢` to launch a chromeless monitor window scoped with a **read-only `viewerToken`** (automatically scrubbed from browser history via `history.replaceState`, backed by `HttpOnly; SameSite=Strict` page reload cookies while APIs strictly require header tokens).
- **Performance & Safety Engineering**:
  - **Single-flight + 40 ms micro-cache coalescing**: Concurrent or slightly offset requests from the Aux Pane and Pop-out window share one capture call.
  - **SHA-1 ETag / `304 Not Modified` deduplication**: Unchanged frames skip payload transfer, decode, and canvas repaint.
  - **Cross-lease session telemetry & lightweight control bar**: Queries daemon-wide active sessions via `cua-driver sessions --json`, diff-updates the window picker without clobbering active dropdowns, auto-follows virtual displays, creates/removes macOS virtual displays & moves windows, switches FPS (`1/3/6/10 fps`), downloads PNG snapshots, and provides two-step armed Emergency Stop (`cua-driver revoke --all`).

### 3. Native Left-Sidebar Full-Width Settings & Diagnostics Page (`src/cdp/` + `/settings`)
- **Powertools-Style Left-Sidebar Entry**: When Antigravity runs with `--remote-debugging-port` (reusing the same local `DevToolsActivePort` alongside `agy-powertools` with zero React/router patching and zero conflicts), a native **Computer Use** button mounts directly in Antigravity's left sidebar and opens a full-width Settings & Diagnostics view inside the main canvas.
- **Graceful Fallback**: Even without a CDP debug port, clicking the **`⚙`** icon in the right Aux Pane opens the exact same Settings page cleanly in a standalone window.
- **Shared Atomic Config (`settings.json`)**: Stored at `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json` and hot-read by **both** the Sidecar and the MCP proxy — visually switch tool profiles (`minimal` / `desktop` / `full`), toggle any of the 63 individual tools, tune FPS/JPEG quality/resolution, pick macOS virtual-display presets, toggle `cua-driver` telemetry, launch macOS permission grants, or copy full diagnostics JSON.

---

## Prerequisites

1. **Node.js 20.11+** (Node 22 recommended)
2. Open-source **[`cua-driver` (`trycua/cua`)](https://github.com/trycua/cua)** signed system runtime (MIT):
   ```bash
   /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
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
│   ├── shared/                  # Constants, cua-driver discovery, byte-exact NDJSON framer, child cleanup
│   ├── mcp/                     # Curated tool profiles & crash-recovering fail-closed MCP proxy
│   ├── cua/                     # Persistent MCP bridge, target discovery, coalesced JPEG/PNG ETag capture
│   └── sidecar/                 # Loopback auth, HTTP asset cache, popout launcher, server, modular UI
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
