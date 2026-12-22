---
name: agy-computer-use
description: Operate native desktop applications in the background (or inside a macOS virtual display) via AGY Computer Use's lean desktop MCP server, featuring a Codex-style 60fps native macOS floating PiP (auto-pop, zero focus hijack, Smart Rescue, ghost opacity, 1080p MP4 recording, virtual cursor), human-in-the-loop coop (`annotate_screen` overlays, `wait_for_user_step` guided coaching, lightweight background Watchdog, double-Esc pause, physical mouse yield, full Takeover drag/hotkey/hand-back, fail-closed sensitive action guardrails), right Aux Pane live preview with X-Ray AX Picker, and host-themed Settings. Use whenever the user asks to control a native GUI app, walk them step by step through clicking on screen, open the live computer-use preview, watch an agent automate desktop apps, or check Computer Use permissions.
---

# AGY Computer Use (`agy-computer-use`)

`agy-computer-use` is built on the open-source [`cua-driver` (`trycua/cua`)](https://github.com/trycua/cua) runtime and bundles two tightly integrated capabilities:

1. **Flagship Auto-Popup 60fps Floating PiP & Host-Themed Companion Pane (`v0.7.0`)**: On macOS, a native non-activating Codex-style `NSPanel` floating PiP (`src/pip/swift/*.swift`) automatically pops up when GUI tools run (`autoPip: true` by default), never steals focus, feeds `<10ms` SCStream hardware JPEG frames to `/api/frame`, and auto-hides when idle — featuring 60fps zero-copy ScreenCaptureKit streaming, 1080p H.264/HEVC MP4 recording with `.events.json` action bookmarks & built-in Recording Gallery, Smart Rescue (`#pip-focus`), native `NSMenu` window switcher, Resting Ghost Opacity, magnetic corner snap & rubber-band bounce-back, unified virtual cursor, and per-chat isolation. Users can also open the right Aux Pane (Mission Control multi-session bar, Active Sessions, SSE audit timeline with guardrail badges, one-click Replay & parameterized Desktop Macro Library, Lightbox dual-mode AX + Vision X-Ray Picker with Copy/Click/Annotate quick bar) or the left-sidebar **Computer Use** Settings canvas (pure SVG perf sparkline, `packed` 96.6% token-savings banner, customizable Guardrail keywords & per-tool switches, `390×844` mobile virtual display preset, `cua-driver 0.84+` Runtime Cockpit & Virtual Cursor Workshop).
2. **Lean Desktop MCP (`agy-computer-use_desktop`)**: Manifest-aware `cua-driver 0.77.1–0.84.0+` compatibility (auto-passing `--legacy-mcp` for classic profiles and `mcp` for packed profiles, strict `max_image_dimension` schema compliance, with seamless `<= 0.76` fallback) and 6 curated tool profiles (`AGY_CU_TOOL_PROFILE`, hot-synced via `notifications/tools/list_changed` + automatic upstream mode restart from `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json` with per-tool overrides via `AGY_CU_EXTRA_TOOLS` / `AGY_CU_DISABLE_TOOLS`, including opt-in `run_macro` for invoking saved desktop macros):
   - `packed` *(0.77.1+ ultra-lean, 4 tools, ~9 KB, -96% schema)* — `apps`, `computer`, plus local synthetic `annotate_screen` & `wait_for_user_step`, with full Floating PiP, Virtual Cursor, Pause/Resume, Watchdog & Protected-App Guardrail parity (gracefully downgrades to `desktop` on `cua-driver <= 0.76`).
   - `packed+browser` *(0.77.1+ ultra-lean + browser, 5 tools, ~10.2 KB)* — `packed` + unified `browser` dispatcher (gracefully downgrades to `desktop+browser` on `<= 0.76`).
   - `desktop` *(default, 36 tools)* — 34 core desktop tools (including `parse_visual_regions` for optional `cua-perception` extension) + local synthetic `annotate_screen` & `wait_for_user_step` (-36% schema; preserves `agent_display` virtual display across all driver versions).
   - `desktop+browser` *(48 tools)* — `desktop` core + 12 real `cua-driver` browser tools (`page`, `get_browser_state`, `browser_*`) with full `target_id` attribution.
   - `minimal` *(18 tools)* — ultra-lean classic core + `annotate_screen` & `wait_for_user_step` (-70% schema).
   - `full` *(65 tools)* — all 63 upstream legacy `cua-driver` tools + local `annotate_screen` & `wait_for_user_step`.

## Opening the Live Preview Panel

Surface the one-click Sidecar pill whenever the user wants to watch a background or virtual-display task live:

- [AGY Computer Use](sidecar://agy-computer-use/live_pane/)

To enable, disable, or inspect the plugin on Antigravity's Customizations page:

- [AGY Computer Use](customization://agy-computer-use)

## Core Background GUI Automation Discipline

1. **Bind every session to your Conversation ID (multi-chat isolation)**: Always pass `conversation_id` (your exact `Conversation ID` from `<user_information>`) together with a short unique `session` label (e.g. `calc-1`, `chrome-video`) on Computer Use calls (`launch_app`, `get_window_state`, `run_steps`, `click`, `end_session`). The bundled MCP proxy strips `conversation_id` before forwarding to `cua-driver`, guaranteeing the Floating PiP binds strictly to THIS conversation and never cross-talks if the user switches chats mid-task.
2. **Never steal focus**: Always use `launch_app` (never `open -a` or `osascript ... activate`) and keep `delivery_mode: "background"`. Escalate to `"foreground"` only with explicit user permission.
3. **Target narrowly & skip screenshots unless visually needed**: Pass `include_screenshot: false` on `get_window_state` (~60ms vs image-encoded vision roundtrips). Address controls by `<snapshot_id>:<row>` (never invented indices) or by `{ role, name }` inside `run_steps`. Use pixel coordinates only when a surface is absent from the AX tree.
4. **Batch & accelerate multi-step flows**: Combine sequential clicks/keystrokes in ONE `run_steps` call with `delay_ms: 0`, `post_action_wait: "none"` on intermediate steps (cutting per-click execution time by ~35%), and `observe: { include_screenshot: false }` to verify the result in the exact same turn. Use `invoke_menu` for native application menu paths (`["File", "Close"]` / `["文件", "关闭"]`).
5. **Virtual display isolation (macOS)**: When zero visual disruption is desired, create a virtual screen with `agent_display({action: "create", width: 1280, height: 800, session})` and move the target window into its bounds via `set_window_frame`. Always remove it and call `end_session` when done.
6. **Zero-interference live preview**: The `live_pane` Sidecar captures frames using `display_only: true, include_accessibility_tree: false`, so watching live never invalidates active `element_token` snapshots.
7. **Verify at checkpoints**: Confirm postconditions from fresh `get_window_state` / `verify_state` readback — `effect: "unverifiable"` is not proof of success. If macOS permissions are off, guide the user to run `~/.local/bin/cua-driver permissions grant`.
8. **Interactive Step-by-Step Coaching (`annotate_screen` + `wait_for_user_step`)**: Whenever the user asks "show me / guide me step by step" ("指给我看 / 一步步教我") or must complete a manual step (login, 2FA, CAPTCHA), draw the pointer with `annotate_screen` (`action: "show"`, up to 12 `box`/`arrow`/`dot`/`label` overlays in window-local screenshot-pixel space matching `click` / `get_window_state`) and immediately call `wait_for_user_step` (`instruction`, optional `pid`/`window_id`, `step`/`total_steps`, `timeout_sec`, `detect_window_change: true`). The Guided Step Capsule surfaces in PiP & Aux Pane and advances automatically when the target window's UI tree/title changes (`outcome: "window_changed"`) or manually on **Next / Skip / Cancel** (`skip`/`cancel` also clear active annotations). `wait_for_user_step` fails closed with `GUIDED_STEP_SIDECAR_UNAVAILABLE` if the Sidecar is offline.
9. **Human-in-the-Loop Coop, Takeover Hand-Back & Sensitive Guardrails**: Users can pause/resume execution (double-`Esc`, physical mouse movement on main display, or Pause button in PiP/Aux Pane) and directly take over target windows in PiP Expanded & HD Lightbox (click, double-click, right-click, drag, scroll, type, and `Cmd`/`Ctrl` hotkey chords) without stealing main-screen focus. Takeover logs are strictly privacy-safe (typed text is never recorded — only character count) and **Hand Back to Agent** resumes a paused Agent with a concise action summary + optional user note (`[User note on resume]`). High-risk calls (`kill_app`, destructive shortcuts like `Cmd+Q`/`Cmd+Backspace`/`Cmd+Shift+Backspace`/`Cmd+Option+Esc`/`Ctrl+Alt+Del`, or actions on protected apps like `1Password`, `Keychain Access`, `System Settings`, `Bitwarden`) pause for explicit user confirmation and fail closed (`GUARDRAIL_DENIED` / `GUARDRAIL_TIMEOUT` / `GUARDRAIL_SIDECAR_UNAVAILABLE`) if not approved.
10. **Lightweight Background Watchdog & Zero-API-Key Subagent Patrol**: The Sidecar runs a deterministic local Watchdog (ON by default, `watchdogEnabled` / `watchdogStallSec` `10..120s`, zero screenshots & zero external API keys) that alerts the user in PiP/Aux Pane whenever a blocking system auth/permission/login/CAPTCHA/2FA dialog appears or an active run stalls (suppressed while paused, awaiting guardrails, or in `wait_for_user_step`). For long multi-step autonomous flows where you want a lightweight semantic check without external API keys, you can also delegate a read-only Antigravity subagent on `gemini-4-helium-low` to inspect lightweight `get_window_state({ include_screenshot: false })` / `list_windows` snapshots and flag unexpected dialogs or stalls before proceeding.

## Fast Tool-Call Cheatsheet (Skip Redundant Schema Reads)

Call these directly on server `agy-computer-use_desktop` without extra schema-lookup turns:

- `launch_app`: `{ name?: "Calculator", bundle_id?: "com.apple.calculator", urls?: [...], session, conversation_id }`
- `list_windows`: `{ app?: "Calculator", pid?: 123, on_screen_only?: true, session }`
- `get_window_state`: `{ pid, window_id, query?: "...", include_screenshot: false, session, conversation_id }` (required: `pid`, `window_id`)
- `run_steps`: `{ pid?, window_id?, app?, delay_ms: 0, steps: [{ tool: "click", args: { element_token?: "s...:5", role?: "AXButton", name?: "7", nth?: 0, post_action_wait?: "none" } }], observe?: { include_screenshot: false }, session, conversation_id }` (tip: always specify `role: "AXButton"` when matching by `name` to avoid menu-item ambiguity; omit `post_action_wait: "none"` on the final step)
- `click`: `{ element_token?: "s...:5", pid?, window_id?, x?, y?, post_action_wait?: "none", session, conversation_id }`
- `type_text`: `{ text, element_token?, pid?, window_id?, post_action_wait?: "none", session, conversation_id }`
- `annotate_screen`: `{ action?: "show" | "clear", annotations?: [{ type: "box"|"arrow"|"dot"|"label", x, y, width?, height?, toX?, toY?, label?, color?, step? }], pid?, window_id?, display_id?, duration_ms?, conversation_id }`
- `wait_for_user_step`: `{ instruction, pid?, window_id?, step?, total_steps?, timeout_sec?: 45, detect_window_change?: true, conversation_id }`
- `end_session`: `{ session, conversation_id }`
- *(When `packed` / `packed+browser` profile is active on `cua-driver 0.77.1+`)*:
  - `apps`: `{}` (list visible apps), `{ select: PID, conversation_id }`, or `{ launch: "Calculator", conversation_id }`
  - `computer`: `{ conversation_id }` (observe view), `{ view, actions: [{ click: { row | name | point: [x, y] } }, { type: { row, value } }, { drag: [x1, y1, x2, y2] }, { scroll: { x, y, direction, amount } }], conversation_id }`, or `{ stop: true, conversation_id }`
  - `browser` *(`packed+browser`)*: `{ action: "get_browser_state" | "browser_navigate" | "browser_click" | ..., arguments: { ... }, conversation_id }`
