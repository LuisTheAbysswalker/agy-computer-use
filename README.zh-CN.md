<p align="center">
  <img src="assets/logo.png" width="96" height="96" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 一体化桌面操控插件 —— 精简去冗余 MCP 代理 + Codex 风格右侧栏实时围观小窗（基于 <code>cua-driver</code> 运行时）</strong><br/>
  零第三方 npm 依赖 · 砍掉 38%–71% 无效工具 Schema · 常驻通道 ~50 ms 截帧 · 侧栏内放大 + 独立高清大窗
</p>

<p align="center">
  <a href="./README.md">English README</a>
</p>

---

## 为什么做 AGY Computer Use？

直接挂载原版 `cua-driver` 会一次性塞入 **63 个工具（约 212 KB JSON Schema）**——包含 12 个与 Antigravity 内置 `/browser` 及 Chrome DevTools 冲突的浏览器工具、已废弃接口和光标动效调参工具；同时在后台或 macOS 虚拟屏（`agent_display`）执行任务时缺少实时围观视图。

**AGY Computer Use** 将两者合二为一，打成一个开箱即用的 Antigravity 插件：

### 1. 精简桌面 MCP 代理（`mcp_config.json`）
- **跨平台自动寻址**：自动定位本机 `cua-driver`（支持 macOS / Windows / Linux），无需写死个人路径，分享到 GitHub 别人装上即用。
- **工具分档瘦身**（通过环境变量 `AGY_CU_TOOL_PROFILE` 可切换）：
  - `desktop` *（默认）*：**33 个核心桌面工具** —— 裁掉浏览器冲突工具、已废弃接口与光效调参工具，完整保留后台窗口操控、无障碍树、批量执行（`run_steps` / `run_script`）、原生菜单（`invoke_menu`）与 macOS 虚拟屏（`agent_display`）。
  - `minimal`：**16 个极简核心工具**，极致省 Token。
  - `full`：透传全部上游工具。
- **Fail-Closed 安全过滤**：档位外工具调用直接本地拦截；未安装驱动时优雅返回安装指引，不导致宿主崩溃循环。

### 2. Codex 风格右侧栏实时围观小窗（`sidecars/live_pane`）
- **零干扰实时截帧**：复用单条常驻 `cua-driver mcp` 管道，全程 `display_only: true` + `include_accessibility_tree: false`（实测约 50 ms/帧），不抢焦点，绝不破坏 Agent 的 `element_token` 快照。
- **双层放大查看**：
  1. **侧栏内交互放大灯箱**：单击小窗铺满侧栏并自动升清至 `1600px`，支持滚轮缩放、拖拽平移、双击重置、`Esc` 退出。
  2. **独立高清大窗**：点 `⤢` 或「独立大窗」弹出无边框监控窗，使用隔离的**只读 `viewerToken`**。
- **性能与工程优化**：
  - **单飞请求合并（Single-Flight）**：侧栏与独立大窗并发看同一窗口只触发 1 次底层截帧；
  - **SHA-1 内容哈希去重（`304 Not Modified`）**：静止帧跳过图片传输、解码与 Canvas 重绘；
  - **自适应分辨率 + 隐藏休眠**：缩略态 `680px`、放大态 `1600px`，隐藏时自动暂停；
  - **轻量实用控制栏**：自动跟随虚拟屏/后台窗口、一键建/收 macOS 虚拟屏与移入窗口、帧率切换（`1/3/6/10 fps`）、PNG 抓拍、两段式防误触急停（`revoke --all`）。

---

## 前置准备

1. **Node.js 20.11+**（推荐 Node 22）
2. 安装经官方签名的开源运行时 **[cua-driver](https://github.com/trycua/cua)**（MIT）：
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

## 开源协议

MIT
