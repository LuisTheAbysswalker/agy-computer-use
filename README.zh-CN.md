<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 桌面操控与仿 Codex 60fps 悬浮 PiP 旗舰插件 —— 基于开源 <a href="https://github.com/trycua/cua"><code>cua-driver</code></a> 构建。</strong><br/>
  零第三方 npm 依赖 · 60fps 原生悬浮 PiP（SCStream 硬件抓帧桥接 / HEVC&H.264 录屏画廊与动作书签 / 智能捞回 / 虚拟光标）· 时间线一键回放与参数化桌面宏库 · 双模 X-Ray（AX + 视觉）· 规则化安全守卫 · 全兼容 `cua-driver 0.77.1–0.84.0+` 极速聚合 MCP（省 34.4%–96.6% Schema）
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

### 高清灯箱 X-Ray 控件透视 + 跟随宿主主题的设置与诊断大屏

<table>
  <tr>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/auxpane-zh.png" alt="AGY Computer Use 高清灯箱 X-Ray 控件透视与右侧分屏控制台（简体中文）" width="100%" />
      <br /><sub><b>X-Ray 控件透视与右侧分屏控制台</b> — 1600px 高清灯箱、SSE 审计时间线、<code>run_steps</code> / <code>cua_script</code> 导出与活跃会话管理</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <img src="assets/screenshots/settings-zh.png" alt="AGY Computer Use 全宽设置与诊断页（简体中文）" width="100%" />
      <br /><sub><b>宿主主题设置与诊断大屏</b> — 实时 KPI、悬浮 PiP 控制、<code>cua-driver</code> 驾驶舱、macOS 权限引导与一键更新</sub>
    </td>
  </tr>
</table>

### 可视化 MCP 工具档位精简（省 34.4%–95.8% Schema）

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

## 为什么做 AGY Computer Use？

直接挂载原版 `cua-driver` 会一次性暴露 **63 个经典工具（含合成协同工具共 65 个，228 KB JSON Schema 基线）**——包含 12 个与 Antigravity 内置 `/browser` 及 Chrome DevTools 重叠的浏览器工具、已废弃接口和光标动效调参工具；同时在后台或 macOS 虚拟屏（`agent_display`）执行任务时缺少 Antigravity 原生实时围观视图。

**AGY Computer Use** 在开源 `trycua/cua` 基础上将两者完整封装为一个 Antigravity 插件：

### 1. 旗舰亮点：仿 Codex 60 fps 原生悬浮 PiP 小窗（macOS 原生，默认开启）（`src/pip/`）
- **原生非激活 `NSPanel`、60 fps GPU 硬件流、Tier-0 硬件抓帧桥接与 HEVC/H.264 录屏画廊**：模块化 Swift（`src/pip/swift/*.swift`）+ `ScreenCaptureKit` + `WKWebView` 原生构建（异步预编译与 SHA-256 哈希缓存）——无 Dock 图标、跨全屏/多桌面空间置顶、零拷贝 `IOSurface` 最高 **60 fps** 与单槽背压合帧，并把 `<10ms` 硬件 JPEG 帧直供 `/api/frame`（`X-Frame-Source: scstream`），**绝不抢占键鼠焦点**。内置 **60 fps 隐私隔离 1080p H.264 / HEVC (H.265，省 ~42% 体积) 单窗口录屏**与 `.events.json` 动作书签，侧栏内置**录屏画廊**（`HTTP Range 206` 播放 + 点击书签秒跳），Windows/Linux 自动回退 `cua-driver` 跨平台录制。
- **时间线一键回放、参数化桌面宏库、双模 X-Ray 与多会话总览（`v0.7.0`）**：时间线一键回放（全程 fail-closed 安全守卫校验）、参数化桌面宏库（`<INPUT_TEXT>` / `{{param}}`，可选 opt-in `run_macro` MCP 工具）、灯箱 X-Ray 支持 **AX 树 / `cua-perception` 视觉**双模切换与三连浮条（**复制定位 | 直接点击 | 屏幕标注**）、顶栏 **Mission Control 多会话总览**、设置页可定制**敏感窗口标题/URL 关键词与按工具强制确认开关**（时间线附 `🛡️ 已放行 / 🛡️ 已拦截` 审计徽章）、新增 **`390×844` 移动端竖屏虚拟屏预设**，以及**零依赖纯 SVG 帧延迟波形图**（P50/P95/304 省流/SCStream 命中）与 **`packed` 96.6% 省 Token 引导条**。
- **跨平台宿主双击 Esc 与全面适配 `cua-driver 0.84.0+`**：常驻 CDP WebSocket 连接池 + `Runtime.addBinding` 毫秒推送会话上下文与跨平台宿主双击 Esc 急停；`FrameCaptureService` 在现代驱动上剥离已废弃的 `max_dimension`，无缝兼容 `cua-driver 0.82–0.84.0+` 严格 Schema 及旧版回退。
- **智能捞回、原生 `NSMenu`、静息半透明与弹性交互**：内置**智能捞回（Smart Rescue）**（点击 `#pip-focus` 自动把虚拟屏窗口拉回主屏并聚焦）、原生 `NSMenu` 窗口切换与右键菜单、空闲态**静息半透明（`0.55`）**、**四角磁吸贴靠**与仿 Codex **内容橡皮筋弹性回弹**，同时支持一键跨应用置顶、无损 PNG 截图复制与光标中心滚轮缩放。
- **默认 `Auto` 自适应帧率与主内容区动态锚定**：默认按引擎最高流畅度起跑（macOS GPU 60 fps），温控升温、低电量或静止画面自动平滑降档省电，画面一动立即满速回弹；默认锚定在 Antigravity 主对话区左上角（不遮挡侧栏与顶栏），随主窗移动缩放实时重新锚定并记住手动拖拽位置。
- **多会话隔离、浏览器工具归因与跨平台兜底**：MCP 代理按保序队列成对上报 `start`/`finish` 活动，精准解析 `pid`、`window_id`、`element_token`、`desktop+browser` `target_id` 与中英文应用别名；Windows/Linux 或无 Swift 环境自动兜底展开右侧分屏控制台。

### 2. 兼容 `cua-driver 0.77.1+` 的精简桌面 MCP 代理与实时热同步（`mcp_config.json` + `src/mcp/`）
- **Manifest 能力探测、跨平台寻址与热重启**：自动定位本机 `cua-driver`（macOS / Windows / Linux），通过缓存的 `cua-driver manifest` 探测自动在 `0.77.1+` 为经典档位追加 `--legacy-mcp`、为打包档位直启 `mcp`，同时 100% 向下兼容 `<= 0.76`；切换经典/打包档位或自定义驱动路径时自动无感热重启上游进程。
- **6 档工具瘦身（支持 `notifications/tools/list_changed` 热同步）**：
  - `packed` *（0.77.1+ 极致瘦身）*：**4 个工具（9.6 KB，裁剪 95.8% Schema）**——`apps`、`computer` + 本地合成 `annotate_screen` 与 `wait_for_user_step`，完整支持悬浮 PiP 自动弹出、虚拟光标（`point`/`drag`/`scroll`）、暂停恢复、看门狗与受保护应用高危守卫（在 `<= 0.76` 驱动上自动降级为 `desktop` 并打印日志）。
  - `packed+browser` *（0.77.1+ 极致瘦身 + 浏览器）*：**5 个工具（11.1 KB，裁剪 95.1% Schema）**——在 `packed` 基础上加入统一 `browser` 分发器（`<= 0.76` 自动降级为 `desktop+browser`）。
  - `desktop` *（默认）*：**36 个核心桌面工具（裁剪 34.4% Schema）**——34 个核心 `cua-driver` 桌面工具（新增支持 `cua-perception` 扩展的 `parse_visual_regions`）+ 本地合成 `annotate_screen` 与 `wait_for_user_step`；跨全版本驱动保留后台窗口操控、无障碍树、批量执行（`run_steps` / `run_script`）、原生菜单（`invoke_menu`）与 macOS 虚拟屏（`agent_display`）。
  - `desktop+browser`：**48 个工具（裁剪 18.0% Schema）**——在 `desktop` 核心基础上额外开放 **12 个真实 `cua-driver` 浏览器自动化工具**（`page`、`get_browser_state`、`browser_*`），完整支持窗口与会话归因。
  - `minimal`：**18 个极简核心工具（裁剪 69.5% Schema）**——16 个极简经典核心工具 + `annotate_screen` 与 `wait_for_user_step`，极致省 Token。
  - `full`：**透传全部 63 个上游经典 `cua-driver` 工具 + `annotate_screen` + `wait_for_user_step`（共 65 个，228 KB 基线）**，并支持按工具粒度自定义覆写。
- **高可靠与 Fail-Closed 安全过滤**：字节级 NDJSON 帧解析、转发上游前严格剥离 `conversation_id`（全面兼容 `apps`/`computer`/`parse_visual_regions` 的 `additionalProperties: false`）、档位外调用本地拦截、上游异常退出自动拉起并透明重做 MCP 握手。

### 3. 跟随宿主主题的右侧分屏控制台、X-Ray 控件拾取与独立高清大窗（`sidecars/live_pane` + `src/sidecar/`）
- **实时继承 Antigravity 主题、活跃会话管理与 SSE 审计时间线**：动态继承宿主 `--background` / `--primary` / `--card-border` / `--success` / `--warning` / `--error` 配色——提供待命卡片（一键弹 PiP / 独立大窗、虚拟屏开关、两段式急停）、Admin 专属**活跃会话管理**与两段式单会话撤销、**SSE 实时推送**与 `autoFollow` 秒切目标、16 帧**胶片带** + 按需 40 条时间线，并支持隐私脱敏导出 **`run_steps` 与原生 15 工具 `cua_script` 沙箱脚本**。
- **四端统一虚拟光标与灯箱 X-Ray 控件透视（"Point & Prompt"）**：PiP、右侧分屏、高清灯箱与独立 `/viewer` 四端同步呈现 Agent 虚拟光标与点击反馈；展开 `1600px` 高清灯箱后可开启 **X-Ray 无障碍控件拾取**，悬停预览控件框、点击一键复制结构化定位提示词。
- **零干扰极速实时流与只读独立大窗（`⤢`，`/viewer`）**：复用单条 `cua-driver mcp` 管道，默认 JPEG（`q=82`，比 PNG **小 3.5×–4.3×**）、单飞微缓存、SHA-1 ETag `304` 去重、空闲轮询指数退避，以及最小权限 `viewerToken` 只读隔离。

### 4. 人机协同：穿透标注分步带教、后台看门狗、完整接管闭环与高危安全守卫（`v0.4.0`–`v0.5.0`，零外部 Key）
- **桌面穿透标注与分步带教（`annotate_screen` + `wait_for_user_step`）**：macOS 原生透明穿透 `NSPanel`（非 macOS 自动降级至右侧分屏/高清灯箱叠层）绘制高亮框、箭头、脉冲圆点与步骤气泡（`Esc` 一键清场），并可选开启 `annotateOnAction` 执行气泡；搭配 `wait_for_user_step` 弹出 1 行紧凑**分步引导胶囊**，自动监测目标窗口 UI/标题变化推进或手动点**下一步 / 跳过 / 取消**。
- **轻量后台看门狗（默认开启，零截屏零外部 API Key）**：内置确定性本地巡检器（`src/sidecar/watchdog.mjs`），在 Agent 运行期自动识别新弹出的系统授权/权限窗（`SecurityAgent`、`CoreServicesUIAgent`、`UserNotificationCenter`、`universalAccessAuthWarn`）、登录/验证码/2FA 阻塞窗以及动作停滞（`10..120s`，默认 `25s`），弹出 1 行告警胶囊支持**一键接管 / 暂停 / 本轮忽略**。
- **独立 Agent 暂停、活跃态双击 `Esc` 秒停、可选鼠标让权与完整接管交还闭环**：独立于预览暂停的 Agent 暂停门禁（最长挂起 120s）、仅在 Agent 活跃任务期生效的全局双击 `Esc` 急停、默认关闭（可在设置页手动开启）且仅在前台主屏写操作生效的物理鼠标让权（300ms 窗口内相对物理 HID 位移 `>=80pt`，彻底免疫跨屏指针瞬移与虚拟屏并行误触），以及 Admin 独占的 PiP 放大态 & 高清灯箱**完整接管**（点击、虚线拖拽、滚轮、键入与按需开启的 `Cmd`/`Ctrl` 组合快捷键）；内置隐私脱敏接管日志（绝不记录键入正文，仅记字数）与 1 行**交还 Agent**，附带操作摘要与备注平滑恢复执行。
- **Fail-Closed 高危动作实时确认胶囊**：统一拦截 `kill_app`、破坏性快捷键（`Cmd+Backspace` / `Cmd+Shift+Backspace` / `Cmd+Q` / `Cmd+Option+Esc` / `Ctrl+Alt+Del`，含嵌套 `run_steps`）及受保护敏感应用（默认 `1Password` / `Keychain Access` / `System Settings` / `Bitwarden`，支持自定义）的写/交互操作，通过 PiP 与右侧栏顶部的 1 行紧凑确认胶囊（允许一次 / 本会话放行 / 拦截 + 倒计时）确认，超时或 Sidecar 离线严格 fail-closed 拦截。

### 5. 极简宿主主题设置大屏、驱动驾驶舱与虚拟鼠标工坊（`src/cdp/` + `/settings`）
- **无框极简吸顶与原生字号比例**：在 Antigravity 左侧栏挂载单色 **Computer Use** 入口，打开与宿主主题/字号一致的单栏设置大屏（极简下划线 Tab、可点击跳转 KPI、低频模块按需折叠、中英双语实时同步）。
- **`cua-driver` 运行时驾驶舱、可选扩展状态与虚拟鼠标工坊**：查看本地驱动版本与能力（`packedMcp` / `legacyMcpFlag`）、实时呈现可选签名扩展状态（`cua-perception`）、切换 `stable` / `nightly` 通道、在线升级并自动重连 MCP 桥接、一键运行**四项端到端自检**与 **TCC 归属深度排错**，并可定制原生虚拟光标的**运动风格、节奏、特效、徽章与主题**。
- **内置安全自更新、可视化 65 工具目录与无 CDP 回退**：支持重定向/符号链接/脏工作区 fail-closed 校验的异步热更新、录屏期自动延后热重载、JSON 配置备份导入导出、65 工具可视化筛选与独立开关，无 CDP 时点 **`⚙`** 自动回退独立窗口。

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
