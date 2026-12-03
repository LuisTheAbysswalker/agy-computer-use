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

## 为什么做 AGY Computer Use？

直接挂载原版 `cua-driver` 会一次性暴露 **63 个工具（约 212 KB JSON Schema）**——包含 12 个与 Antigravity 内置 `/browser` 及 Chrome DevTools 重叠的浏览器工具、已废弃接口和光标动效调参工具；同时在后台或 macOS 虚拟屏（`agent_display`）执行任务时缺少 Antigravity 原生实时围观视图。

**AGY Computer Use** 在开源 `trycua/cua` 基础上将两者完整封装为一个 Antigravity 插件：

### 1. 精简桌面 MCP 代理（`mcp_config.json` + `src/mcp/`）
- **跨平台自动寻址**：自动定位本机 `cua-driver`（支持 macOS / Windows / Linux），无需写死个人路径；若启动时未安装，后续装好会自动热发现。
- **工具分档瘦身**（通过 `AGY_CU_TOOL_PROFILE` 切换）：
  - `desktop` *（默认）*：**33 个核心桌面工具（约 132 KB，裁剪 37.8% Schema）**——裁掉浏览器冲突工具、已废弃接口与光效调参工具，完整保留后台窗口操控、无障碍树、批量执行（`run_steps` / `run_script`）、原生菜单（`invoke_menu`）与 macOS 虚拟屏（`agent_display`）。
  - `minimal`：**16 个极简核心工具（约 62 KB，裁剪 70.6% Schema）**，极致省 Token。
  - `full`：透传全部上游工具。
  - 支持 `AGY_CU_EXTRA_TOOLS` / `AGY_CU_DISABLE_TOOLS`（逗号分隔）按需增删单个工具。
- **高可靠与 Fail-Closed 安全过滤**：
  - 字节级 NDJSON 帧解析（`src/shared/ndjson.mjs`），杜绝大帧字符串反复拷贝。
  - 档位外或非法工具调用直接在本地拦截；上游进程意外退出时自动拉起并透明重做 MCP `initialize` 握手；未安装驱动时优雅返回安装指引，不导致宿主崩溃循环。

### 2. 仿 Codex 自动弹出置顶悬浮 PiP 小窗（macOS 原生，默认开启）（`src/pip/`）
- **原生非激活 `NSPanel` 浮窗**：使用 Swift + Cocoa + `WKWebView` 原生构建（首次自动编译并按哈希缓存）——无 Dock 图标（`.accessory`）、跨全屏/多桌面空间置顶（`.canJoinAllSpaces`），**绝不抢占当前键鼠焦点**。
- **自动弹出 + 空闲自动收起**：内置 MCP 代理在 Agent 调用桌面操控工具时非阻塞通知 Sidecar，小窗即刻按目标应用横竖屏比例平滑弹出并展示当前操作状态；任务空闲后按设定秒数（默认 `8s`）淡出收起；手动点击 `✕` 关闭后本次任务内不再重复打扰。
- **极简 Codex 交互**：无边框圆角毛玻璃画面，任意位置拖拽移动，双击平滑动画放大 ↔ 还原（放大后支持滚轮缩放与拖拽平移），仅在鼠标悬停时浮现 4 个极简控制按钮（放大 / 暂停 / 两段式急停 / 隐藏）。
- **设置页默认开启（`autoPip: true`）**：可在设置页随时开关自动弹出、配置停靠角落（右上/右下/左上/左下）、小窗尺寸（紧凑/标准/大号）、自动收起延迟或一键弹出测试。

### 3. 极简右侧栏伴随视图与高速低延迟流（`sidecars/live_pane` + `src/sidecar/`）
- **极简 Codex 风格侧栏**：单行顶栏（状态指示 + 一键 **悬浮 PiP** 切换 + **`⚙`** 设置入口）+ 无框大占比实时画布（悬停浮现快捷按钮）+ 极简单行底栏（窗口选择含 `✦ 自动跟随`、macOS 虚拟屏一键建收、两段式急停）。
- **零干扰极速实时流**：复用单条常驻 `cua-driver mcp` 管道，全程 `display_only: true` + `include_accessibility_tree: false`，默认 JPEG 流（`q=82`，单帧体积比 PNG **缩小 3.5×–4.3×**），配合单飞 + 40 ms 微缓存合并、SHA-1 ETag `304` 去重、点击灯箱 `1600px` 真高清放大与按需无损 **PNG** 抓拍。
- **只读独立高清大窗（`⤢`）**：使用隔离的只读 `viewerToken`（地址栏自动清除 + `HttpOnly; SameSite=Strict` 刷新 Cookie 维持重载可用，API 严格要求 Header Token 防 CSRF）。

### 4. 仿 Powertools 左侧栏全宽设置与诊断页（`src/cdp/` + `/settings`）
- **原生左侧栏大屏入口**：当 Antigravity 开启本地调试端口（与 `agy-powertools` 共享同一个 `DevToolsActivePort`，纯 DOM 挂载不侵入 React/路由内部符号，与 Powertools 零冲突共存）时，自动在左侧栏挂载 **Computer Use** 按钮，点击即可在主区域铺开全宽设置与诊断大屏。
- **无调试端口无缝回退**：即使未开启 CDP 调试端口，点击右侧栏顶栏的 **`⚙`** 图标也能直接打开完全一致的设置页。
- **共享原子配置（`settings.json`）**：配置保存在 `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json`，**Sidecar 与 MCP 代理实时共享热读取**——可视化切换工具档位（`minimal` / `desktop` / `full`）并按需勾选全部 63 个单工具、调节默认帧率/JPEG 画质/分辨率上限、预设 macOS 虚拟屏规格、一键开关 `cua-driver` 遥测、触发权限引导与复制诊断报告。

---

## 前置准备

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
3. macOS 授予 `CuaDriver.app` **辅助功能**与**屏幕录制**权限：
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```

> 无需手动编辑全局 `mcp_config.json` —— 启用 **AGY Computer Use** 插件后，精简桌面 MCP 与实时预览侧栏会作为一个整体自动生效。

---

## 安装方式

### 方式一：通过 AGY Market 链接添加
打开 Antigravity 右侧栏的 **AGY Market** → 点击顶栏 **「链接添加」** → 粘贴本仓库 GitHub 地址即可一键安装。

### 方式二：本地开发软链安装
```bash
git clone https://github.com/<你的用户名>/agy-computer-use.git
ln -s "$(pwd)/agy-computer-use" ~/.gemini/config/plugins/agy-computer-use
```
在 Antigravity 扩展页（`customization://agy-computer-use`）启用插件后，即可通过 `sidecar://agy-computer-use/live_pane/` 打开右侧栏实时围观面板。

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
