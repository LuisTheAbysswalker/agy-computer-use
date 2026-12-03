<p align="center">
  <img src="assets/logo.png" width="96" height="96" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Codex-style live desktop & virtual-display preview Sidecar plugin for Google Antigravity, powered by <code>cua-driver</code>.</strong><br/>
  Zero npm dependencies · ~50 ms persistent MCP frame capture · Dual-layer zoom & HD pop-out · Safe read-only monitoring
</p>

<p align="center">
  <a href="./README.zh-CN.md">简体中文文档</a>
</p>

---

## Why AGY Computer Use?

When an AI agent drives native apps in the background (or inside a macOS `agent_display` virtual screen) via `cua-driver`, you usually can't see what it's doing without bringing the window forward.

**AGY Computer Use** embeds a sleek, Codex-inspired live monitor directly into Antigravity's right Auxiliary Pane:

- **Zero-Interference Live Preview**: Captures frames over a single persistent `cua-driver mcp` stdio bridge using `display_only: true` and `include_accessibility_tree: false` (~50 ms/frame) — never steals focus and never invalidates active agent `element_token` snapshots.
- **Dual-Layer Expand**:
  1. **In-Pane Zoom & Pan Lightbox**: Click the preview card to fill the sidebar at crisp HD (`1600px`), zoom with the mouse wheel, drag to pan, double-click to reset, `Esc` to exit.
  2. **Standalone HD Pop-out Window**: Click `⤢` to launch a dedicated chromeless monitor window scoped with a **read-only viewer token**.
- **Performance Optimizations Built-In**:
  - **Single-flight frame coalescing**: Concurrent Aux Pane + Pop-out requests for the same window share one capture call.
  - **SHA-1 ETag / `304 Not Modified` deduplication**: Unchanged frames skip HTTP image transfer, decoding, and canvas repainting.
  - **Adaptive resolution & visibility throttling**: `680px` in compact mode → `1600px` when expanded; automatically pauses when hidden (`document.hidden`).
- **Lightweight Control Bar**:
  - Auto-follow virtual display / active background window, or lock onto any window manually;
  - One-click **Create / Remove Virtual Display** (`agent_display`, macOS) and **Move Window to Virtual Display**;
  - Adjustable frame rate (`1 / 3 / 6 / 10 fps`), Pause/Resume, PNG Snapshot download;
  - Two-step armed **Emergency Stop (`cua-driver revoke --all`)**.
- **Zero Context Bloat**: Ships only a Sidecar UI + declarative Skill (`0` always-on rule tokens, no duplicate MCP server definitions).

---

## Prerequisites

1. **Node.js 20.11+** (Node 22 recommended)
2. **[cua-driver](https://github.com/trycua/cua)** installed locally:
   ```bash
   /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
   ```
3. On macOS, grant **Accessibility** and **Screen Recording** permissions to `CuaDriver.app`:
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```
4. Add `cua-driver` to Antigravity's global `~/.gemini/config/mcp_config.json` (if you want the Agent itself to drive desktop apps):
   ```json
   {
     "mcpServers": {
       "cua-driver": {
         "command": "/Users/<you>/.local/bin/cua-driver",
         "args": ["mcp"]
       }
     }
   }
   ```

---

## Installation

### Option 1: Install via AGY Market (GitHub URL)
Open **AGY Market** in Antigravity → click **Add URL (`链接添加`)** → paste this repository URL.

### Option 2: Manual / Local Development Symlink
```bash
git clone https://github.com/<your-username>/agy-computer-use.git
ln -s "$(pwd)/agy-computer-use" ~/.gemini/config/plugins/agy-computer-use
```
Then open Customizations in Antigravity, enable **AGY Computer Use**, and open the live panel via `sidecar://agy-computer-use/live_pane/`.

---

## Architecture

```text
agy-computer-use/
├── plugin.json                  # Antigravity plugin manifest
├── agy-market.json              # AGY Market metadata
├── sidecars/live_pane/
│   ├── sidecar.json             # AUX_PANE Sidecar registration
│   └── main.mjs                 # Sidecar process lifecycle & graceful cleanup
├── skills/agy-computer-use/
│   └── SKILL.md                 # Declarative skill surfacing sidecar:// pill
├── src/
│   ├── shared/                  # Constants & cross-platform cua-driver discovery
│   ├── cua/
│   │   ├── bridge.mjs           # Persistent JSON-RPC 2.0 MCP bridge + backoff
│   │   ├── discovery.mjs        # Window/virtual-display/session discovery & ranking
│   │   └── capture.mjs          # Single-flight coalesced capture + SHA-1 ETag 304
│   └── sidecar/
│       ├── auth.mjs             # Loopback guard + two-tier admin/viewer tokens
│       ├── popout.mjs           # Chromeless standalone HD viewer launcher
│       ├── server.mjs           # Pure Node HTTP router (zero runtime deps)
│       └── ui/                  # Codex-inspired glass UI + zoom/pan + HD viewer
└── tests/                       # Built-in `node --test` unit & integration suite
```

## Development & Testing

```bash
# Run unit & integration tests
npm test

# Run the Sidecar UI standalone in your browser for local UI iteration
npm run dev
# Open http://127.0.0.1:47321/?token=dev-token
```

## License

MIT
