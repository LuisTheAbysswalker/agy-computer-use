<p align="center">
  <img src="assets/logo.png" width="96" height="96" alt="AGY Computer Use Logo" />
</p>

<h1 align="center">AGY Computer Use</h1>

<p align="center">
  <strong>Google Antigravity 右侧栏实时桌面 / 虚拟屏围观插件（Codex 风格体验，基于 <code>cua-driver</code>）</strong><br/>
  零第三方 npm 依赖 · 常驻 MCP 通道 ~50 ms 截帧 · 侧栏内放大 + 独立高清大窗 · 只读零打扰
</p>

<p align="center">
  <a href="./README.md">English README</a>
</p>

---

## 核心特性

当 Agent 通过 `cua-driver` 在后台或 macOS 虚拟屏幕（`agent_display`）操作原生软件时，你无需把目标窗口切到前台，直接在 Antigravity 右侧栏就能实时围观：

- **零干扰实时预览**：复用单条常驻 `cua-driver mcp` 管道，全程以 `display_only: true` + `include_accessibility_tree: false` 截帧（实测约 50 ms/帧），不抢焦点、绝不破坏 Agent 正在使用的 `element_token` 快照。
- **双层放大查看**：
  1. **侧栏内交互放大灯箱**：单击预览卡片即可铺满右侧栏并自动升清至 `1600px`，支持滚轮缩放、按住拖拽平移、双击重置、`Esc` 退出。
  2. **独立高清监控大窗**：点击 `⤢` 或「独立大窗」，自动拉起无边框独立窗口（使用隔离的**只读 `viewerToken`**，安全隔离控制权限）。
- **性能与架构优化**：
  - **单飞请求合并（Single-Flight Coalescing）**：侧栏与独立大窗同时拉取同一窗口时自动合并为 1 次底层截帧；
  - **SHA-1 内容哈希去重（`ETag` / `304 Not Modified`）**：画面静止时直接返回 `304`，跳过图片传输、解码与 Canvas 重绘；
  - **动态分辨率 + 隐藏自动休眠**：缩略态 `680px`、放大态 `1600px`，面板隐藏（`document.hidden`）时自动暂停，空闲近乎零占用。
- **轻量实用控制栏**：
  - 自动跟随虚拟屏/活跃后台窗口，或手动切换任意窗口；
  - 一键**创建 / 回收 macOS 虚拟屏幕**并把当前窗口**移入虚拟屏**；
  - 帧率切换（`1 / 3 / 6 / 10 fps`）、暂停/恢复、PNG 抓拍下载；
  - 两段式防误触**急停（`cua-driver revoke --all`）**。
- **零上下文税**：仅包含 Sidecar 侧栏与声明式 Skill，无常驻全局规则，也不与你已配置的 `cua-driver` MCP 重复冲突。

---

## 前置准备

1. **Node.js 20.11+**（推荐 Node 22）
2. 安装开源驱动 **[cua-driver](https://github.com/trycua/cua)**：
   ```bash
   /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect
   ```
3. macOS 授予 `CuaDriver.app` **辅助功能**与**屏幕录制**权限：
   ```bash
   ~/.local/bin/cua-driver permissions grant
   ```
4. 在 Antigravity 全局配置 `~/.gemini/config/mcp_config.json` 中挂载 `cua-driver`（供 Agent 操控桌面使用）：
   ```json
   {
     "mcpServers": {
       "cua-driver": {
         "command": "/Users/<你的用户名>/.local/bin/cua-driver",
         "args": ["mcp"]
       }
     }
   }
   ```

---

## 安装方式

### 方式一：通过 AGY Market 链接添加
打开 Antigravity 右侧栏的 **AGY Market** → 点击顶栏 **「链接添加」** → 粘贴本仓库 GitHub 地址即可一键安装。

### 方式二：本地开发软链安装
```bash
git clone https://github.com/<你的用户名>/agy-computer-use.git
ln -s "$(pwd)/agy-computer-use" ~/.gemini/config/plugins/agy-computer-use
```
在 Antigravity 扩展页启用 **AGY Computer Use**，通过 `sidecar://agy-computer-use/live_pane/` 打开右侧栏实时预览面板。

---

## 本地调试与测试

```bash
# 运行全部单元与集成测试（零依赖 Node 内置测试框架）
npm test

# 独立启动本地预览调试
npm run dev
# 浏览器访问 http://127.0.0.1:47321/?token=dev-token
```

## 开源协议

MIT
