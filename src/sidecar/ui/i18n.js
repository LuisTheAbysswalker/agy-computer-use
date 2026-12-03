// Lightweight bilingual i18n engine (zh-CN / en) for all AGY Computer Use UIs (`src/sidecar/ui/i18n.js`).
// Classic non-module IIFE so it works identically inside Electron plugin://, WKWebView, and Chromium.
(function () {
  const DICT = {
    'zh-CN': {
      // Common
      'common.save_badge': '已保存',
      'common.refresh': '刷新状态',
      'common.close': '关闭',
      'common.back_to_chat': '返回对话',
      'common.hide': '隐藏',
      'common.copy': '复制',
      'common.apply': '应用',
      'common.reset': '重置',
      'common.enabled': '启用',
      'common.disabled': '关闭',
      'common.custom_on': '+自定义',
      'common.custom_off': '−已屏蔽',
      'common.unknown': '未知',
      'common.detecting': '检测中…',
      'common.lang_auto': '跟随系统',
      'common.lang_zh': '中文',
      'common.lang_en': 'EN',

      // Settings nav & titles
      'settings.page_title': 'AGY Computer Use · 设置',
      'settings.nav.overview': '概览与诊断',
      'settings.nav.preview': '悬浮 PiP 与画质',
      'settings.nav.mcp': 'MCP 工具精简',
      'settings.nav.host': '虚拟屏与宿主',
      'settings.nav.pop_pip': '弹出悬浮 PiP',
      'settings.nav.open_aux': '打开右侧小窗',
      'settings.nav.close_title': '返回对话界面 (Esc)',

      'settings.tab.overview.title': '概览与诊断',
      'settings.tab.overview.desc': '查看本地驱动运行状态、系统权限与实时截帧性能。',
      'settings.tab.preview.title': '悬浮 PiP 与画质',
      'settings.tab.preview.desc': '配置仿 Codex 原生置顶悬浮小窗行为、默认帧率、编码与分辨率上限。',
      'settings.tab.mcp.title': 'MCP 工具精简',
      'settings.tab.mcp.desc': '动态裁剪暴露给 Antigravity 的桌面工具集，消除浏览器工具冲突并节省上下文 Token。',
      'settings.tab.host.title': '虚拟屏与宿主',
      'settings.tab.host.desc': '管理界面语言、macOS 虚拟屏默认规格、左侧栏入口与自定义驱动路径。',

      // KPIs
      'kpi.driver': '驱动引擎',
      'kpi.driver_missing': '未安装',
      'kpi.driver_installed': '已安装',
      'kpi.driver_not_found': '未检测到 cua-driver',
      'kpi.perms': '系统权限',
      'kpi.perms_not_needed': '无需授权',
      'kpi.perms_ready': '全部就绪',
      'kpi.perms_missing': '缺少权限',
      'kpi.perms_sub': '辅助功能: {acc} · 录屏: {scr}',
      'kpi.perms_on': '开',
      'kpi.perms_off': '关',
      'kpi.perms_unconnected': '驱动未连接',
      'kpi.profile': 'MCP 工具档位',
      'kpi.profile_sub': '{enabled} / {total} 工具启用',
      'kpi.perf': '实时流性能',
      'kpi.perf_idle': '空闲待命',
      'kpi.perf_sub': '304 省流 {kb} KB · 合并 {hits} 次',

      // Overview PiP hero card
      'pip.hero.title': '悬浮置顶 PiP 小窗',
      'pip.hero.sub': 'Agent 操控桌面应用时自动在屏幕角落弹出置顶无边框小窗，不抢焦点、无 Dock 图标、悬停显示极简控制。',
      'pip.hero.test': '弹出悬浮 PiP',
      'pip.hero.hide': '收起',
      'pip.auto.title': 'Agent 操作时自动弹出置顶 PiP',
      'pip.auto.desc_default': '默认开启 · macOS 原生非激活浮窗（支持拖拽、双击放大、空闲自动收起）。',
      'pip.status.unsupported': '当前平台非 macOS：Agent 操作时将自动兜底展开右侧分屏控制台（支持灯箱放大与独立大窗）。',
      'pip.status.error': '原生 PiP 引擎异常：{err}',
      'pip.status.visible': '当前悬浮中',
      'pip.status.standby': '待命中（Agent 调用桌面工具时自动弹出）',
      'pip.status.detail': '{state} · {corner} · {autohide}',
      'pip.status.autohide_sec': '{sec}s 空闲自动收起',
      'pip.status.autohide_manual': '手动收起',

      // Overview ops card
      'ops.title': '遥测与快速运维',
      'ops.sub': '重载插件运行环境、管理匿名遥测与导出诊断信息。',
      'about.title': '关于',
      'about.repo_tip': '在 GitHub 查看 AGY Computer Use',
      'about.auto_check.title': '启动时自动检查更新',
      'about.auto_check.desc': '每 12 小时自动检查一次 GitHub 新版本；有新版时在左侧栏入口旁显示「新版」徽标。',
      'about.auto_install.title': '空闲时自动热更新',
      'about.auto_install.desc': '默认关闭。开启后在所有桌面任务空闲且工作区干净时，自动校验并热安装同大版本更新，无需重启客户端。',
      'ops.update.title': '插件版本与自动更新',
      'ops.update.idle': '点击检查 GitHub 最新版本，更新完成后自动刷新 Antigravity。',
      'ops.update.checking': '正在检查 GitHub 最新版本…',
      'ops.update.check': '检查更新',
      'ops.update.apply': '更新并刷新',
      'ops.update.updating': '正在更新…',
      'ops.update.badge': '新版本 v{ver}',
      'ops.update.latest': '当前版本 v{cur} 已是最新{sha}',
      'ops.update.available': '发现新版本 v{latest}（当前 v{cur}）{msg} · 更新后将自动刷新 Antigravity',
      'ops.update.available_dirty': '发现新版本 v{latest}（当前 v{cur}），但本地仓库存在未提交修改，请先提交后再自动更新。',
      'ops.update.failed': '检查更新失败：{err}',
      'ops.update.applied_refresh': '已更新至 v{ver}，正在自动刷新 Antigravity…',
      'ops.update.applied_manual': '已更新至 v{ver}，请手动刷新或重启 Antigravity 生效。',
      'ops.reload.title': '重载插件',
      'ops.reload.desc': '重启 Sidecar、重置驱动连接与悬浮 PiP，并自动刷新 Antigravity 界面。',
      'ops.reload.btn': '重载插件',
      'ops.reload.busy': '正在重载…',
      'ops.reload.ok_refresh': '正在重载插件并自动刷新 Antigravity…',
      'ops.reload.ok_manual': 'Sidecar 正在重启；如界面未自动刷新，请手动按 Cmd+R。',
      'ops.reload.failed': '重载插件失败：{err}',
      'ops.perm.title': 'macOS 辅助功能与屏幕录制授权',
      'ops.perm.desc': '启动官方引导程序将系统权限准确绑定至 CuaDriver.app。',
      'ops.perm.btn': '打开权限引导',
      'ops.tele.title': 'cua-driver 匿名遥测',
      'ops.tele.desc': '仅含匿名安装 ID 与不含内容的调用计数；可随时关闭。',
      'ops.tele.on': '当前状态：已开启（匿名计数，不含内容或路径）',
      'ops.tele.off': '当前状态：已关闭',
      'ops.cdp.title': '左侧栏宿主挂载状态',
      'ops.cdp.disabled': '已关闭',
      'ops.cdp.disabled_desc': '已在「虚拟屏与宿主」中关闭左侧栏入口。',
      'ops.cdp.mounted': '已挂载 :{port}',
      'ops.cdp.mounted_desc': '已通过本地 CDP 端口 {port} 零冲突挂载到 Antigravity 左侧栏。',
      'ops.cdp.no_port': '未检测到调试端口',
      'ops.cdp.no_port_desc': 'Antigravity 未开启 --remote-debugging-port；仍可在右侧栏点 ⚙ 使用完整设置。',
      'ops.diag.title': '复制完整诊断信息',
      'ops.diag.desc': '包含版本、权限、工具档位、截帧指标与设置路径（不含屏幕内容或 Token）。',
      'ops.diag.btn': '复制诊断 JSON',

      // PiP & Quality tab
      'pip.card.title': '悬浮置顶 PiP 行为',
      'pip.card.sub': '独立于侧边栏的原生置顶浮窗；支持跨桌面空间显示、自适应目标横竖比例、单击拖拽与双击放大。',
      'pip.auto.long_desc': '当 Agent 调用桌面工具时自动弹出，并在任务空闲后淡出收起（手动点 ✕ 关闭不会在本次任务反复打扰）。',
      'pip.only_host.title': '仅在 Antigravity 在前台时显示悬浮小窗',
      'pip.only_host.desc': '切换到其他应用时自动隐身不遮挡画面并暂停后台推流，切回 Antigravity 立即恢复（关闭则全局置顶）。',
      'pip.corner.title': '默认停靠角落',
      'pip.corner.desc': '默认锚定在 Antigravity 主内容区对应角落（不遮挡左侧栏）；手动拖动后会记住位置，切换角落立即平滑归位。',
      'pip.corner.top-left': '左上角（推荐）',
      'pip.corner.top-right': '右上角',
      'pip.corner.bottom-left': '左下角',
      'pip.corner.bottom-right': '右下角',
      'pip.size.title': '小窗默认尺寸',
      'pip.size.desc': '默认采用 Codex 紧凑比例并自动贴合目标横竖屏，也可直接拖曳右下角自由缩放并记住尺寸。',
      'pip.size.compact': '紧凑（约 224px）',
      'pip.size.medium': '标准 · Codex 比例（约 276px，推荐）',
      'pip.size.large': '大号（约 360px）',
      'pip.autohide.title': '任务空闲后自动收起',
      'pip.autohide.desc': 'Agent 停止操作达到指定秒数后淡出收起；处于放大浏览状态时不会打断。',
      'pip.autohide.0': '不自动收起（手动关闭）',
      'pip.autohide.5': '5 秒后收起',
      'pip.autohide.8': '8 秒后收起（推荐）',
      'pip.autohide.15': '15 秒后收起',
      'pip.autohide.30': '30 秒后收起',

      'stream.card.title': '实时围观流与画质设置',
      'stream.card.sub': '控制悬浮 PiP、右侧栏与独立大窗的默认帧率、编码格式与分辨率上限（抓拍始终拉取无损 PNG）。',
      'stream.native_gpu.title': 'macOS 原生 60fps 硬件流（ScreenCaptureKit）',
      'stream.native_gpu.desc_checking': '为 Antigravity 开启系统「屏幕录制」权限后，悬浮 PiP 自动启用零拷贝 GPU 30–60fps 丝滑视频流（不开启则自动回退 cua-driver 高速流）。',
      'stream.native_gpu.ready': '已就绪 · 悬浮 PiP 自动启用零拷贝 GPU 硬件直出（支持 30–60 fps 丝滑播放视频）。',
      'stream.native_gpu.fallback': '当前走 cua-driver 高速流（~9 fps）；在系统设置勾选 Antigravity 录屏权限并重启后，立即解锁 30–60 fps 原生 GPU 硬件流。',
      'stream.native_gpu.unsupported': '仅 macOS 支持原生 ScreenCaptureKit GPU 硬件流；当前平台自动使用自适应高速流。',
      'stream.native_gpu.btn': '打开录屏权限设置',
      'stream.native_gpu.opened': '已打开 macOS 屏幕录制设置：勾选 Antigravity 后重启即可解锁 60fps 原生流',
      'stream.fps.title': '默认刷新帧率',
      'stream.fps.desc': 'Auto 默认按最高能力流畅播放，高负载或静止画面自动降档省电；开启 macOS 原生 GPU 流后可达 60 fps。',
      'stream.fps.auto': 'Auto（推荐 · 最高帧率自适应降档）',
      'stream.fps.3': '3 fps（省电）',
      'stream.fps.6': '6 fps（均衡）',
      'stream.fps.10': '10 fps（流畅）',
      'stream.fps.15': '15 fps',
      'stream.fps.30': '30 fps（原生 GPU 丝滑）',
      'stream.fps.60': '60 fps（原生 GPU 极速）',
      'stream.format.title': '实时流图像编码',
      'stream.format.desc': 'JPEG 单帧体积比 PNG 小约 3.5–4.3 倍，画质几乎无损；旧版驱动自动回退 PNG。',
      'stream.format.jpeg': 'JPEG（极速低延迟）',
      'stream.format.png': 'PNG（全流程无损）',
      'stream.quality.title': 'JPEG 压缩质量',
      'stream.quality.desc': '数值越高文字越锐利，推荐 80–88。',
      'stream.compact_dim.title': '侧栏 / 小窗分辨率上限（长边 px）',
      'stream.compact_dim.desc': '紧凑模式下的最大截帧尺寸。',
      'stream.compact_dim.480': '480 px（极省流）',
      'stream.compact_dim.680': '680 px（推荐）',
      'stream.compact_dim.960': '960 px（高清）',
      'stream.compact_dim.1280': '1280 px（超清）',
      'stream.expanded_dim.title': '放大灯箱 / 独立大窗分辨率（长边 px）',
      'stream.expanded_dim.desc': '点击放大或弹出独立大窗时自动升清到此尺寸。',
      'stream.expanded_dim.1280': '1280 px',
      'stream.expanded_dim.1600': '1600 px（推荐 HD）',
      'stream.expanded_dim.1920': '1920 px（Full HD）',
      'stream.expanded_dim.2560': '2560 px（2.5K 原生级）',
      'stream.autofollow.title': '默认开启「自动跟随」',
      'stream.autofollow.desc': '优先自动锁定虚拟屏幕内的窗口，其次跟踪活跃后台窗口。',

      // MCP tab
      'mcp.profile.title': '工具精简档位',
      'mcp.profile.sub': '默认剔除与 Antigravity 内置浏览器冲突的 12 个工具及废弃接口，显著节省上下文 Token。修改后刷新 MCP 列表即可同步。',
      'mcp.profile.minimal.name': '极简省流',
      'mcp.profile.minimal.meta': '16 工具 · -71%',
      'mcp.profile.desktop.name': '桌面精选 (推荐)',
      'mcp.profile.desktop.meta': '33 工具 · -38%',
      'mcp.profile.full.name': '上游全量',
      'mcp.profile.full.meta': '63 工具 · 0%',
      'mcp.budget.summary': '当前启用 {enabled} / {total} 个工具（约 {kb} KB）',
      'mcp.budget.waiting': '当前档位：{profile}（等待连接驱动获取完整工具目录）',
      'mcp.budget.savings': '节省 {pct}% Schema',
      'mcp.overrides.title': '单工具明细与独立开关',
      'mcp.overrides.sub': '每张卡片右侧可直接开关工具，点击卡片主体查看完整功能说明与参数定义（自动写入共享 settings.json）。',
      'mcp.overrides.search': '搜索工具名或说明（如 click / 虚拟屏 / browser）…',
      'mcp.overrides.clear': '清除覆写',
      'mcp.overrides.loading': '正在读取上游工具清单…',
      'mcp.overrides.empty': '未获取到上游工具列表，请确认 cua-driver 已安装并点击右上角「刷新状态」。',
      'mcp.overrides.no_match': '未找到匹配 "{query}" 的工具。',
      'mcp.card.details': '详情 ›',
      'mcp.detail.desc_title': '完整功能说明',
      'mcp.detail.raw_toggle': '查看上游英文原版文档',
      'mcp.detail.params_title': '输入参数（{count}）',
      'mcp.detail.params_empty': '此工具无需传入参数。',
      'mcp.detail.required': '必填',
      'mcp.detail.profile_default_on': '当前档位默认启用',
      'mcp.detail.profile_default_off': '当前档位默认裁剪',
      'mcp.detail.reset_default': '恢复档位默认',
      'mcp.detail.sync_hint': '修改后刷新 MCP 或在概览页点「重载插件」立即生效',
      'mcp.detail.no_desc': '暂无上游说明文档。',
      'perm.card.title': 'macOS 系统权限快速定位',
      'perm.card.sub': '按需直达系统设置对应页面，支持一键注册并定位 App 位置，无需手动逐层翻找。',
      'perm.acc.title': 'CuaDriver · 辅助功能（Accessibility）',
      'perm.acc.desc': '后台点击、输入、读取无障碍控件树与调用菜单栏所必需。',
      'perm.acc.btn': '打开辅助功能设置',
      'perm.scr.title': 'CuaDriver · 屏幕录制（Screen Recording）',
      'perm.scr.desc': '后台窗口截屏、视觉校验与通用预览抓帧所必需。',
      'perm.scr.btn': '打开屏幕录制设置',
      'perm.agy.title': 'Antigravity · 屏幕录制（60 fps 原生 GPU 流）',
      'perm.agy.desc': '解锁悬浮 PiP 60 fps 零拷贝硬件视频流（点右侧按钮自动把 Antigravity 注册进系统列表）。',
      'perm.agy.btn': '解锁 60fps 录屏权限',
      'perm.reveal.cua': '在 Finder 定位 CuaDriver',
      'perm.reveal.agy': '在 Finder 定位 Antigravity',
      'perm.status.granted': '已授权',
      'perm.status.missing': '未授权',
      'perm.status.gpu_ready': '已就绪 · 60fps',
      'perm.status.unknown': '待检测',
      'perm.toast.opened_acc': '已直达 macOS「隐私与安全性 → 辅助功能」',
      'perm.toast.opened_scr': '已直达 macOS「隐私与安全性 → 屏幕与系统音频录制」',
      'perm.toast.opened_agy': '已注册 Antigravity 并打开录屏设置：勾选后重启即可解锁 60fps 原生流',
      'perm.toast.revealed': '已在 Finder 中高亮定位目标应用',
      'perm.non_mac': '当前系统无需 macOS TCC 权限配置。',
      'aux.toast.fps_auto': '刷新率已切换为 Auto 自适应最高帧率',
      'mcp.cat.windows': '窗口与虚拟屏',
      'mcp.cat.observe': '观察与校验',
      'mcp.cat.input': '键鼠与菜单操控',
      'mcp.cat.session': '剪贴板、会话与诊断',
      'mcp.cat.browser': '浏览器（默认裁剪防冲突）',
      'mcp.cat.recording': '录制与回放',
      'mcp.cat.misc': '光标特效与系统配置',

      // Host & Virtual display tab
      'host.lang.title': '界面语言（Language）',
      'host.lang.desc': '同步应用于设置页、右侧实时小窗与悬浮 PiP 浮窗。',
      'host.vdisp.title': 'macOS 虚拟屏幕（agent_display）默认参数',
      'host.vdisp.sub': '在右侧栏一键「虚拟屏」时使用的默认分辨率与名称。',
      'host.vdisp.preset': '默认分辨率预设',
      'host.vdisp.preset_desc': '虚拟屏按 1:1 像素渲染，1280×800 兼顾清晰度与单帧速度。',
      'host.vdisp.preset_1280': '1280 × 800（默认推荐）',
      'host.vdisp.preset_1440': '1440 × 900（MacBook 比例）',
      'host.vdisp.preset_1920': '1920 × 1080（1080p 大屏）',
      'host.vdisp.name': '虚拟显示器名称',
      'host.vdisp.name_desc': '会显示在 macOS「系统设置 → 显示器」中。',
      'host.adv.title': 'Antigravity 宿主集成与高级设置',
      'host.adv.sub': '控制左侧栏原生入口与自定义驱动二进制路径。',
      'host.sidebar.title': '在 Antigravity 左侧栏显示「Computer Use」入口',
      'host.sidebar.desc': '复用本地 CDP 调试端口在左侧栏挂载大屏设置入口（与 Powertools 零冲突；关闭后立刻移除）。',
      'host.auxpane.title': '右侧分屏控制台',
      'host.auxpane.desc': '日常推荐使用悬浮 PiP；如需在对话右侧固定分屏预览或手动挑选窗口，可在此展开。',
      'host.driver_path.title': '自定义 cua-driver 路径（可选）',
      'host.driver_path.desc': '留空则自动探测 ~/.local/bin/cua-driver、%LOCALAPPDATA%\\cua-driver、/Applications/CuaDriver.app 与 PATH。',
      'host.driver_path.placeholder': '留空自动探测',
      'host.reset.title': '恢复全部默认设置',
      'host.reset.path': '配置文件：{path}',
      'host.reset.btn': '恢复默认',

      // Settings toasts
      'toast.load_failed': '加载配置失败: {err}',
      'toast.save_failed': '保存失败: {err}',
      'toast.refreshed': '已刷新驱动与宿主状态',
      'toast.perms_launched': '已启动 Cua Driver 系统权限引导窗口',
      'toast.tele_on': '已开启遥测',
      'toast.tele_off': '已关闭遥测',
      'toast.diag_copied': '已复制诊断 JSON 到剪贴板',
      'toast.copy_failed': '复制失败，请检查剪贴板权限',
      'toast.profile_switched': '已切换为 {profile} 档（刷新 MCP 即可同步工具列表）',
      'toast.overrides_cleared': '已清除全部单工具自定义覆写',
      'toast.sidebar_on': '已开启左侧栏入口',
      'toast.sidebar_off': '已移除左侧栏入口',
      'toast.driver_applied': '已应用自定义驱动路径',
      'toast.reset_done': '已恢复全部默认设置',
      'toast.pip_shown': '已弹出置顶悬浮 PiP 小窗（可拖拽 / 双击放大）',
      'toast.pip_fallback_aux': '原生浮窗不可用，已自动兜底展开右侧分屏控制台',
      'toast.pip_fallback_popout': '原生浮窗不可用，已改为弹出独立高清监控窗口',
      'toast.pip_hidden': '已隐藏悬浮 PiP 小窗',
      'toast.pip_show_failed': '弹出 PiP 失败: {err}',
      'toast.pip_hide_failed': '隐藏 PiP 失败: {err}',
      'toast.auto_pip_on': '已开启自动弹出置顶 PiP',
      'toast.auto_pip_off': '已关闭自动弹出 PiP（仍可手动弹出）',
      'toast.pip_corner_updated': '已更新 PiP 停靠角落',
      'toast.pip_size_updated': '已更新 PiP 小窗尺寸',
      'toast.lang_updated': '界面语言已切换',
      'toast.switched_aux': '已切换回对话并打开右侧栏',
      'toast.aux_unavailable': '当前页面没有右侧小窗，请先进入对话页面',

      // Aux Pane & Standalone Viewer
      'aux.pip_btn': '悬浮 PiP',
      'aux.pip_btn_active': '悬浮中',
      'aux.pip_btn_title': '弹出 / 收起原生置顶悬浮 PiP 小窗',
      'aux.settings_title': '打开设置与诊断页',
      'aux.refresh_title': '点击刷新状态',
      'aux.stage_waiting': '等待可监控的后台窗口…',
      'aux.stage_no_window': '未选择窗口',
      'aux.stage_empty_none': '暂无可监控窗口，请打开目标 App 后刷新',
      'aux.hover_hint': '点击放大 · 悬浮不抢焦点',
      'aux.vdisp_tag': '虚拟屏 #{id}',
      'aux.vdisp_add': '＋ 虚拟屏',
      'aux.vdisp_remove': '收屏 #{id}',
      'aux.vdisp_agent': '虚拟屏 #{id}',
      'aux.stop': '急停',
      'aux.stop_confirm': '确认急停?',
      'aux.standby.title': '悬浮 PiP 待命中',
      'aux.standby.title_active': '悬浮 PiP 运行中',
      'aux.standby.title_split': '实时分屏监控待命中',
      'aux.standby.title_split_active': '正在实时监控',
      'aux.standby.desc': 'Agent 操控应用时会自动弹出置顶浮窗；点击下方任意窗口可在此展开分屏预览。',
      'aux.standby.desc_split': 'Agent 操控应用时会自动在此展开实时画面；点击下方任意窗口也可立即预览或弹出独立大窗。',
      'aux.standby.pop_pip': '弹出悬浮 PiP',
      'aux.standby.hide_pip': '收起悬浮 PiP',
      'aux.popout_btn': '独立大窗 ⤢',
      'aux.popout_btn_short': '大窗',
      'aux.collapse_preview': '收起分屏预览',
      'aux.follow_agent': '自动跟随',
      'aux.windows.title': '后台与桌面窗口',
      'aux.windows.empty': '暂无可监控窗口，请打开目标应用后点右上角刷新。',
      'aux.windows.agent_tag': '操控中',
      'aux.windows.pip_title': '用悬浮 PiP 预览此窗口',
      'aux.windows.popout_title': '在独立高清窗口预览此窗口',
      'aux.pill_standby': '待命',
      'aux.auto_follow_opt': '✦ 自动跟随活跃窗口',
      'aux.auto_follow_app': '✦ 自动跟随 · {app}',
      'aux.no_windows_opt': '暂无可监控窗口',
      'aux.group_vdisp': '虚拟屏幕窗口 (Agent Desktop)',
      'aux.group_normal': '桌面 / 后台窗口',
      'aux.lb_title_default': 'HD 实时预览',
      'aux.lb_popout': '独立大窗 ⤢',
      'aux.lb_foot': '滚轮缩放 · 按住拖拽平移 · 双击重置 · Esc 退出',
      'aux.lb_perf': '{fps} fps · {ms}ms{dedup}',
      'aux.lb_dedup': ' (无变化省流)',
      'aux.viewer_foot': '只读监控模式（不会抢占焦点）',
      'aux.viewer_connecting': '正在连接实时高清画面…',
      'aux.tele_perf': '延迟: {lat} · 省流 {kb}KB',

      'aux.onboard.missing_title': '未检测到 cua-driver 运行时',
      'aux.onboard.missing_desc': '请先在终端安装开源 cua-driver 运行时：',
      'aux.onboard.missing_desc_win': '请先在 PowerShell 中安装开源 cua-driver 运行时：',
      'aux.onboard.perm_title': '需要开启 macOS 系统权限',
      'aux.onboard.perm_desc': '请在系统设置中为 Cua Driver 开启「辅助功能」和「屏幕录制」：',
      'aux.onboard.err_title': '连接 cua-driver 异常',
      'aux.onboard.err_desc': '请检查 cua-driver 服务状态后点击刷新。',
      'aux.toast.cmd_copied': '已复制命令到剪贴板',
      'aux.toast.cmd_manual': '请手动选中命令复制',
      'aux.toast.refreshed': '已刷新窗口与状态',
      'aux.toast.autofollow_on': '已切换为自动跟随活跃窗口',
      'aux.toast.fps_changed': '刷新率已切换为 {fps} fps',
      'aux.toast.pip_on': '已弹出置顶悬浮 PiP 小窗（不抢焦点）',
      'aux.toast.pip_off': '已收起悬浮 PiP 小窗',
      'aux.toast.popout_ok': '已弹出独立高清监控大窗',
      'aux.toast.settings_popout': '已在独立窗口打开设置页',
      'aux.toast.snap_none': '暂无可保存画面',
      'aux.toast.snap_paused': '已下载当前暂停帧 PNG',
      'aux.toast.snap_hd': '已下载无损高清 PNG 抓拍',
      'aux.toast.snap_ok': '已下载当前画面 PNG',
      'aux.toast.vdisp_removed': '已回收虚拟屏 #{id}',
      'aux.toast.vdisp_created': '已创建虚拟屏 #{id} ({w}×{h})',
      'aux.toast.revoked': '已急停并撤销所有活跃 Cua 会话',

      // Floating PiP UI
      'pip.ui.connecting': '连接实时画面…',
      'pip.ui.waiting': '等待 Agent 窗口…',
      'pip.ui.hint_compact': '拖拽 · 双击放大',
      'pip.ui.hint_expanded': '滚轮缩放 · 拖拽平移 · 双击还原 · Esc 收起',
      'pip.ui.stop_confirm': '停?',
      'pip.ui.stopped': '已急停',
      'pip.ui.done': '任务已完成',
      'pip.ui.title_expand': '放大 / 还原小窗',
      'pip.ui.title_pause': '暂停 / 继续',
      'pip.ui.title_stop': '紧急停止所有 Cua 会话',
      'pip.ui.title_close': '隐藏浮窗（不中断任务）',
      'pip.ui.title_resize': '拖拽缩放小窗大小',
      'pip.ui.tip_expand': '放大',
      'pip.ui.tip_restore': '还原',
      'pip.ui.tip_pause': '暂停',
      'pip.ui.tip_resume': '继续',
      'pip.ui.tip_stop': '急停',
      'pip.ui.tip_stop_confirm': '再点确认',
      'pip.ui.tip_close': '隐藏',
      'pip.ui.unlock_gpu': '解锁 60fps',
      'pip.ui.unlock_gpu_title': '开启 macOS 屏幕录制权限即可解锁 60 fps 原生 GPU 画面',

      'pip.act.launch_app': '正在启动应用',
      'pip.act.get_window_state': '正在读取界面',
      'pip.act.run_steps': '正在批量操作',
      'pip.act.run_script': '正在执行脚本',
      'pip.act.click': '正在点击',
      'pip.act.double_click': '正在双击',
      'pip.act.right_click': '正在右键',
      'pip.act.drag': '正在拖拽',
      'pip.act.type_text': '正在输入文本',
      'pip.act.press_key': '正在按键',
      'pip.act.hotkey': '正在执行快捷键',
      'pip.act.set_value': '正在设置控件值',
      'pip.act.scroll': '正在滚动',
      'pip.act.invoke_menu': '正在调用菜单',
      'pip.act.set_window_frame': '正在调整窗口',
      'pip.act.agent_display': '正在操作虚拟屏',
      'pip.act.verify_state': '正在校验状态',
      'pip.act.session_active': '正在后台操控',
      'pip.act.fallback': '正在执行 {tool}',
    },

    en: {
      // Common
      'common.save_badge': 'Saved',
      'common.refresh': 'Refresh',
      'common.close': 'Close',
      'common.back_to_chat': 'Back to Chat',
      'common.hide': 'Hide',
      'common.copy': 'Copy',
      'common.apply': 'Apply',
      'common.reset': 'Reset',
      'common.enabled': 'On',
      'common.disabled': 'Off',
      'common.custom_on': '+Custom',
      'common.custom_off': '−Blocked',
      'common.unknown': 'Unknown',
      'common.detecting': 'Checking…',
      'common.lang_auto': 'Auto',
      'common.lang_zh': '中文',
      'common.lang_en': 'EN',

      // Settings nav & titles
      'settings.page_title': 'AGY Computer Use · Settings',
      'settings.nav.overview': 'Overview',
      'settings.nav.preview': 'Floating PiP & Stream',
      'settings.nav.mcp': 'MCP Tools',
      'settings.nav.host': 'Display & Host',
      'settings.nav.pop_pip': 'Pop Out PiP',
      'settings.nav.open_aux': 'Open Side Pane',
      'settings.nav.close_title': 'Return to chat (Esc)',

      'settings.tab.overview.title': 'Overview & Diagnostics',
      'settings.tab.overview.desc': 'Monitor local driver health, system permissions, and live capture performance.',
      'settings.tab.preview.title': 'Floating PiP & Stream Quality',
      'settings.tab.preview.desc': 'Configure Codex-style always-on-top PiP behavior, frame rate, encoding, and resolution.',
      'settings.tab.mcp.title': 'MCP Tool Profiles',
      'settings.tab.mcp.desc': 'Trim desktop tools exposed to Antigravity to prevent browser conflicts and save schema tokens.',
      'settings.tab.host.title': 'Virtual Display & Host',
      'settings.tab.host.desc': 'Manage UI language, macOS virtual display defaults, left-sidebar entry, and custom driver path.',

      // KPIs
      'kpi.driver': 'Driver Engine',
      'kpi.driver_missing': 'Not Installed',
      'kpi.driver_installed': 'Installed',
      'kpi.driver_not_found': 'cua-driver not found',
      'kpi.perms': 'Permissions',
      'kpi.perms_not_needed': 'Not Required',
      'kpi.perms_ready': 'All Ready',
      'kpi.perms_missing': 'Action Needed',
      'kpi.perms_sub': 'AX: {acc} · Screen: {scr}',
      'kpi.perms_on': 'On',
      'kpi.perms_off': 'Off',
      'kpi.perms_unconnected': 'Driver offline',
      'kpi.profile': 'MCP Profile',
      'kpi.profile_sub': '{enabled} / {total} tools active',
      'kpi.perf': 'Stream Latency',
      'kpi.perf_idle': 'Standby',
      'kpi.perf_sub': '304: {kb} KB · {hits} merged',

      // Overview PiP hero card
      'pip.hero.title': 'Always-on-Top Floating PiP',
      'pip.hero.sub': 'Automatically pops a frameless floating preview in the corner while the agent controls desktop apps — zero focus stealing, no Dock icon, hover-only controls.',
      'pip.hero.test': 'Pop Out PiP',
      'pip.hero.hide': 'Hide',
      'pip.auto.title': 'Auto-popup floating PiP on desktop actions',
      'pip.auto.desc_default': 'On by default · Native macOS non-activating panel (drag, double-click zoom, idle auto-hide).',
      'pip.status.unsupported': 'Non-macOS platform: automatically falls back to the Right Split Console when an agent runs (with zoom & pop-out viewer).',
      'pip.status.error': 'Native PiP error: {err}',
      'pip.status.visible': 'Floating now',
      'pip.status.standby': 'Standby (pops automatically on GUI tool calls)',
      'pip.status.detail': '{state} · {corner} · {autohide}',
      'pip.status.autohide_sec': 'Auto-hide after {sec}s',
      'pip.status.autohide_manual': 'Manual close',

      // Overview ops card
      'ops.title': 'Telemetry & Quick Operations',
      'ops.sub': 'Hot-reload the plugin runtime, manage anonymous telemetry, and copy diagnostics.',
      'about.title': 'About',
      'about.repo_tip': 'View AGY Computer Use on GitHub',
      'about.auto_check.title': 'Automatically check for updates',
      'about.auto_check.desc': 'Checks GitHub every 12 hours and shows a "New" badge next to the left-sidebar entry when available.',
      'about.auto_install.title': 'Auto-install updates when idle',
      'about.auto_install.desc': 'Off by default. Verifies and hot-installs same-major updates when all desktop tasks are idle and clean, without restarting.',
      'ops.update.title': 'Plugin Version & Auto-Update',
      'ops.update.idle': 'Check GitHub for newer releases; Antigravity refreshes automatically after updating.',
      'ops.update.checking': 'Checking GitHub for updates…',
      'ops.update.check': 'Check Updates',
      'ops.update.apply': 'Update & Refresh',
      'ops.update.updating': 'Updating…',
      'ops.update.badge': 'Update v{ver}',
      'ops.update.latest': 'v{cur} is up to date{sha}',
      'ops.update.available': 'Update available: v{latest} (current v{cur}){msg} · Auto-refreshes Antigravity',
      'ops.update.available_dirty': 'Update v{latest} available (current v{cur}), but local git working tree has uncommitted changes.',
      'ops.update.failed': 'Update check failed: {err}',
      'ops.update.applied_refresh': 'Updated to v{ver} — refreshing Antigravity…',
      'ops.update.applied_manual': 'Updated to v{ver} — reload or restart Antigravity to finish.',
      'ops.reload.title': 'Reload Plugin',
      'ops.reload.desc': 'Restart the Sidecar, reset driver & floating PiP state, and automatically refresh Antigravity.',
      'ops.reload.btn': 'Reload Plugin',
      'ops.reload.busy': 'Reloading…',
      'ops.reload.ok_refresh': 'Reloading plugin and refreshing Antigravity…',
      'ops.reload.ok_manual': 'Sidecar is restarting — reload Antigravity manually if needed.',
      'ops.reload.failed': 'Failed to reload plugin: {err}',
      'ops.perm.title': 'macOS Accessibility & Screen Recording',
      'ops.perm.desc': 'Launch the guided grant window to bind permissions cleanly to CuaDriver.app.',
      'ops.perm.btn': 'Grant Permissions',
      'ops.tele.title': 'cua-driver Anonymous Telemetry',
      'ops.tele.desc': 'Contains only an anonymous install ID and call counts (no screen content); toggle anytime.',
      'ops.tele.on': 'Status: Enabled (anonymous counts only)',
      'ops.tele.off': 'Status: Disabled',
      'ops.cdp.title': 'Left-Sidebar Host Mount',
      'ops.cdp.disabled': 'Disabled',
      'ops.cdp.disabled_desc': 'Disabled in Display & Host settings.',
      'ops.cdp.mounted': 'Mounted :{port}',
      'ops.cdp.mounted_desc': 'Mounted in Antigravity left sidebar via local CDP port {port} (coexists with Powertools).',
      'ops.cdp.no_port': 'No Debug Port',
      'ops.cdp.no_port_desc': 'Antigravity is not running with --remote-debugging-port; you can still click ⚙ in the right pane.',
      'ops.diag.title': 'Copy Full Diagnostics JSON',
      'ops.diag.desc': 'Includes versions, permissions, profile summary, and capture metrics (no pixels or tokens).',
      'ops.diag.btn': 'Copy JSON',

      // PiP & Quality tab
      'pip.card.title': 'Floating PiP Behavior',
      'pip.card.sub': 'Native macOS floating window across all Spaces; adapts to target aspect ratio with drag & animated expand.',
      'pip.auto.long_desc': 'Pops up automatically on agent desktop calls and fades out when idle (closing with ✕ suppresses re-popping for the current run).',
      'pip.only_host.title': 'Only show PiP while Antigravity is active',
      'pip.only_host.desc': 'Automatically hides and pauses streaming when you switch to other apps, then reappears when returning to Antigravity.',
      'pip.corner.title': 'Default Anchor Corner',
      'pip.corner.desc': 'Anchors inside Antigravity\'s main content area (clear of the left sidebar); remembers dragged position until you change corners.',
      'pip.corner.top-left': 'Top Left (Recommended)',
      'pip.corner.top-right': 'Top Right',
      'pip.corner.bottom-left': 'Bottom Left',
      'pip.corner.bottom-right': 'Bottom Right',
      'pip.size.title': 'Default PiP Size',
      'pip.size.desc': 'Uses a compact Codex-like card size by default; drag the bottom-right corner anytime to resize freely.',
      'pip.size.compact': 'Compact (~224px)',
      'pip.size.medium': 'Medium · Codex size (~276px, Recommended)',
      'pip.size.large': 'Large (~360px)',
      'pip.autohide.title': 'Auto-Hide After Idle',
      'pip.autohide.desc': 'Fades out once the agent stops interacting; never interrupts while expanded.',
      'pip.autohide.0': 'Never auto-hide (manual)',
      'pip.autohide.5': 'After 5 seconds',
      'pip.autohide.8': 'After 8 seconds (Recommended)',
      'pip.autohide.15': 'After 15 seconds',
      'pip.autohide.30': 'After 30 seconds',

      'stream.card.title': 'Live Stream & Image Quality',
      'stream.card.sub': 'Controls default FPS, image encoding, and resolution caps for PiP, Side Pane, and HD Pop-out (snapshots always capture lossless PNG).',
      'stream.native_gpu.title': 'macOS Native 60fps GPU Stream (ScreenCaptureKit)',
      'stream.native_gpu.desc_checking': 'Enable Screen Recording for Antigravity in macOS System Settings to unlock zero-copy 30–60fps GPU playback in Floating PiP (falls back cleanly to fast cua-driver stream otherwise).',
      'stream.native_gpu.ready': 'Ready · Floating PiP automatically uses zero-copy ScreenCaptureKit GPU streaming (up to 60 fps).',
      'stream.native_gpu.fallback': 'Using fast cua-driver stream (~9 fps). Toggle Screen Recording ON for Antigravity to unlock native 30–60 fps GPU video.',
      'stream.native_gpu.unsupported': 'Native ScreenCaptureKit GPU streaming is macOS-only; using adaptive fast stream.',
      'stream.native_gpu.btn': 'Open Screen Recording Settings',
      'stream.native_gpu.opened': 'Opened macOS Screen Recording settings — enable Antigravity to unlock 60fps native PiP',
      'stream.fps.title': 'Default Frame Rate',
      'stream.fps.desc': 'Auto starts at maximum smoothness and steps down gracefully under load or idle; reaches 60 fps with macOS native GPU stream.',
      'stream.fps.auto': 'Auto (Recommended · Max FPS & Auto Step-Down)',
      'stream.fps.3': '3 fps (Power saver)',
      'stream.fps.6': '6 fps (Balanced)',
      'stream.fps.10': '10 fps (Smooth)',
      'stream.fps.15': '15 fps',
      'stream.fps.30': '30 fps (Native GPU Smooth)',
      'stream.fps.60': '60 fps (Native GPU Ultra)',
      'stream.format.title': 'Stream Image Encoding',
      'stream.format.desc': 'JPEG is 3.5–4.3× smaller than PNG with virtually identical clarity; older drivers fall back to PNG.',
      'stream.format.jpeg': 'JPEG (Fast & Low Latency)',
      'stream.format.png': 'PNG (Lossless)',
      'stream.quality.title': 'JPEG Quality',
      'stream.quality.desc': 'Higher values render sharper text; 80–88 recommended.',
      'stream.compact_dim.title': 'Compact Resolution Cap (long edge)',
      'stream.compact_dim.desc': 'Max capture dimension in side pane and compact PiP.',
      'stream.compact_dim.480': '480 px (Eco)',
      'stream.compact_dim.680': '680 px (Recommended)',
      'stream.compact_dim.960': '960 px (HD)',
      'stream.compact_dim.1280': '1280 px (Sharp)',
      'stream.expanded_dim.title': 'Expanded / Pop-out Resolution Cap',
      'stream.expanded_dim.desc': 'Automatic HD capture size when zoomed or popped out.',
      'stream.expanded_dim.1280': '1280 px',
      'stream.expanded_dim.1600': '1600 px (Recommended HD)',
      'stream.expanded_dim.1920': '1920 px (Full HD)',
      'stream.expanded_dim.2560': '2560 px (2.5K Native)',
      'stream.autofollow.title': 'Enable Auto-Follow by Default',
      'stream.autofollow.desc': 'Prioritizes windows inside virtual displays, then active background apps.',

      // MCP tab
      'mcp.profile.title': 'Tool Filtering Profile',
      'mcp.profile.sub': 'Strips 12 browser-conflicting tools and deprecated APIs by default to save context tokens. Refresh MCP tools after switching.',
      'mcp.profile.minimal.name': 'Minimal',
      'mcp.profile.minimal.meta': '16 tools · -71%',
      'mcp.profile.desktop.name': 'Desktop (Recommended)',
      'mcp.profile.desktop.meta': '33 tools · -38%',
      'mcp.profile.full.name': 'Full Upstream',
      'mcp.profile.full.meta': '63 tools · 0%',
      'mcp.budget.summary': '{enabled} / {total} tools enabled (~{kb} KB)',
      'mcp.budget.waiting': 'Profile: {profile} (waiting for driver catalog)',
      'mcp.budget.savings': '{pct}% schema saved',
      'mcp.overrides.title': 'Tool Directory & Individual Switches',
      'mcp.overrides.sub': 'Toggle any tool directly via its switch, or click a card to inspect its full documentation and parameters.',
      'mcp.overrides.search': 'Search tool name or description (e.g. click / display / browser)…',
      'mcp.overrides.clear': 'Clear Overrides',
      'mcp.overrides.loading': 'Loading upstream tool catalog…',
      'mcp.overrides.empty': 'Unable to load upstream tools. Verify cua-driver is installed and click Refresh.',
      'mcp.overrides.no_match': 'No tools matching "{query}".',
      'mcp.card.details': 'Details ›',
      'mcp.detail.desc_title': 'Full Documentation',
      'mcp.detail.raw_toggle': 'View Raw Upstream Spec',
      'mcp.detail.params_title': 'Parameters ({count})',
      'mcp.detail.params_empty': 'This tool takes no input parameters.',
      'mcp.detail.required': 'required',
      'mcp.detail.profile_default_on': 'Enabled by active profile',
      'mcp.detail.profile_default_off': 'Filtered by active profile',
      'mcp.detail.reset_default': 'Reset to Profile Default',
      'mcp.detail.sync_hint': 'Refresh MCP or click Reload Plugin in Overview to apply',
      'mcp.detail.no_desc': 'No upstream description available.',
      'perm.card.title': 'macOS Permission Quick-Jump',
      'perm.card.sub': 'Jump directly to each exact System Settings privacy pane or reveal the target app bundle in Finder.',
      'perm.acc.title': 'CuaDriver · Accessibility',
      'perm.acc.desc': 'Required for background clicking, typing, reading AX trees, and native menu invocation.',
      'perm.acc.btn': 'Open Accessibility',
      'perm.scr.title': 'CuaDriver · Screen Recording',
      'perm.scr.desc': 'Required for background window screenshots, visual checks, and fallback live streaming.',
      'perm.scr.btn': 'Open Screen Recording',
      'perm.agy.title': 'Antigravity · Screen Recording (60 fps GPU Stream)',
      'perm.agy.desc': 'Unlocks zero-copy 60 fps native ScreenCaptureKit GPU streaming in Floating PiP.',
      'perm.agy.btn': 'Unlock 60fps Access',
      'perm.reveal.cua': 'Reveal CuaDriver in Finder',
      'perm.reveal.agy': 'Reveal Antigravity in Finder',
      'perm.status.granted': 'Granted',
      'perm.status.missing': 'Missing',
      'perm.status.gpu_ready': 'Ready · 60fps',
      'perm.status.unknown': 'Pending',
      'perm.toast.opened_acc': 'Opened macOS Privacy & Security → Accessibility',
      'perm.toast.opened_scr': 'Opened macOS Privacy & Security → Screen Recording',
      'perm.toast.opened_agy': 'Registered Antigravity and opened Screen Recording — enable & restart for 60fps',
      'perm.toast.revealed': 'Revealed app bundle in Finder',
      'perm.non_mac': 'macOS TCC permissions are not required on this platform.',
      'aux.toast.fps_auto': 'Switched frame rate to Auto adaptive',
      'mcp.cat.windows': 'Windows & Virtual Display',
      'mcp.cat.observe': 'Inspection & Verification',
      'mcp.cat.input': 'Mouse, Keyboard & Menus',
      'mcp.cat.session': 'Clipboard, Sessions & Health',
      'mcp.cat.browser': 'Browser (Filtered by Default)',
      'mcp.cat.recording': 'Recording & Replay',
      'mcp.cat.misc': 'Cursor Effects & System Config',

      // Host & Virtual display tab
      'host.lang.title': 'Interface Language',
      'host.lang.desc': 'Applies live across Settings, Right Side Pane, and Floating PiP.',
      'host.vdisp.title': 'macOS Virtual Display (agent_display) Defaults',
      'host.vdisp.sub': 'Default resolution and display name when creating a virtual screen from the side pane.',
      'host.vdisp.preset': 'Default Resolution',
      'host.vdisp.preset_desc': 'Rendered at 1:1 pixels; 1280×800 balances sharpness and capture speed.',
      'host.vdisp.preset_1280': '1280 × 800 (Recommended)',
      'host.vdisp.preset_1440': '1440 × 900 (MacBook Ratio)',
      'host.vdisp.preset_1920': '1920 × 1080 (1080p)',
      'host.vdisp.name': 'Virtual Display Name',
      'host.vdisp.name_desc': 'Displayed in macOS System Settings → Displays.',
      'host.adv.title': 'Host Integration & Advanced',
      'host.adv.sub': 'Control left-sidebar entry and optional custom driver binary path.',
      'host.sidebar.title': 'Show "Computer Use" in Antigravity Left Sidebar',
      'host.sidebar.desc': 'Mounts this full-width Settings entry via local CDP (coexists cleanly with Powertools; removes immediately when off).',
      'host.auxpane.title': 'Right Split Console',
      'host.auxpane.desc': 'Floating PiP is recommended for daily use; open the right side pane for pinned preview or manual window control.',
      'host.driver_path.title': 'Custom cua-driver Binary Path (Optional)',
      'host.driver_path.desc': 'Leave empty to auto-detect ~/.local/bin/cua-driver, %LOCALAPPDATA%\\cua-driver, /Applications/CuaDriver.app, and PATH.',
      'host.driver_path.placeholder': 'Auto-detect',
      'host.reset.title': 'Reset All Settings to Defaults',
      'host.reset.path': 'Config file: {path}',
      'host.reset.btn': 'Reset Defaults',

      // Settings toasts
      'toast.load_failed': 'Failed to load settings: {err}',
      'toast.save_failed': 'Failed to save: {err}',
      'toast.refreshed': 'Driver & host status refreshed',
      'toast.perms_launched': 'Launched Cua Driver permission guide',
      'toast.tele_on': 'Telemetry enabled',
      'toast.tele_off': 'Telemetry disabled',
      'toast.diag_copied': 'Diagnostics JSON copied',
      'toast.copy_failed': 'Copy failed — check clipboard permissions',
      'toast.profile_switched': 'Switched to "{profile}" profile (refresh MCP to sync)',
      'toast.overrides_cleared': 'Cleared all per-tool overrides',
      'toast.sidebar_on': 'Left-sidebar entry enabled',
      'toast.sidebar_off': 'Left-sidebar entry removed',
      'toast.driver_applied': 'Custom driver path applied',
      'toast.reset_done': 'Restored default settings',
      'toast.pip_shown': 'Floating PiP opened (drag to move / double-click to expand)',
      'toast.pip_fallback_aux': 'Native PiP unavailable — opened Right Split Console instead',
      'toast.pip_fallback_popout': 'Native PiP unavailable — opened standalone HD viewer window',
      'toast.pip_hidden': 'Floating PiP hidden',
      'toast.pip_show_failed': 'Failed to open PiP: {err}',
      'toast.pip_hide_failed': 'Failed to hide PiP: {err}',
      'toast.auto_pip_on': 'Auto-popup PiP enabled',
      'toast.auto_pip_off': 'Auto-popup PiP disabled (manual toggle still works)',
      'toast.pip_corner_updated': 'PiP corner updated',
      'toast.pip_size_updated': 'PiP size updated',
      'toast.lang_updated': 'Language updated',
      'toast.switched_aux': 'Returned to chat and opened side pane',
      'toast.aux_unavailable': 'Right side pane is only available inside a conversation',

      // Aux Pane & Standalone Viewer
      'aux.pip_btn': 'Float PiP',
      'aux.pip_btn_active': 'Floating',
      'aux.pip_btn_title': 'Toggle native always-on-top floating PiP',
      'aux.settings_title': 'Open Settings & Diagnostics',
      'aux.refresh_title': 'Click to refresh',
      'aux.stage_waiting': 'Waiting for a monitorable window…',
      'aux.stage_no_window': 'No window selected',
      'aux.stage_empty_none': 'No visible windows yet — open an app and refresh',
      'aux.hover_hint': 'Click to zoom · Zero focus steal',
      'aux.vdisp_tag': 'VDisplay #{id}',
      'aux.vdisp_add': '+ Display',
      'aux.vdisp_remove': 'Remove #{id}',
      'aux.vdisp_agent': 'Display #{id}',
      'aux.stop': 'Stop',
      'aux.stop_confirm': 'Confirm?',
      'aux.standby.title': 'Floating PiP Standing By',
      'aux.standby.title_active': 'Floating PiP Active',
      'aux.standby.title_split': 'Live Split Monitor Ready',
      'aux.standby.title_split_active': 'Live Monitoring Active',
      'aux.standby.desc': 'Pops up automatically when an agent drives desktop apps; click any window below to preview side-by-side.',
      'aux.standby.desc_split': 'Automatically expands live preview here when an agent runs; click any window below to preview or pop out.',
      'aux.standby.pop_pip': 'Open Floating PiP',
      'aux.standby.hide_pip': 'Hide Floating PiP',
      'aux.popout_btn': 'Pop Out ⤢',
      'aux.popout_btn_short': 'Pop',
      'aux.collapse_preview': 'Collapse inline preview',
      'aux.follow_agent': 'Auto-follow',
      'aux.windows.title': 'Monitorable Windows',
      'aux.windows.empty': 'No visible windows yet — open an app and click refresh.',
      'aux.windows.agent_tag': 'Active',
      'aux.windows.pip_title': 'Preview this window in Floating PiP',
      'aux.windows.popout_title': 'Open this window in standalone HD viewer',
      'aux.pill_standby': 'READY',
      'aux.auto_follow_opt': '✦ Auto-follow active window',
      'aux.auto_follow_app': '✦ Auto-follow · {app}',
      'aux.no_windows_opt': 'No windows available',
      'aux.group_vdisp': 'Virtual Display (Agent Desktop)',
      'aux.group_normal': 'Desktop / Background Windows',
      'aux.lb_title_default': 'HD Live Preview',
      'aux.lb_popout': 'Pop Out ⤢',
      'aux.lb_foot': 'Scroll to zoom · Drag to pan · Double-click to reset · Esc to close',
      'aux.lb_perf': '{fps} fps · {ms}ms{dedup}',
      'aux.lb_dedup': ' (304 unchanged)',
      'aux.viewer_foot': 'Read-only live monitor (never steals focus)',
      'aux.viewer_connecting': 'Connecting to HD live stream…',
      'aux.tele_perf': 'Latency: {lat} · Saved {kb}KB',

      'aux.onboard.missing_title': 'cua-driver runtime not found',
      'aux.onboard.missing_desc': 'Install open-source cua-driver in your terminal first:',
      'aux.onboard.missing_desc_win': 'Install open-source cua-driver in PowerShell first:',
      'aux.onboard.perm_title': 'macOS permissions required',
      'aux.onboard.perm_desc': 'Grant Accessibility and Screen Recording to Cua Driver:',
      'aux.onboard.err_title': 'Unable to connect to cua-driver',
      'aux.onboard.err_desc': 'Check cua-driver daemon status and click refresh.',
      'aux.toast.cmd_copied': 'Command copied to clipboard',
      'aux.toast.cmd_manual': 'Select and copy the command manually',
      'aux.toast.refreshed': 'Windows & status refreshed',
      'aux.toast.autofollow_on': 'Switched to auto-follow active window',
      'aux.toast.fps_changed': 'Frame rate set to {fps} fps',
      'aux.toast.pip_on': 'Floating PiP opened (non-activating)',
      'aux.toast.pip_off': 'Floating PiP hidden',
      'aux.toast.popout_ok': 'Opened standalone HD monitor',
      'aux.toast.settings_popout': 'Opened Settings in a standalone window',
      'aux.toast.snap_none': 'No frame available to save',
      'aux.toast.snap_paused': 'Saved paused frame PNG',
      'aux.toast.snap_hd': 'Saved lossless HD PNG snapshot',
      'aux.toast.snap_ok': 'Saved PNG snapshot',
      'aux.toast.vdisp_removed': 'Removed virtual display #{id}',
      'aux.toast.vdisp_created': 'Created virtual display #{id} ({w}×{h})',
      'aux.toast.revoked': 'Stopped and revoked all active Cua sessions',

      // Floating PiP UI
      'pip.ui.connecting': 'Connecting live view…',
      'pip.ui.waiting': 'Waiting for agent window…',
      'pip.ui.hint_compact': 'Drag · Dbl-click',
      'pip.ui.hint_expanded': 'Scroll zoom · Drag pan · Dbl-click restore · Esc',
      'pip.ui.stop_confirm': 'Stop?',
      'pip.ui.stopped': 'Stopped',
      'pip.ui.done': 'Task finished',
      'pip.ui.title_expand': 'Expand / Restore PiP',
      'pip.ui.title_pause': 'Pause / Resume',
      'pip.ui.title_stop': 'Emergency stop all Cua sessions',
      'pip.ui.title_close': 'Hide PiP (keeps task running)',
      'pip.ui.title_resize': 'Drag corner to resize PiP',
      'pip.ui.tip_expand': 'Expand',
      'pip.ui.tip_restore': 'Restore',
      'pip.ui.tip_pause': 'Pause',
      'pip.ui.tip_resume': 'Resume',
      'pip.ui.tip_stop': 'Stop',
      'pip.ui.tip_stop_confirm': 'Confirm',
      'pip.ui.tip_close': 'Hide',
      'pip.ui.unlock_gpu': 'Unlock 60fps',
      'pip.ui.unlock_gpu_title': 'Enable macOS Screen Recording for Antigravity to unlock 60 fps GPU stream',

      'pip.act.launch_app': 'Launching app',
      'pip.act.get_window_state': 'Reading UI',
      'pip.act.run_steps': 'Running steps',
      'pip.act.run_script': 'Running script',
      'pip.act.click': 'Clicking',
      'pip.act.double_click': 'Double-clicking',
      'pip.act.right_click': 'Right-clicking',
      'pip.act.drag': 'Dragging',
      'pip.act.type_text': 'Typing text',
      'pip.act.press_key': 'Pressing key',
      'pip.act.hotkey': 'Running shortcut',
      'pip.act.set_value': 'Setting value',
      'pip.act.scroll': 'Scrolling',
      'pip.act.invoke_menu': 'Opening menu',
      'pip.act.set_window_frame': 'Moving window',
      'pip.act.agent_display': 'Managing virtual display',
      'pip.act.verify_state': 'Verifying state',
      'pip.act.session_active': 'Operating in background',
      'pip.act.fallback': 'Running {tool}',
    },
  };

  let currentPref = 'auto';
  let hostLangHint = '';
  let activeLang = 'zh-CN';
  const listeners = new Set();

  function detectSystemLang() {
    try {
      if (hostLangHint) {
        return /^zh\b/i.test(hostLangHint) ? 'zh-CN' : 'en';
      }
      const qsLang = new URLSearchParams(window.location.search).get('lang');
      const raw = qsLang || navigator.language || 'en';
      return /^zh\b/i.test(raw) ? 'zh-CN' : 'en';
    } catch {
      return 'zh-CN';
    }
  }

  function resolveLang(pref) {
    if (pref === 'zh-CN' || pref === 'en') return pref;
    return detectSystemLang();
  }

  function interpolate(str, vars) {
    if (!vars || typeof str !== 'string') return str;
    return str.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  }

  function t(key, vars) {
    const table = DICT[activeLang] || DICT['zh-CN'];
    const raw = table[key] ?? DICT['zh-CN'][key] ?? key;
    return interpolate(raw, vars);
  }

  function applyDom(root = document) {
    if (!root) return;
    document.documentElement.lang = activeLang;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key));
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key));
    });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria');
      if (key) el.setAttribute('aria-label', t(key));
    });
  }

  function notifyListeners() {
    listeners.forEach((fn) => {
      try {
        fn(activeLang, currentPref);
      } catch {
        // Ignore subscriber errors.
      }
    });
  }

  function setLang(pref) {
    const nextPref = pref === 'zh-CN' || pref === 'en' ? pref : 'auto';
    const nextLang = resolveLang(nextPref);
    const changed = nextPref !== currentPref || nextLang !== activeLang;
    currentPref = nextPref;
    activeLang = nextLang;
    applyDom();
    if (changed) notifyListeners();
    return activeLang;
  }

  function setHostLang(lang) {
    const nextHint = typeof lang === 'string' ? lang.trim() : '';
    if (nextHint === hostLangHint) return activeLang;
    hostLangHint = nextHint;
    if (currentPref === 'auto') {
      const nextLang = resolveLang('auto');
      if (nextLang !== activeLang) {
        activeLang = nextLang;
        applyDom();
        notifyListeners();
      }
    }
    return activeLang;
  }

  function getZhDocs() {
    return window.AgyCuToolDocsZh || { tools: {}, params: {} };
  }

  function toolSummary(name, upstreamSummary = '') {
    const zh = getZhDocs().tools[name];
    if (activeLang === 'zh-CN' && zh?.summary) {
      return zh.summary;
    }
    return String(upstreamSummary || '').trim() || zh?.summary || '';
  }

  function toolDescription(name, upstreamDesc = '') {
    const zh = getZhDocs().tools[name];
    if (activeLang === 'zh-CN' && zh?.description) {
      return zh.description;
    }
    return String(upstreamDesc || '').trim() || zh?.description || '';
  }

  function toolParamDesc(paramName, upstreamDesc = '') {
    const zhParams = getZhDocs().params || {};
    if (activeLang === 'zh-CN' && zhParams[paramName]) {
      return zhParams[paramName];
    }
    return String(upstreamDesc || '').trim() || zhParams[paramName] || '';
  }

  function formatActionLabel(tool, app, ended) {
    if (ended) return t('pip.ui.done');
    if (!tool) return '';
    const key = `pip.act.${tool}`;
    const table = DICT[activeLang] || DICT['zh-CN'];
    const verb = table[key] ? t(key) : t('pip.act.fallback', { tool });
    return app ? `${verb} · ${app}` : verb;
  }

  function onChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  // Receive instant host language pushes from Antigravity Hub script (e.g. when toggled in Powertools).
  window.addEventListener('message', (ev) => {
    if (ev.data && ev.data.type === 'agy-cu-host-lang' && typeof ev.data.lang === 'string') {
      setHostLang(ev.data.lang);
    }
  });

  // Initialize from URL ?lang= or server-injected boot payload immediately to prevent language flash.
  const qsLangInit = new URLSearchParams(window.location.search).get('lang') || '';
  hostLangHint = String(qsLangInit || window.__AGY_CU_BOOT__?.hostLanguage || '').trim();
  const bootPref = window.__AGY_CU_BOOT__?.language || 'auto';
  currentPref = bootPref === 'zh-CN' || bootPref === 'en' ? bootPref : 'auto';
  activeLang = resolveLang(currentPref);
  document.documentElement.lang = activeLang;

  window.AgyCuI18n = {
    t,
    setLang,
    setHostLang,
    applyDom,
    resolveLang,
    formatActionLabel,
    toolSummary,
    toolDescription,
    toolParamDesc,
    onChange,
    get lang() {
      return activeLang;
    },
    get pref() {
      return currentPref;
    },
  };
})();
