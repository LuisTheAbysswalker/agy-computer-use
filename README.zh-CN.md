<p align="center">
  <img src="assets/logo.png" width="104" height="104" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 一体化桌面操控插件 —— 基于开源 <a href="https://github.com/trycua/cua"><code>cua-driver</code>（<code>trycua/cua</code>）</a> 直接封装而成。</strong><br/>
  零第三方 npm 依赖 · 精简去冗余 MCP 代理（省 38%–71% Schema）· 极速 JPEG 实时围观 + 无损 PNG 抓拍 · 侧栏内放大 + 独立高清大窗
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

### 2. Codex 风格右侧栏实时围观小窗（`sidecars/live_pane` + `src/sidecar/`）
- **零干扰实时截帧**：复用单条常驻 `cua-driver mcp` 管道，全程 `display_only: true` + `include_accessibility_tree: false`，不抢焦点，绝不破坏 Agent 的 `element_token` 快照。
- **极速 JPEG 实时流 + 真高清放大 + 无损 PNG 抓拍**：
  - 实时预览默认采用 JPEG 流（`q=82`，单帧体积比 PNG **缩小 3.5×–4.3×**），并自动向下兼容不支持扩展截图参数的旧版 `cua-driver`。
  - 同步传递 `max_image_dimension` 突破全局 `1366px` 限制，放大视图与独立大窗呈现真正 `1600px` 锐利画质。
  - 点击 **抓拍（`📷`）** 实时模式下按需拉取无损高清 **PNG**，暂停模式下精准保存当前定格画面。
- **双层放大查看**：
  1. **侧栏内交互放大灯箱**：单击小窗铺满侧栏并自动升清至 `1600px`，支持滚轮缩放、拖拽平移（`ResizeObserver` + `requestAnimationFrame` 合帧 HiDPI 渲染）、双击重置、`Esc` 退出。
  2. **独立高清大窗**：点 `⤢` 或「独立大窗」弹出无边框监控窗，使用隔离的**只读 `viewerToken`**（加载后自动从地址栏清除并由 `HttpOnly; SameSite=Strict` 刷新 Cookie 维持重载可用，所有 `/api/*` 仍严格要求显式 Token Header 防 CSRF）。
- **性能与安全工程**：
  - **单飞请求合并 + 40 ms 微缓存**：侧栏与独立大窗并发或错峰看同一窗口共享单次截帧；
  - **SHA-1 内容哈希去重（`304 Not Modified`）**：静止帧跳过图片传输、解码与 Canvas 重绘；
  - **跨连接全局会话遥测与轻量控制栏**：通过 `cua-driver sessions --json` 实时展示包含 Agent 在内的全部活跃会话，差量更新窗口选择器（不打断下拉操作）、自动跟随虚拟屏/活跃后台窗口、一键建/收 macOS 虚拟屏与移入窗口、帧率切换（`1/3/6/10 fps`）、无损 PNG 抓拍、两段式防误触急停（`cua-driver revoke --all`）。

### 3. 仿 Powertools 左侧栏全宽设置与诊断页（`src/cdp/` + `/settings`）
- **原生左侧栏大屏入口**：当 Antigravity 开启本地调试端口（与 `agy-powertools` 共享同一个 `DevToolsActivePort`，纯 DOM 挂载不侵入 React/路由内部符号，与 Powertools 零冲突共存）时，自动在左侧栏挂载 **Computer Use** 按钮，点击即可在主区域铺开全宽设置与诊断大屏。
- **无调试端口无缝回退**：即使未开启 CDP 调试端口，点击右侧栏顶栏的 **`⚙`** 图标也能直接打开完全一致的设置页。
- **共享原子配置（`settings.json`）**：配置保存在 `~/.gemini/antigravity/plugin_data/agy-computer-use/settings.json`，**Sidecar 与 MCP 代理实时共享热读取**——可视化切换工具档位（`minimal` / `desktop` / `full`）并按需勾选全部 63 个单工具、调节默认帧率/JPEG 画质/分辨率上限、预设 macOS 虚拟屏规格、一键开关 `cua-driver` 遥测、触发权限引导与复制诊断报告。

---

## 前置准备

1. **Node.js 20.11+**（推荐 Node 22）
2. 安装开源运行时 **[`cua-driver`（`trycua/cua`）](https://github.com/trycua/cua)**（MIT）：
   ```bash
   /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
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
