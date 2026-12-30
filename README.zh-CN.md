<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 桌面操控与仿 Codex 60fps 悬浮 PiP 旗舰插件 —— 基于开源 <a href="https://github.com/trycua/cua"><code>cua-driver</code></a> 构建。</strong><br/>
  零第三方 npm 依赖 · 最低要求 <code>cua-driver &gt;= 0.88.0</code>（已于 <code>0.88.2</code> 验证）· 60fps 原生悬浮 PiP（SCStream 硬件抓帧桥接 / HEVC&amp;H.264 录屏画廊与动作书签 / 智能捞回 / 虚拟光标）· 灯箱原生高清局部裁切与多点接管拖拽 · 驱动运行调优、Browser 限时授权与抓帧阶段瀑布图 · 原生 <code>0.88+</code> 3 工具极速聚合与 38 工具经典 MCP（较 228 KB 基线省 34.4%–95.8% Schema）
</p>

<p align="center">
  <a href="./README.md">English README</a>
</p>

---

> **最低运行要求（`v0.8.0`）：[`cua-driver >= 0.88.0`](https://github.com/trycua/cua)（已于 `0.88.2` 全链路验证）**
>
> **AGY Computer Use `v0.8.0`** 全面面向 **`cua-driver >= 0.88.0`** 现代协议构建（已于 **`0.88.2`** 完整实测），不再兼容 `<= 0.87` 旧版驱动；若检测到旧版驱动，设置页将自动提示并支持一键在线升级。
>
> **AGY Computer Use** 是基于开源跨平台运行时 **[`cua-driver`（`trycua/cua`）](https://github.com/trycua/cua)**（MIT 协议）直接封装而成的独立 Google Antigravity 插件，内置零依赖精简桌面 MCP 过滤代理、Codex 风格右侧栏实时围观 Sidecar 与声明式桌面操控 Skill，开箱即用。

---

## 效果预览

### 仿 Codex 置顶悬浮 PiP 小窗（macOS 原生 `NSPanel`，多会话独立隔离）

<p align="center">
  <img src="assets/screenshots/pip-zh.png" alt="AGY Computer Use 悬浮 PiP 效果（简体中文）" width="100%" />
</p>

### 高清灯箱 X-Ray 控件透视 + 跟随宿主主题的设置与诊断大屏

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-zh.png" alt="AGY Computer Use 高清灯箱 X-Ray 控件透视与右侧分屏控制台（简体中文）" width="100%" />
      <br /><sub><b>X-Ray 控件透视与右侧分屏控制台</b> — 1600px 高清灯箱 + 原生高清局部裁切、SSE 审计时间线、<code>run_steps</code> 导出与活跃会话管理</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-zh.png" alt="AGY Computer Use 全宽设置与诊断页（简体中文）" width="100%" />
      <br /><sub><b>宿主主题设置与诊断大屏</b> — 实时 KPI、悬浮 PiP 控制、<code>cua-driver 0.88+</code> 驾驶舱、Browser 限时授权、运行调优与抓帧瀑布图</sub>
    </td>
  </tr>
</table>

### 可视化 MCP 工具档位精简（较 `228 KB` 基线省 `34.4%`–`95.8%` Schema）

<p align="center">
  <img src="assets/screenshots/mcp-tools-zh.png" alt="AGY Computer Use MCP 工具精简页（简体中文）" width="100%" />
</p>

<details>
<summary><b>查看英文界面预览（English UI Screenshots）</b></summary>
<br />
<p align="center">
  <img src="assets/screenshots/pip-en.png" alt="AGY Computer Use Floating PiP (English)" width="100%" />
</p>
<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-en.png" alt="AGY Computer Use HD Lightbox X-Ray AX Picker and Right Split Console (English)" width="100%" />
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-en.png" alt="AGY Computer Use Settings (English)" width="100%" />
    </td>
  </tr>
</table>
<p align="center">
  <img src="assets/screenshots/mcp-tools-en.png" alt="AGY Computer Use MCP Tool Profiles (English)" width="100%" />
</p>
</details>

---

## `v0.8.0` 核心升级亮点（面向 `cua-driver >= 0.88.0` / `0.88.2` 实测）

- **原生 `cua-driver 0.88+` 3 工具极速聚合与 38 工具经典 MCP**：完整对齐 `cua-driver 0.88.2` 工具面 —— Packed 模式提供 `apps`、`computer` 与声明式 `browser`（支持 `profile: "isolated"` / `"isolated:<name>"` 隔离沙箱浏览器与 1–20 步有序 `steps`）；经典模式提供精简后的 38 工具（`click` 统一 `button`/`count`/`hold`、`press_key` 统一 `modifiers` / `"cmd+c"`、`drag` 支持连续多点折线 `path`、独立 `hover`、`get_desktop_state` 新增 `metadata_only` 与 `region`、`get_window_state` 新增 `capture_timeout_ms` 与 `region`、统一 `set_agent_cursor`，以及 3 工具 `browser_prepare`/`get_browser_state`/`browser_cdp`）。
- **驱动运行调优、光标徽章与 MCP 权限策略**：设置页新增持久化 `cua-driver config` 调优面板（`image.format`、`image.quality`、`max_image_dimension`、`cursor.badges`、`get_window_state.max_elements` / `max_depth` / `timeout_ms` 与一键重置），并支持可视化配置上游 MCP 运行参数（`--allow-foreground`、`--foreground`、`--text-only` 与 `capture_timeout_ms`），切换即自动热重启上游。
- **Browser 限时登录态授权（`existing-profile`）**：支持一键复制本机终端 Touch ID 授权命令（`cua-driver grant existing-profile`）、实时展示当前激活授权数量，并在设置页提供**一键秒断吊销授权**（隔离沙箱浏览器默认免授权直接可用）。
- **抓帧阶段瀑布图、结构化 `doctor --json` 与 macOS 27.3+ `per_app` 引导**：性能卡片新增每帧各阶段耗时瀑布图（`timings_ms`：AX / 抓帧 / 编码）、活跃抓帧后端（`capture_backend`）、`capture_timeout_ms` 超时提示与 `capture_ready` SCK 预热状态；驾驶舱新增 `cua-driver doctor --json` 探针汇总与 **`doctor --fix`** 一键清理 macOS LaunchServices 重复注册，并自动识别 macOS 27.3+ 辅助功能 `accessibility_scope: "per_app"`（仅限指定应用）给出修复指引。
- **灯箱原生高清局部裁切与多点接管拖拽路径**：在高清灯箱放大状态下点击**「高清局部」**，直接按当前缩放视口拉取 `cua-driver region` 无缩略原生像素裁切图；接管操控拖拽支持自由曲线采样并映射为 `drag.path` 连续多点路径。

---

## 为什么做 AGY Computer Use？

相较早期 **65 工具 / 228 KB** 上游基线，`cua-driver 0.88.2` 已大幅精简协议面，但在后台或 macOS 虚拟屏（`agent_display`）自动化期间仍缺少 Antigravity 原生实时围观视图、人机协同安全守卫与可视化运行调优面板。

**AGY Computer Use** 在开源 `trycua/cua` 基础上将全链路体验封装为一个开箱即用的 Antigravity 插件：

### 1. 旗舰亮点：仿 Codex 60 fps 原生悬浮 PiP 小窗（macOS 原生，默认开启）（`src/pip/`）
- **原生非激活 `NSPanel`、60 fps GPU 硬件流、Tier-0 硬件抓帧桥接与 HEVC/H.264 录屏画廊**：模块化 Swift（`src/pip/swift/*.swift`）+ `ScreenCaptureKit` + `WKWebView` 原生构建（异步预编译与 SHA-256 哈希缓存）——无 Dock 图标、跨全屏/多桌面空间置顶、零拷贝 `IOSurface` 最高 **60 fps** 与单槽背压合帧，并把 `<10ms` 硬件 JPEG 帧直供 `/api/frame`（`X-Frame-Source: scstream`），**绝不抢占键鼠焦点**。内置 **60 fps 隐私隔离 1080p H.264 / HEVC (H.265，省 ~42% 体积) 单窗口录屏**与 `.events.json` 动作书签，侧栏内置**录屏画廊**（`HTTP Range 206` 播放 + 点击书签秒跳），Windows/Linux 自动回退 `cua-driver` 跨平台录制。
- **时间线一键回放、参数化桌面宏库、双模 X-Ray 与多会话总览**：时间线一键回放（全程 fail-closed 安全守卫校验）、参数化桌面宏库（`<INPUT_TEXT>` / `{{param}}`，可选 opt-in `run_macro` MCP 工具）、灯箱 X-Ray 支持 **AX 树 / `cua-perception` 视觉**双模切换与三连浮条（**复制定位 | 直接点击 | 屏幕标注**）、顶栏 **Mission Control 多会话总览**、设置页可定制**敏感窗口标题/URL 关键词与按工具强制确认开关**（时间线附 `🛡️ 已放行 / 🛡️ 已拦截` 审计徽章）、支持 **`390×844` 移动端竖屏虚拟屏预设**，以及**零依赖纯 SVG 帧延迟波形图 + 抓帧阶段瀑布图（`timings_ms` / `capture_ready`）**。
- **跨平台宿主双击 Esc**：常驻 CDP WebSocket 连接池 + `Runtime.addBinding` 毫秒推送会话上下文与跨平台宿主双击 Esc 急停。
- **智能捞回、原生 `NSMenu`、静息半透明与弹性交互**：内置**智能捞回（Smart Rescue）**（点击 `#pip-focus` 自动把虚拟屏窗口拉回主屏并聚焦）、原生 `NSMenu` 窗口切换与右键菜单、空闲态**静息半透明（`0.55`）**、**四角磁吸贴靠**与仿 Codex **内容橡皮筋弹性回弹**，同时支持一键跨应用置顶、无损 PNG 截图复制与光标中心滚轮缩放。
- **默认 `Auto` 自适应帧率与主内容区动态锚定**：默认按引擎最高流畅度起跑（macOS GPU 60 fps），温控升温、低电量或静止画面自动平滑降档省电，画面一动立即满速回弹；默认锚定在 Antigravity 主对话区左上角（不遮挡侧栏与顶栏），随主窗移动缩放实时重新锚定并记住手动拖拽位置。
- **多会话隔离、浏览器工具归因与跨平台兜底**：MCP 代理按保序队列成对上报 `start`/`finish` 活动，精准解析 `pid`、`window_id`、`element_token`、`browser` 隔离/步数摘要与 `target_id`、中英文应用别名；Windows/Linux 或无 Swift 环境自动兜底展开右侧分屏控制台。

### 2. 原生 `cua-driver 0.88+` 精简桌面 MCP 代理与实时热同步（`mcp_config.json` + `src/mcp/`）
- **原生 `0.88+` 启动参数、前台策略与无感热重启**：自动定位本机 `cua-driver`（macOS / Windows / Linux），打包档位直启 `['mcp']`、经典档位启动 `['mcp', '--legacy-mcp']`，按设置自动透传 **`--allow-foreground`**、**`--foreground`** 与 **`--text-only`**；切换档位模式、前台权限策略、纯文本模式或自定义驱动路径时自动无感热重启上游进程。
- **6 档工具瘦身（支持 `notifications/tools/list_changed` 热同步；Schema 节省比例以早期 `228 KB` 全量基线计）**：
  - `packed` *（0.88+ 极致瘦身）*：**4 个工具（9.6 KB，较 228 KB 基线裁剪 95.8% Schema）**——`apps`、`computer` + 本地合成 `annotate_screen` 与 `wait_for_user_step`，完整支持悬浮 PiP 自动弹出、虚拟光标（`point`/`hover`/`drag`/`scroll`）、暂停恢复、看门狗与受保护应用高危守卫。
  - `packed+browser` *（0.88+ 极致瘦身 + 声明式浏览器）*：**5 个工具（11.1 KB，较 228 KB 基线裁剪 95.1% Schema）**——在 `packed` 基础上加入声明式 `browser`（支持 `profile: "isolated"` / `"isolated:<name>"` 与 1–20 步 `steps`：`navigate`/`click`/`type`/`scroll`/`eval`/`cdp`/`tab`）。
  - `desktop` *（默认）*：**37 个核心桌面工具（较 228 KB 基线裁剪 34.4% 经典桌面 Schema）**——全部 35 个非浏览器 `cua-driver 0.88.2` 桌面工具（含 `click` `button`/`count`/`hold`、`hover`、`drag` 多点 `path`、`press_key` `modifiers`、`get_desktop_state` `metadata_only`/`region`、`get_window_state` `capture_timeout_ms`/`region`、`set_agent_cursor`、`parse_visual_regions` 与 `agent_display`）+ 本地合成 `annotate_screen` 与 `wait_for_user_step`。
  - `desktop+browser`：**40 个工具（较 228 KB 基线裁剪 18.0% Schema）**——在 `desktop` 核心基础上开放 `cua-driver 0.88.2` 的 **3 个浏览器工具**（`browser_prepare`、`get_browser_state`、`browser_cdp`），完整支持窗口与会话归因。
  - `minimal`：**18 个极简核心工具（较 228 KB 基线裁剪 69.5% Schema）**——16 个极简经典核心工具（含 `hover`、`click`、`drag`、`press_key`、`run_steps` 等）+ `annotate_screen` 与 `wait_for_user_step`，极致省 Token。
  - `full`：**透传全部 38 个上游 `cua-driver 0.88.2` 经典工具 + `annotate_screen` + `wait_for_user_step`（共 40 个）**，并支持按工具粒度覆写与按需启用 `run_macro`。
- **高可靠与 Fail-Closed 安全过滤**：字节级 NDJSON 帧解析、转发上游前严格剥离 `conversation_id`（全面兼容 `apps`/`computer`/`browser`/`parse_visual_regions` 的 `additionalProperties: false`）、档位外调用本地拦截、上游异常退出自动拉起并透明重做 MCP 握手。

### 3. 跟随宿主主题的右侧分屏控制台、X-Ray 控件拾取与独立高清大窗（`sidecars/live_pane` + `src/sidecar/`）
- **实时继承 Antigravity 主题、活跃会话管理与 SSE 审计时间线**：动态继承宿主 `--background` / `--primary` / `--card-border` / `--success` / `--warning` / `--error` 配色——提供待命卡片（一键弹 PiP / 独立大窗、虚拟屏开关、两段式急停）、Admin 专属**活跃会话管理**与两段式单会话撤销、**SSE 实时推送**与 `autoFollow` 秒切目标、16 帧**胶片带** + 按需 40 条时间线（展示隔离浏览器与步数徽章），并支持隐私脱敏导出 **`run_steps` 脚本**。
- **四端统一虚拟光标、灯箱原生高清局部裁切与 X-Ray 控件透视（"Point & Prompt"）**：PiP、右侧分屏、高清灯箱与独立 `/viewer` 四端同步呈现 Agent 虚拟光标与点击反馈；展开 `1600px` 高清灯箱后，既可点**「高清局部」**按当前放大视口拉取无缩略原生局部像素裁切（`cua-driver region`），又可开启 **X-Ray AX / 视觉控件拾取**一键复制结构化定位提示词。
- **零干扰极速实时流与只读独立大窗（`⤢`，`/viewer`）**：复用单条 `cua-driver mcp` 管道，默认 JPEG（`q=82`，比 PNG **小 3.5×–4.3×**）、硬截止 `capture_timeout_ms` 防卡死、单飞微缓存、SHA-1 ETag `304` 去重、空闲轮询指数退避，以及最小权限 `viewerToken` 只读隔离。

### 4. 人机协同：穿透标注分步带教、后台看门狗、完整接管闭环与高危安全守卫（零外部 Key）
- **桌面穿透标注与分步带教（`annotate_screen` + `wait_for_user_step`）**：macOS 原生透明穿透 `NSPanel`（非 macOS 自动降级至右侧分屏/高清灯箱叠层）绘制高亮框、箭头、脉冲圆点与步骤气泡（`Esc` 一键清场），并可选开启 `annotateOnAction` 执行气泡；搭配 `wait_for_user_step` 弹出 1 行紧凑**分步引导胶囊**，自动监测目标窗口 UI/标题变化推进或手动点**下一步 / 跳过 / 取消**。
- **轻量后台看门狗（默认开启，零截屏零外部 API Key）**：内置确定性本地巡检器（`src/sidecar/watchdog.mjs`），在 Agent 运行期自动识别新弹出的系统授权/权限窗（`SecurityAgent`、`CoreServicesUIAgent`、`UserNotificationCenter`、`universalAccessAuthWarn`）、登录/验证码/2FA 阻塞窗以及动作停滞（`10..120s`，默认 `25s`），弹出 1 行告警胶囊支持**一键接管 / 暂停 / 本轮忽略**。
- **独立 Agent 暂停、活跃态双击 `Esc` 秒停、可选鼠标让权与多点接管交还闭环**：独立于预览暂停的 Agent 暂停门禁（最长挂起 120s）、仅在 Agent 活跃任务期生效的全局双击 `Esc` 急停、默认关闭且仅在前台主屏写操作生效的物理鼠标让权（300ms 窗口内相对物理 HID 位移 `>=80pt`），以及 Admin 独占的 PiP 放大态 & 高清灯箱**完整接管**（点击、多点 `drag.path` 拖拽、滚轮、键入与 `Cmd`/`Ctrl` 组合快捷键）；内置隐私脱敏接管日志（绝不记录键入正文）与 1 行**交还 Agent**平滑恢复执行。
- **Fail-Closed 高危动作实时确认胶囊**：统一拦截 `kill_app`、破坏性快捷键（`Cmd+Backspace` / `Cmd+Shift+Backspace` / `Cmd+Q` / `Cmd+Option+Esc` / `Ctrl+Alt+Del`，含 `press_key` `modifiers` 与嵌套 `run_steps`）及受保护敏感应用（默认 `1Password` / `Keychain Access` / `System Settings` / `Bitwarden`，支持自定义）或敏感窗口标题/URL 的写操作，通过 1 行紧凑确认胶囊（允许一次 / 本会话放行 / 拦截 + 倒计时）确认，超时或 Sidecar 离线严格 fail-closed 拦截。

### 5. 极简宿主主题设置大屏、`0.88+` 驱动驾驶舱与运行调优（`src/cdp/` + `/settings`）
- **无框极简吸顶与原生字号比例**：在 Antigravity 左侧栏挂载单色 **Computer Use** 入口，打开与宿主主题/字号一致的单栏设置大屏（极简下划线 Tab、可点击跳转 KPI、低频模块按需折叠、中英双语实时同步）。
- **`cua-driver 0.88+` 运行时驾驶舱、限时授权与驱动调优**：展示驱动版本与 `0.88+` 就绪状态（低于 `0.88.0` 自动高亮升级提醒）、结构化 `doctor --json` 探针摘要与一键 **`doctor --fix`** 清理 LaunchServices 重复注册、**Browser `existing-profile` 限时授权**（复制 Touch ID 授权命令 / 一键吊销断连）、**macOS 27.3+ `accessibility_scope`（`all_apps` / `per_app`）状态**与 **`capture_ready` SCK 预热 / `timings_ms` 瀑布图**、持久化 **`cua-driver config` 运行调优与光标徽章**、可选 `cua-perception` 扩展健康状态，以及四项端到端自检与 TCC 归属排错。
- **内置安全自更新、可视化 MCP 目录与无 CDP 回退**：支持重定向/符号链接/脏工作区 fail-closed 校验的异步热更新、录屏期自动延后热重载、JSON 配置备份导入导出、可视化 MCP 档位/前台策略/纯文本开关，无 CDP 时点 **`⚙`** 自动回退独立窗口。

---

## 快速安装与上手指南

### 前置准备
1. **Node.js 20.11+**（推荐 Node 22）
2. 安装开源运行时 **[`cua-driver >= 0.88.0`（`trycua/cua`）](https://github.com/trycua/cua)**（MIT；已于 **`0.88.2`** 验证）：
   - **macOS / Linux**：
     ```bash
     /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
     ```
   - **Windows（PowerShell）**：
     ```powershell
     irm https://cua.ai/driver/install.ps1 | iex
     ```
   - **若本机曾安装 `<= 0.87` 旧版驱动**，可直接原地升级：
     ```bash
     cua-driver update --apply
     ```
3. **仅 macOS** —— 授予 `CuaDriver.app` **辅助功能**与**屏幕录制**权限：
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```
   - **macOS 27.3+ 说明**：若辅助功能仅开放给**指定应用（`per_app`）**，请在「系统设置 → 隐私与安全性 → 辅助功能 → 系统与应用保护覆盖 → 选择应用」中添加目标 App（设置页会自动检测并提示）。
   - **可选 —— 绑定已有登录态 Chromium 浏览器**：隔离沙箱浏览器（`profile: "isolated"`）默认直接可用、无需授权；若需附着已有登录态浏览器，请先在浏览器启用 `chrome://inspect/#remote-debugging`，再于本机终端执行 Touch ID 确认的限时授权（随时可在设置页一键秒断吊销）：
     ```bash
     cua-driver grant existing-profile
     ```

> 无需手动编辑全局 `mcp_config.json` —— 启用 **AGY Computer Use** 插件后，精简桌面 MCP 与实时预览侧栏会作为一个整体自动生效。

### 方式一：直接在 Antigravity 里一句话自动安装（最省事）
把下面这段话直接发给 Antigravity，让它全自动帮你装好：
> 帮我安装这个 Antigravity 插件：`https://github.com/LuisTheAbysswalker/agy-computer-use`。请先检查并安装或升级 `cua-driver` 运行时至 `>= 0.88.0`，把仓库克隆到 `~/.gemini/config/plugins/agy-computer-use`（Windows 为 `%USERPROFILE%\.gemini\config\plugins\agy-computer-use`），跑一遍 `npm test` 确认通过，然后引导我在扩展页启用它（macOS 如缺权限顺便帮我拉起权限授权引导）。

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

- 底层驱动运行时：**[`trycua/cua`](https://github.com/trycua/cua)**（`cua-driver >= 0.88.0`，MIT 协议）—— 本项目基于开源 `cua-driver` 直接封装为 Google Antigravity 插件。

## 开源协议

MIT
