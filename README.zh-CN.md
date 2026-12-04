<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 一体化桌面操控插件 —— 基于开源 <a href="https://github.com/trycua/cua"><code>cua-driver</code>（<code>trycua/cua</code>）</a> 直接封装而成。</strong><br/>
  零第三方 npm 依赖 · 精简去冗余 MCP 代理（省 38%–71% Schema）· 仿 Codex 自动置顶悬浮 PiP（默认开启）· 极简侧栏伴随视图与全宽设置页
</p>

<p align="center">
  <a href="./README.md">English README</a>
</p>

---

> **开源基础声明（基于 [`trycua/cua`](https://github.com/trycua/cua) 直接封装）**  
> **AGY Computer Use** 是基于开源跨平台运行时 **[`cua-driver`（`trycua/cua`）](https://github.com/trycua/cua)**（MIT 协议）直接封装而成的独立 Google Antigravity 插件，内置零依赖精简桌面 MCP 过滤代理、Codex 风格右侧栏实时围观 Sidecar 与声明式桌面操控 Skill，开箱即用。

---

## 效果预览

### 仿 Codex 置顶悬浮 PiP 小窗（macOS 原生 `NSPanel`，多会话独立隔离）

<p align="center">
  <img src="assets/screenshots/pip-zh.png" alt="AGY Computer Use 悬浮 PiP 效果（简体中文）" width="100%" />
</p>

### 全宽设置与诊断页 + 原生右侧分屏控制台

<table>
  <tr>
    <td width="68%" align="center" valign="top">
      <img src="assets/screenshots/settings-zh.png" alt="AGY Computer Use 全宽设置与诊断页（简体中文）" width="100%" />
      <br /><sub><b>全宽设置与诊断页</b> — 驱动状态 KPI、PiP 配置、一键检查更新并自动刷新 Antigravity、macOS 权限引导</sub>
    </td>
    <td width="32%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-zh.png" alt="AGY Computer Use 右侧分屏控制台（简体中文）" width="100%" />
      <br /><sub><b>右侧分屏控制台</b> — 实时低延迟画面流、虚拟屏开关与可监控窗口列表</sub>
    </td>
  </tr>
</table>

### 可视化 MCP 工具档位精简（省 38%–71% Schema）

<p align="center">
  <img src="assets/screenshots/mcp-tools-zh.png" alt="AGY Computer Use MCP 工具精简页（简体中文）" width="92%" />
</p>

<details>
<summary><b>查看英文界面预览（English UI Screenshots）</b></summary>
<br />
<p align="center">
  <img src="assets/screenshots/pip-en.png" alt="AGY Computer Use Floating PiP (English)" width="100%" />
</p>
<table>
  <tr>
    <td width="68%" align="center" valign="top">
      <img src="assets/screenshots/settings-en.png" alt="AGY Computer Use Settings (English)" width="100%" />
    </td>
    <td width="32%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-en.png" alt="AGY Computer Use Right Split Console (English)" width="100%" />
    </td>
  </tr>
</table>
<p align="center">
  <img src="assets/screenshots/mcp-tools-en.png" alt="AGY Computer Use MCP Tool Profiles (English)" width="92%" />
</p>
</details>

---

## 为什么做 AGY Computer Use？

直接挂载原版 `cua-driver` 会一次性暴露 **63 个工具（约 212 KB JSON Schema）**——包含 12 个与 Antigravity 内置 `/browser` 及 Chrome DevTools 重叠的浏览器工具、已废弃接口和光标动效调参工具；同时在后台或 macOS 虚拟屏（`agent_display`）执行任务时缺少 Antigravity 原生实时围观视图。

**AGY Computer Use** 在开源 `trycua/cua` 基础上将两者完整封装为一个 Antigravity 插件：

### 1. 精简桌面 MCP 代理（`mcp_config.json` + `src/mcp/`）
- **跨平台自动寻址**：自动定位本机 `cua-driver`（支持 macOS / Windows / Linux），无需写死个人路径；若启动时未安装，后续装好会自动热发现。
- **工具分档瘦身**（通过 `AGY_CU_TOOL_PROFILE` 切换）：
  - `desktop` *（默认）*：**33 个核心桌面工具（约 132 KB，裁剪 37.8% Schema）**——裁掉浏览器冲突工具、已废弃接口与光效调参工具，完整保留后台窗口操控、无障碍树、批量执行（`run_steps` / `run_script`）、原生菜单（`invoke_menu`）与 macOS 虚拟屏（`agent_display`）。
  - `desktop+browser`：**45 个工具**——在 `desktop` 核心之上额外开放 **12 个真实 `cua-driver` 浏览器自动化工具**（`page`、`get_browser_state`、`browser_prepare`、`browser_navigate`、`browser_motion_policy`、`browser_click`、`browser_type`、`browser_select`、`browser_dialog`、`browser_set_input_files`、`browser_download`、`browser_pointer`），适合需要直接经由 `cua-driver` 操控浏览器窗口的场景。
  - `minimal`：**16 个极简核心工具（约 62 KB，裁剪 70.6% Schema）**，极致省 Token。
  - `full`：**透传全部 63 个上游 `cua-driver` 工具**。
  - 支持 `AGY_CU_EXTRA_TOOLS` / `AGY_CU_DISABLE_TOOLS`（逗号分隔）按需增删单个工具。
- **高可靠与 Fail-Closed 安全过滤**：
  - 字节级 NDJSON 帧解析（`src/shared/ndjson.mjs`），杜绝大帧字符串反复拷贝。
  - 档位外或非法工具调用直接在本地拦截；上游进程意外退出时自动拉起并透明重做 MCP `initialize` 握手；未安装驱动时优雅返回安装指引，不导致宿主崩溃循环。

### 2. 仿 Codex 自动弹出置顶悬浮 PiP 小窗（macOS 原生，默认开启）（`src/pip/`）
- **原生非激活 `NSPanel`、60 fps GPU 硬件流与隐私隔离单窗口 MP4 录屏**：使用 Swift + Cocoa + `ScreenCaptureKit` + `WKWebView` 原生构建（后台异步预编译并按哈希缓存）——无 Dock 图标（`.accessory`）、跨全屏/多桌面空间置顶（`.canJoinAllSpaces`），零拷贝 `IOSurface` GPU 直出最高 **60 fps**，放大/拖拽缩放时原地热更新配置零黑屏闪烁，**绝不抢占当前键鼠焦点**。内置 **60 fps 隐私隔离单窗口 MP4 录制**，直接输出至 `~/Movies/AGY Computer Use/`（焦点切换期间不断流，切换窗口或退出前自动安全封装收尾）。
- **原生菜单、智能捞回、静息半透明与弹性交互**：内置原生 `NSMenu` 窗口切换器与右键菜单、**智能捞回（Smart Rescue）**（点击 `#pip-focus` 自动把虚拟屏里的窗口拉回主屏并前置聚焦）、空闲态**静息半透明（Resting Ghost Opacity，`0.55`）**、**四角磁吸贴靠**与仿 Codex **内容橡皮筋弹性回弹**，同时支持一键跨应用置顶、无损 PNG 截图复制与光标中心滚轮缩放。
- **默认 `Auto` 自适应帧率调控**：默认按当前引擎最高流畅度运行（macOS 原生 GPU 流起跑 60 fps，通用回退流满速追帧），在温控升温、低电量模式、采集延迟升高或静止画面（连续 `304`）时平滑自动降档省电，画面一动立即回弹满速（也可手动锁定 `60 / 30 / 15 / 10 / 6 / 3 fps`）。
- **锚定在 Antigravity 主内容区**：默认停靠主对话区域左上角（不遮挡左侧栏与顶栏），随窗口移动、缩放与多屏自动适配，手动拖拽后记住位置，切换角落立即平滑归位。
- **精准目标追踪、多会话隔离与最近操作时间线**：内置 MCP 代理成对上报 `start`/`finish` 在途状态，解析 `pid`、`window_id`、`element_token` 快照句柄、`run_steps` 嵌套步骤以及中英文应用别名（如 `Calculator` ↔ `计算器`），并结合显式 `conversation_id` 与带缓存的本地会话日志精确归因，同时记录不含文本与画面的隐私安全最近操作时间线。
- **跨平台自动兜底**：在 Windows / Linux（或 macOS 缺少 Swift 编译环境）下，自动兜底展开 Antigravity 右侧分屏控制台（同一任务最多兜底拉起一次，无 CDP 时手动点击退回独立大窗）。

### 3. 原生风格右侧分屏控制台与双层高清视图（`sidecars/live_pane` + `src/sidecar/`）
- **贴合原生质感、活跃会话管理与 SSE 审计时间线**：空闲时展示清爽的待命卡片（一键弹 PiP / 独立大窗、macOS 虚拟屏开关、两段式急停）、**活跃会话管理**（仅管理员可见，支持按会话两段式精准撤销）、基于 **SSE 实时事件流** 的可折叠**最近操作记录**审计胶片时间线与隐私脱敏 **`run_steps` / `run_script` 一键导出**，以及支持快速筛选的窗口列表（悬停提供**前置激活**、**移入虚拟屏 / 移回主屏**与**一键弹 PiP**），折叠态零后台截帧定时器。
- **跨端统一虚拟光标与灯箱 X-Ray 控件拾取（"Point & Prompt"）**：**统一虚拟光标叠加层**在 PiP、右侧分屏、高清灯箱与独立高清 `/viewer` 四端同步呈现 Agent 光标轨迹与点击反馈；点击画面展开高清灯箱（`1600px`，支持 `Space` / `+`/`-`/`0` / `C` / `S` 快捷键、无损 PNG 下载与剪贴板一键复制）后，可开启 **X-Ray 无障碍控件透视（Point & Prompt）**，悬停预览实时控件框、点击一键复制结构化定位提示词。
- **零干扰极速实时流**：复用单条常驻 `cua-driver mcp` 管道，全程 `display_only: true` + `include_accessibility_tree: false`，默认 JPEG 流（`q=82`，单帧体积比 PNG **缩小 3.5×–4.3×**），配合单飞 + 微缓存合并、SHA-1 ETag `304` 去重、点击灯箱 `1600px` 真高清放大与按需无损 **PNG** 抓拍。
- **只读独立高清大窗（`⤢`，`/viewer`）**：使用最小权限隔离的只读 `viewerToken`（地址栏自动清除 + `HttpOnly; SameSite=Strict` 刷新 Cookie 维持重载可用，API 严格要求 Header Token 并对诊断、会话与时间线接口强制 Admin 权限隔离）。

### 4. 原生左侧栏单栏设置、诊断与一键更新（`src/cdp/` + `/settings`）
- **原生单栏大屏设置**：当 Antigravity 开启本地调试端口时，以零宿主重排开销与轻量心跳同步零冲突挂载单色 **Computer Use** 入口，点击展开单栏吸顶设置大屏，支持可点击快捷跳转 KPI 卡片与 **中英双语自动实时同步**。
- **`cua-driver` 运行时驾驶舱**：实时查看本地驱动版本、切换 `stable` / `nightly` 发布通道、在线应用驱动升级、按需触发**四项端到端自检**（权限 / 读屏 / 指针 / 后台打字），并一键采集含 TCC 权限归属的**深度排错报告**（`cua-driver diagnose`）。
- **虚拟鼠标外观工坊**：直接在设置页定制 `cua-driver` 原生虚拟光标的**运动风格（Style）**、**节奏模型（Timing）**、**粒子与光晕特效（Effects）**、**动作徽章（Badges）**，并只读查看本地已安装的**光标主题（Themes）**。
- **内置插件非阻塞自动更新与一键重载**：支持异步检查更新与原地热更新（兼容 `git clone` 脏工作区保护及限流校验的 AGY Market 压缩包安装）、配置 JSON 导出/导入、恢复默认两段式防误触确认，以及一键**重载插件**热重启 Sidecar 并通过 CDP 自动刷新 Antigravity。
- **无调试端口无缝回退**：即使未开启 CDP 调试端口，点击右侧控制台顶栏的 **`⚙`** 图标也能直接打开完全一致的设置页。
- **共享原子配置（`settings.json`）与交互式 MCP 工具明细卡片**：配置保存在 `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json`，**Sidecar 与 MCP 代理实时共享热读取**——可视化切换全部 4 个工具档位（`minimal` 16 / `desktop` 33 / `desktop+browser` 45 / `full` 63），支持搜索与状态筛选标签（`全部 / 已启用 / 已关闭 / 自定义`）浏览全部 63 个工具卡片与独立开关，点击卡片弹窗查看完整中文文档与结构化参数表；支持配置 `Auto` 帧率、PiP、虚拟屏、遥测、权限引导与诊断导出。

---

## 快速安装与上手指南

### 前置准备
1. **Node.js 20.11+**（推荐 Node 22）
2. 安装开源运行时 **[`cua-driver`（`trycua/cua`）](https://github.com/trycua/cua)**（MIT）：
   - **macOS / Linux**：
     ```bash
     /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
     ```
   - **Windows（PowerShell）**：
     ```powershell
     irm https://cua.ai/driver/install.ps1 | iex
     ```
3. **仅 macOS** —— 授予 `CuaDriver.app` **辅助功能**与**屏幕录制**权限：
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```

> 无需手动编辑全局 `mcp_config.json` —— 启用 **AGY Computer Use** 插件后，精简桌面 MCP 与实时预览侧栏会作为一个整体自动生效。

### 方式一：直接在 Antigravity 里一句话自动安装（最省事）
把下面这段话直接发给 Antigravity，让它全自动帮你装好：
> 帮我安装这个 Antigravity 插件：`https://github.com/LuisTheAbysswalker/agy-computer-use`。请先检查并安装 `cua-driver` 运行时，把仓库克隆到 `~/.gemini/config/plugins/agy-computer-use`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\agy-computer-use`），跑一遍 `npm test` 确认通过，然后引导我在扩展页启用它（macOS 如缺权限顺便帮我拉起权限授权引导）。

### 方式二：通过 AGY Market 链接添加
打开 Antigravity 右侧栏的 **AGY Market** → 点击顶栏 **「链接添加」** → 粘贴仓库地址一键安装：
```text
https://github.com/LuisTheAbysswalker/agy-computer-use
```

### 方式三：终端手动克隆安装
- **macOS / Linux**：
  ```bash
  mkdir -p ~/.gemini/config/plugins
  git clone https://github.com/LuisTheAbysswalker/agy-computer-use.git ~/.gemini/config/plugins/agy-computer-use
  ```
- **Windows（PowerShell）**：
  ```powershell
  New-Item -ItemType Directory -Force "$env:USERPROFILE\.gemini\config\plugins" | Out-Null
  git clone https://github.com/LuisTheAbysswalker/agy-computer-use.git "$env:USERPROFILE\.gemini\config\plugins\agy-computer-use"
  ```

### 启用与验收
1. 打开 Antigravity **自定义 → 插件**（`customization://agy-computer-use`）启用 **AGY Computer Use**（如果 Antigravity 已经打开，刷新一次 MCP 或重启一次 Antigravity 即可生效）。
2. 在对话里直接试一句：
   > `用 Computer Use 在后台打开计算器，帮我算一下 17 × 23`
   - **macOS**：对话区左上角会自动弹出置顶竖屏悬浮 PiP，实时展示后台计算过程，不抢占键鼠焦点。
   - **Windows / Linux**：自动展开右侧分屏控制台实时围观目标窗口。

---

## 本地调试与测试

```bash
# 运行全部单元与集成测试（零依赖 Node 内置测试框架）
npm test

# 独立启动浏览器调试侧栏 UI
npm run dev
# 访问 http://127.0.0.1:47321/?token=dev-token
```

## 开源致谢

- 底层驱动运行时：**[`trycua/cua`](https://github.com/trycua/cua)**（`cua-driver`，MIT 协议）—— 本项目基于开源 `cua-driver` 直接封装为 Google Antigravity 插件。

## 开源协议

MIT
