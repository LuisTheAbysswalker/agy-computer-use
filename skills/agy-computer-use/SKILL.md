---
name: agy-computer-use
description: Open the AGY Computer Use live preview Sidecar panel in Antigravity's right Aux Pane so the user can watch background Computer Use / virtual-display automation in real time, zoom/pan in-pane, or pop out a standalone HD monitor. Use whenever the user asks to open the live computer-use preview, watch an agent run desktop tasks, or troubleshoot Cua Driver preview status.
---

# AGY Computer Use · 实时围观侧栏 (`agy-computer-use`)

`agy-computer-use` adds a Codex-style live desktop & virtual-display monitor Sidecar to Google Antigravity's right Auxiliary Pane, powered by `cua-driver` (`display_only: true` zero-interference frame capture).

## Opening the Live Preview Panel

Whenever the user wants to watch a background Computer Use task or inspect a virtual display (`agent_display`), surface the one-click Sidecar pill so they can open or toggle the right Aux Pane immediately:

- [AGY Computer Use](sidecar://agy-computer-use/live_pane/)

To manage or toggle the plugin on Antigravity's Customizations page, link to:

- [AGY Computer Use](customization://agy-computer-use)

## Recommended Background + Virtual Display Workflow

1. Surface `[AGY Computer Use](sidecar://agy-computer-use/live_pane/)` when running a multi-step GUI task so the user can watch live in the sidebar (click to zoom/pan in-pane, or pop out an HD window).
2. Prefer `cua-driver`'s background route (`launch_app`, `get_window_state`, `run_steps` with `delivery_mode: "background"`, `invoke_menu`) and, on macOS when zero visual disruption is desired, create a virtual display via `agent_display({action: "create"})` and place the target window inside it via `set_window_frame`.
3. The live preview panel captures frames with `display_only: true, include_accessibility_tree: false`, so it never invalidates your active `element_token` snapshots.
4. Always clean up virtual displays (`agent_display({action: "remove"})`) and call `end_session` when the task completes.
