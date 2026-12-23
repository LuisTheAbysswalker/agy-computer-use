// Complete Simplified Chinese documentation for upstream cua-driver MCP tools (legacy + 0.77+ packed) and parameters (`src/sidecar/ui/tool-docs-zh.js`).
// Loaded alongside i18n.js in Settings so both 2-column summary cards and the Tool Detail Modal are 100% localized.
(function () {
  const TOOL_DOCS_ZH = {
    list_apps: {
      summary: '列出本机正在运行及已安装的桌面应用及其 PID、Bundle ID 与窗口状态。',
      description:
        '枚举 macOS 上当前正在运行和已安装但未启动的桌面应用，返回每个应用的名称、Bundle ID、启动路径（launch_path）、PID 以及是否处于运行/前后台状态。常用于确定 launch_app 所需的精确 bundle_id，避免按本地化应用名猜测。',
    },
    list_windows: {
      summary: '列出 WindowServer 管理的全部顶层窗口（含后台、最小化与跨桌面空间窗口）。',
      description:
        '枚举系统顶层窗口（包含后台、最小化、隐藏或位于其他桌面空间/虚拟屏的窗口），返回每个窗口的 window_id、pid、app_name、标题、坐标尺寸（bounds）、层级（layer/z_index）及所在空间信息。建议传入 app 或 pid 进行过滤，跳过系统自带的 window_sharing_indicator 共享指示条窗口，再把结果传给 get_window_state。',
    },
    get_window_state: {
      summary: '抓取目标窗口的无障碍控件树（生成 element_token）与可选窗口截图。',
      description:
        '对指定窗口执行快照读取，默认同时返回紧凑 Markdown 格式的无障碍控件树（每行 [N] 对应 element_token `<snapshot_id>:N`）和窗口截图。推荐先用 query 关键字过滤或设 include_screenshot: false 节省延迟与 Token；操作后复检强烈建议使用 since: "latest" 增量差量读取。实时预览侧栏则通过 display_only: true 与 include_accessibility_tree: false 实现零干扰取帧，不会使已有 element_token 失效。',
    },
    verify_state: {
      summary: '对指定窗口执行确定性条件断言校验，支持多帧稳定采样确认结果。',
      description:
        '在有界超时时间内对单个目标窗口验证一组结构化断言（expect，例如文本出现、控件属性变化或状态稳定），支持配置 stable_samples 连续稳定采样次数，确保在动画或异步渲染完成后才确认操作真正生效，避免仅凭点击成功就误判结果。',
    },
    annotate_screen: {
      summary: '在桌面或目标窗口绘制穿透式高亮框、箭头、脉冲圆点与步骤气泡（只指路不代点）。',
      description:
        '由 AGY Sidecar 提供的本地合成人机协同工具：在 macOS 原生鼠标穿透透明覆盖层（或跨平台预览叠层）上展示高亮矩形框、指向箭头、脉冲圆点与圆角文字步骤气泡，支持自动淡出与按 Esc 一键清场，非常适合「指给我看 / 告诉我点哪里」的教学引导场景。',
    },
    wait_for_user_step: {
      summary: '分步交互教学等待：展示单行引导步骤胶囊，支持用户手动推进或自动检测窗口变化后继续。',
      description:
        '由 AGY Sidecar 提供的本地合成交互式教学工具：配合 annotate_screen 在悬浮 PiP 与右侧控制台顶部渲染单行步骤引导胶囊（Step X/Y · 下一步 / 跳过 / 取消），并在不额外截屏、不消耗外部模型额度的前提下轻量轮询目标窗口无障碍树修订号与标题变化自动推进；支持 5–120 秒超时与任务取消即时清理。',
    },
    launch_app: {
      summary: '纯后台静默启动指定桌面应用（绝不抢占当前键鼠焦点），并直接返回其窗口列表。',
      description:
        '在后台静默启动 macOS 应用，目标窗口不会弹到最前端打断用户当前工作。优先传入明确的 bundle_id（如 com.apple.calculator），也支持传入应用名或 .app 绝对路径，并可附带 urls 打开指定网页/目录。并发多会话控制同一单实例应用时可设 creates_new_application_instance: true 强制开启独立进程实例，返回值自带 pid 与 windows 数组，可直接进入后续操作。',
    },
    kill_app: {
      summary: '按 PID 强制终止目标应用进程（高危操作，等同于 kill -9 / taskkill /F）。',
      description:
        '根据传入的 pid 立即强制结束目标进程（macOS/Linux 相当于 kill -9，Windows 相当于 taskkill /F）。不会触发保存确认弹窗，未保存数据将直接丢失；日常关闭窗口建议优先使用 invoke_menu 调用应用自身退出菜单，仅在进程无响应或需清理孤立后台实例时使用。',
    },
    agent_display: {
      summary: '创建、查看或移除 macOS 独立虚拟显示器，实现纯后台无打扰桌面隔离操作。',
      description:
        '在 macOS 上管理专供 Agent 使用的虚拟显示器（支持 create / list / remove）。创建后可将目标应用窗口通过 set_window_frame 移入虚拟屏坐标区域，使整个自动化过程完全脱离主屏幕、零视觉遮挡，并可通过右侧实时控制台或悬浮 PiP 随时围观。任务结束后请务必移除所建虚拟屏。',
    },
    bring_to_front: {
      summary: '将指定应用或窗口前置激活到屏幕最前端（会切换当前焦点）。',
      description:
        '持续激活指定 pid 或 window_id 对应的应用并将其窗口拉到桌面最前端。由于该操作会抢占用户当前键鼠焦点，常规后台自动化应尽量避免使用，仅在目标应用不支持后台输入或经用户明确同意切换前台时调用。',
    },
    set_window_frame: {
      summary: '精确设置单个顶层窗口的桌面坐标与宽高（常用于把窗口移入虚拟屏或规整布局）。',
      description:
        '按照 list_windows 汇报的全局桌面坐标系，直接调整指定窗口的左上角位置 (x, y) 与尺寸 (width, height)。常用于将后台窗口移入 agent_display 创建的虚拟显示器边界内，或在像素操作前将窗口规整到合适分辨率。',
    },
    invoke_menu: {
      summary: '按层级路径直接触发 macOS 应用顶部原生菜单项（无需模拟点击展开菜单）。',
      description:
        '逐层解析并直接调用目标应用的原生菜单栏命令（例如 ["File", "Save"] 或 ["文件", "新建窗口"]）。全程通过系统无障碍接口后台触发，无需移动鼠标或拉起下拉菜单，比快捷键和坐标点击更稳定且不打断当前焦点。',
    },
    click: {
      summary: '通过无障碍 element_token（优先）或窗口像素坐标对目标窗口执行单击操作。',
      description:
        '对目标进程或窗口执行鼠标单击。强烈优先传入 get_window_state 返回的 element_token（通过无障碍动作直达控件，支持后台/最小化/其他空间窗口且完全不移动真实鼠标、不抢焦点）；仅当目标为 Canvas、视频画面或无障碍树缺失的自绘区域时才退回像素坐标 (x, y)。支持左右中键、双击计数、修饰键及 show_alternate_ui 显示悬停控件。',
    },
    double_click: {
      summary: '对指定无障碍控件（element_token）或窗口坐标执行双击操作。',
      description:
        '在目标窗口的指定控件或像素位置执行双击。优先使用 element_token 在后台无焦点干扰地触发；坐标模式需确保窗口可见，适合双击列表项、打开文件或选中词组等场景。',
    },
    right_click: {
      summary: '对指定控件或窗口坐标触发右键点击以唤出上下文菜单。',
      description:
        '向目标控件（element_token）或像素坐标发送右键点击事件。无障碍路径下映射为 AXShowMenu，可在后台尝试唤出上下文菜单并由后续 get_window_state 读取菜单项；也支持搭配 modifier 修饰键使用。',
    },
    drag: {
      summary: '在窗口内执行从起点到终点的按住—拖拽—释放手势（支持滑块、排序与画布平移）。',
      description:
        '在窗口局部截图坐标系下，从 (from_x, from_y) 平滑拖曳至 (to_x, to_y) 并释放，可配置 duration_ms 拖曳耗时、steps 插值步数、鼠标按键及修饰键。适用于调节进度条/滑块、拖拽文件、框选区域或平移画布。',
    },
    type_text: {
      summary: '向指定控件（element_token）或聚焦输入框输入文本内容。',
      description:
        '优先通过无障碍接口（AXSetAttribute / kAXSelectedText）直接把 text 写入目标 element_token 对应输入框，速度快且支持中英文与后台静默输入；当目标控件不支持无障碍写入时可配合 literal 或键盘事件逐字键入，并支持设置 delay_ms 字符间隔。',
    },
    press_key: {
      summary: '向目标窗口发送单个键盘按键（如 Return、Escape、Tab、Space、方向键等）。',
      description:
        '模拟按下并释放单个按键（如 Return、Escape、Tab、Delete、Up/Down/Left/Right 等），支持附带 modifiers 修饰键数组与目标 element_token，常用于确认表单、关闭弹窗或键盘导航。',
    },
    hotkey: {
      summary: '向目标窗口发送组合快捷键（如 Cmd+C、Cmd+L、Cmd+Shift+P 等）。',
      description:
        '同时按下指定 keys 组合键（例如 ["cmd", "l"] 聚焦浏览器地址栏、["cmd", "a"] 全选）。默认以 background 模式尽量向目标窗口后台投递；部分依赖系统级全局热键的应用可按需切至 foreground 模式。',
    },
    set_value: {
      summary: '通过无障碍接口直接写入输入框、滑块或表单控件的值（无须逐字敲击）。',
      description:
        '直接通过 element_token 修改目标控件的底层无障碍值（value），一次性覆盖文本框内容或选定下拉项，避免全选退格和输入法干扰，也不需要把窗口提到前台。',
    },
    scroll: {
      summary: '在目标窗口、控件或指定坐标区域执行上下/左右滚动操作。',
      description:
        '按指定方向（direction：up/down/left/right）和幅度（amount / by）在目标窗口或控件区域内平滑滚动，常用于浏览长网页、消息列表、设置面板或表格内容。',
    },
    clipboard_read: {
      summary: '查看系统剪贴板可用数据类型，并可按需读取当前纯文本内容。',
      description:
        '枚举当前系统剪贴板中包含的数据格式（文本、图片、文件 URL 等）；出于隐私保护，默认不返回明文内容，只有显式传入 include_text: true 时才读取并返回剪贴板纯文本。',
    },
    clipboard_write: {
      summary: '向系统剪贴板写入纯文本、本地图片或文件路径（每次限写一种类型）。',
      description:
        '使用指定内容替换系统剪贴板：可传入 text（纯文本）、image_path（本地图片绝对路径）或 file_path（本地文件绝对路径），三者互斥。常与 Cmd+V 组合用于高速粘贴大段文本或向桌面应用传图。',
    },
    get_screen_size: {
      summary: '查询主显示器的逻辑分辨率（点）与 Retina 缩放倍率（backing scale factor）。',
      description:
        '返回当前主显示器的逻辑宽高（单位：points）以及 HiDPI 缩放比例（如 2.0），用于在需要全屏坐标或计算窗口居中/分屏布局时进行像素与逻辑点换算。',
    },
    get_desktop_state: {
      summary: '截取当前整个桌面的全屏画面快照（适合跨窗口全局观察）。',
      description:
        '捕获整个主显示器的完整桌面截图，支持通过 max_image_dimension 限制长边分辨率或通过 screenshot_out_file 输出到本地文件。日常针对单个应用操作时优先使用更轻量的 get_window_state，仅在需要全局视角或排查弹窗遮挡时调用本工具。',
    },
    get_cursor_position: {
      summary: '查询当前系统鼠标指针所在的屏幕坐标（以左上角为原点，默认档位已裁剪）。',
      description:
        '返回当前真实鼠标光标在全局屏幕坐标系下的 (x, y) 逻辑坐标。由于日常后台操作优先通过无障碍 element_token 完成且无需感知鼠标位置，desktop 与 minimal 档位默认将其裁剪以节省模型上下文。',
    },
    move_cursor: {
      summary: '将鼠标指针或会话代理光标移动到指定坐标（默认档位已裁剪）。',
      description:
        '把真实指针或指定 cursor_id 对应的代理光标移动到窗口或桌面的 (x, y) 位置。仅在演示路径动效或必须触发原生 hover 悬停态时有用，默认 desktop 档位已裁剪以减少 Schema 占用。',
    },
    set_agent_cursor_enabled: {
      summary: '开启或隐藏当前会话在屏幕上显示的 Agent 专属可视化光标叠层（默认已裁剪）。',
      description:
        '控制 cua-driver 守护进程为当前 session 渲染的悬浮可视化代理光标是否显示。属于纯视觉动效开关，默认 desktop 档位已裁剪，需要演示光标轨迹时可单独启用。',
    },
    set_agent_cursor_motion: {
      summary: '调节 Agent 代理光标的轨迹风格、缓动时长与点击光效参数（默认已裁剪）。',
      description:
        '精细配置当前会话代理光标的移动弧线风格（signature_arc / spring_settle / magnetic / comet_swoop 等）、时间曲线、光晕/涟漪/拖尾等视觉特效以及空闲自动隐藏时间。属于视觉美化参数，默认档位已裁剪。',
    },
    set_agent_cursor_theme: {
      summary: '为当前会话切换已安装的 Agent 光标主题与减弱动态效果设置（默认已裁剪）。',
      description:
        '按 theme_id 切换 cua-driver 本地已安装的自定义 Lottie/主题光标外观，并可指定 reduced_motion 模式。属于装饰性配置，默认档位已裁剪。',
    },
    set_agent_cursor_badge: {
      summary: '显示或隐藏 Agent 代理光标下方附带的会话标签文字（默认已裁剪）。',
      description:
        '通过 show_session_label 控制是否在可视化代理光标下方展示当前 session 名称标签。属于视觉细节开关，默认档位已裁剪。',
    },
    get_agent_cursor_state: {
      summary: '读取当前会话代理光标的主题、位置、可见性与动效配置状态（默认已裁剪）。',
      description:
        '查询当前 session 代理光标的全部运行时状态（包括主题 ID、当前坐标、显隐状态、动效参数与标签开关），常用于调试光标外观插件，默认档位已裁剪。',
    },
    check_permissions: {
      summary: '检测 macOS 辅助功能（Accessibility）与屏幕录制（Screen Recording）权限状态。',
      description:
        '查询底层 CuaDriver.app 的 macOS TCC 系统权限状态，返回 accessibility、screen_recording、可选 input_monitoring、secure_event_input_enabled（0.84.1+）以及负责进程归属信息。可选 probe_direct_capture 实测截屏通路，或传 prompt 触发系统授权提示。',
    },
    health_report: {
      summary: '一键输出 cua-driver 运行时端到端健康检查与环境诊断报告。',
      description:
        '单次调用即可汇总守护进程连接状态、系统权限、版本信息、显示器配置与子系统健康度，支持通过 include / skip 筛选诊断项，排查驱动异常时非常高效。',
    },
    get_config: {
      summary: '读取本地 cua-driver 运行时的当前持久化配置项（默认档位已裁剪）。',
      description:
        '返回 cua-driver-rs 守护进程当前的配置快照，包括默认截屏长边上限（max_image_dimension）、无障碍树遍历深度/节点数上限以及光标叠层默认开关等。',
    },
    set_config: {
      summary: '修改本地 cua-driver 运行时配置项，如默认截图分辨率与控件树遍历上限（默认已裁剪）。',
      description:
        '动态更新 cua-driver-rs 的全局运行配置（如 max_image_dimension、get_window_state.max_elements / max_depth、fast_path 及光标外观开关）。通常只需按默认配置运行，避免 Agent 误改全局参数，因此默认档位已裁剪。',
    },
    get_accessibility_tree: {
      summary: '【已废弃】旧版无障碍树读取接口，请改用 get_window_state（默认已裁剪）。',
      description:
        '上游已标记为 DEPRECATED（将在 2026-11-26 后的首个版本彻底移除）。其功能已完全被更紧凑、支持差量读取的 get_window_state 替代，强烈建议保持关闭以节省上下文 Token。',
    },
    zoom: {
      summary: '对窗口内指定矩形区域 (x1,y1)–(x2,y2) 进行高清局部裁剪放大截帧。',
      description:
        '按上一帧截图的像素坐标范围 (x1, y1) 到 (x2, y2) 截取局部高清晰度 JPEG 放大图（四周自动保留 20% 上下文边距），非常适合辨认密集工具栏、极小按钮文字或验证码/图表细节；后续 click 传 from_zoom: true 即可直接按放大图坐标精准点击。',
    },
    page: {
      summary: '【浏览器兼容工具】只读提取浏览器页面文本或查询 DOM（默认已裁剪防冲突）。',
      description:
        '旧版浏览器只读兼容接口，用于读取页面文本或按 CSS 选择器查询 DOM。由于 Antigravity 已内置专门的 /browser 代理与 Chrome DevTools 插件，本工具在 desktop 与 minimal 档位中默认裁剪，避免浏览器工具重复冲突。',
    },
    get_browser_state: {
      summary: '【浏览器工具】通过 CDP 只读检查浏览器标签页 DOM 快照与截图（默认已裁剪）。',
      description:
        '通过浏览器调试协议读取指定 tab_id 的结构化页面快照、查询匹配元素或局部裁剪截图。为防止与 Antigravity 原生 /browser 及 Chrome DevTools MCP 抢占上下文并浪费 Schema Token，默认桌面档位已裁剪；仅在确需让 cua-driver 直接接管独立浏览器时开启。',
    },
    browser_prepare: {
      summary: '【浏览器工具】将 cua-driver 浏览器工具挂载到隔离调试配置文件的浏览器实例（默认已裁剪）。',
      description:
        '为后续 browser_* 系列工具准备并绑定受控浏览器实例（可校验独立 profile 与开启 CDP 调试端口）。默认桌面档位已裁剪，以避免与 Antigravity 内置浏览器能力冲突。',
    },
    browser_navigate: {
      summary: '【浏览器工具】控制已绑定的浏览器标签页跳转至指定 http/https/about 网址（默认已裁剪）。',
      description:
        '将指定 target_id / tab_id 对应的浏览器标签页导航到新的 URL（仅允许 http / https / about 协议）。默认桌面档位已裁剪。',
    },
    browser_motion_policy: {
      summary: '【浏览器工具】为已绑定标签页启用或清除 prefers-reduced-motion 减弱动画模拟（默认已裁剪）。',
      description:
        '通过 CDP 媒体特性模拟控制网页是否启用 prefers-reduced-motion，减少页面动画对截图和点击判定的干扰。默认桌面档位已裁剪。',
    },
    browser_click: {
      summary: '【浏览器工具】在已绑定浏览器标签页内按元素 ref 或视口坐标执行点击（默认已裁剪）。',
      description:
        '针对 browser_prepare 绑定的标签页，通过元素引用 ref 或视口像素坐标 (x, y) 执行页面点击。默认桌面档位已裁剪以防与 Antigravity /browser 重叠。',
    },
    browser_type: {
      summary: '【浏览器工具】通过 CDP Input 域向已绑定浏览器标签页输入或替换文本（默认已裁剪）。',
      description:
        '直接向已绑定浏览器标签页的目标 ref 元素输入文本，支持 replace 覆盖原内容与不同输入模式。默认桌面档位已裁剪。',
    },
    browser_select: {
      summary: '【浏览器工具】直接选中网页原生 <select> 下拉框的指定选项且不弹出菜单（默认已裁剪）。',
      description:
        '按 value 或可见文案 label 直接修改已绑定标签页内原生 HTML <select> 控件的选中项，不会触发原生弹窗以免拉起浏览器窗口。默认桌面档位已裁剪。',
    },
    browser_dialog: {
      summary: '【浏览器工具】查看或处理网页弹出的 alert / confirm / prompt / beforeunload 对话框（默认已裁剪）。',
      description:
        '检查当前标签页是否存在阻塞页面的 JavaScript 原生弹窗，并执行接受（含输入 prompt_text）或取消操作。默认桌面档位已裁剪。',
    },
    browser_set_input_files: {
      summary: '【浏览器工具】通过 CDP 直接为网页 <input type="file"> 控件指定本地上传文件（默认已裁剪）。',
      description:
        '绕过系统文件选择弹窗，直接通过 CDP 将一个或多个明确存在的本地文件绝对路径绑定到页面中的文件上传控件。默认桌面档位已裁剪。',
    },
    browser_download: {
      summary: '【浏览器工具】点击页面下载元素并将下载文件保存到指定授权目录（默认已裁剪）。',
      description:
        '触发指定页面 ref 对应的下载动作，在超时时间内等待下载完成并将文件落盘到明确授权的 destination_root 目录。默认桌面档位已裁剪。',
    },
    browser_pointer: {
      summary: '【浏览器工具】在已绑定标签页内执行悬停、右键、双击、滚轮或拖拽指针操作（默认已裁剪）。',
      description:
        '封装浏览器视口内的复合指针动作（hover / right_click / double_click / scroll / drag），支持按 ref 或像素偏移执行。默认桌面档位已裁剪。',
    },
    start_recording: {
      summary: '为当前会话开启桌面操作轨迹与可选视频录制（默认已裁剪）。',
      description:
        '开始记录当前 session 的每一步操作轨迹、可选无障碍快照与视频画面到指定 output_dir，并支持 redact_values 脱敏输入值，适合生成评测数据集或复盘回放。日常交互无需持续录制，默认已裁剪。',
    },
    stop_recording: {
      summary: '停止当前会话的轨迹/视频录制并刷新落盘输出（默认已裁剪）。',
      description:
        '结束当前 session 正在运行的录制任务并关闭视频/轨迹文件句柄，返回录制产物摘要。默认已裁剪，配合 start_recording 一同按需开启。',
    },
    get_recording_state: {
      summary: '查询当前会话的轨迹录制状态、输出目录与已录步数（默认已裁剪）。',
      description:
        '只读报告当前 session 是否处于录制中、录制产物保存路径以及当前状态，便于确认录制是否正常落盘。默认已裁剪。',
    },
    replay_trajectory: {
      summary: '【已废弃】回放历史录制的桌面操作轨迹（默认已裁剪）。',
      description:
        '上游已标记为 DEPRECATED（将在 2026-11-26 后的首个版本移除），用于顺序回放本地目录中的轨迹记录，建议保持关闭。',
    },
    install_ffmpeg: {
      summary: '【已废弃】旧版自动安装 ffmpeg 辅助工具（默认已裁剪）。',
      description:
        '上游已标记为 DEPRECATED（将在 2026-11-26 后的首个版本移除），建议保持关闭。',
    },
    start_session: {
      summary: '显式创建或复用一个命名的桌面操控生命周期会话（幂等操作）。',
      description:
        '在正式操作前显式初始化一个带公开标签（session）的独立生命周期会话，可顺带设定初始光标主题与动效；也可用于重新激活同名已结束会话。多步任务建议统一传入简短清晰的 session 名以便隔离状态和统一清理。',
    },
    get_session: {
      summary: '读取单个会话的生命周期、光标、录制与空闲状态（不含敏感页面内容）。',
      description:
        '查询指定 session 的只读运行元数据（如活跃时间、空闲时长、是否开启录制与光标状态），返回内容不包含窗口文字或截图，安全轻量。',
    },
    list_sessions: {
      summary: '列出当前传输租约下所有可见的桌面操控会话摘要。',
      description:
        '分页枚举当前 cua-driver 连接下活跃及近期会话的摘要信息（支持 cursor 与 limit 分页），常用于排查遗留后台会话或检查多会话并发状态。',
    },
    end_session: {
      summary: '结束指定桌面操控会话，并一次性清理其光标叠层、录制与临时配置。',
      description:
        '幂等终止指定 session（省略时结束隐式默认会话），自动释放关联的代理光标、停止录制句柄并触发 Sidecar 侧栏与悬浮 PiP 的任务结束收尾逻辑。每次桌面任务完成后都应调用。',
    },
    get_guide: {
      summary: '按主题按需读取 cua-driver 内置的官方操控指南与最佳实践文档。',
      description:
        '从本地驱动二进制中直接读取指定 topic（如 batching、background、permissions 等）的内置操作指南，无需额外安装外部文档或占用全局 Prompt 空间。',
    },
    run_steps: {
      summary: '【推荐】单次调用按顺序批量执行多个桌面操作步骤，遇错即停并支持结束时统一观测。',
      description:
        '执行多步连续 GUI 操作的首选方式：在一次工具调用内按序执行点击、输入、按键、滚动等动作列表（steps），支持步骤间延迟（delay_ms）、统一指定目标窗口（pid / window_id / app）以及在结尾自动附带 observe 观测快照。大幅减少模型来回思考次数并提升执行流畅度。',
    },
    run_script: {
      summary: '在单次调用内运行一段 JavaScript 自动化脚本，支持循环、条件判断与连续读屏操控。',
      description:
        '在 cua-driver 内置沙箱中执行一段 JS 自动化脚本，可编写循环、条件分支、重试等待与多步交互（受 max_calls 与 timeout_ms 有界保护），非常适合重复翻页、表单批量录入或复杂状态机流程。',
    },
    check_for_update: {
      summary: '检查 cua-driver 上游（GitHub stable / nightly 频道）是否有新版本（默认已裁剪）。',
      description:
        '向 GitHub 查询当前所选频道（stable 或 nightly）是否存在更新的 cua-driver 二进制发布包。本插件自带图形化版本更新检查，日常对话无需占用 Agent 工具上下文，默认已裁剪。',
    },
    install_extension: {
      summary: '预览或安装 cua-driver 托管的可选扩展模块（默认已裁剪）。',
      description:
        '按 name 预览或确认安装（confirm: true）由 cua-driver 管理的可选系统扩展组件。属于一次性安装运维命令，默认档位已裁剪以避免 Agent 误触发系统安装。',
    },
    apps: {
      summary: '【极速聚合】列出可见窗口应用（{}）、按 PID 选中目标应用（select）或启动并选中应用（launch）（0.77+ Packed）。',
      description:
        'cua-driver 0.77+ 极速聚合模式的应用入口：空参调用 {} 列出带有可见窗口的应用与 PID；传入 {"select": PID}（正整数）切换后续 computer 操控的目标应用并结束旧视图；传入 {"launch": "应用名"} 启动并选中该应用。配合 computer 即可覆盖绝大多数桌面任务并显著节省上下文 Token。',
    },
    computer: {
      summary: '【极速聚合】对已选应用执行读屏观察、最多 12 步有序批量操控（click/drag/scroll/type/insert/set/key/shortcut/expect）或 stop 结束会话（0.77+）。',
      description:
        'cua-driver 0.77+ 极速聚合模式的核心操控工具：空参 {} 返回窗口截图与带编号控件列表；传入单次视图号 view 与 actions（最多 12 条，支持 click / double_click / right_click / drag / scroll / type / insert / set / key / shortcut / expect）按序执行操作；还支持 window、query、image_only、replay、wait_for、wait_ms 参数，任务结束传 stop: true 结束会话并清理预览。',
    },
    browser: {
      summary: '【极速聚合】统一浏览器协议分发入口，通过 action 与 arguments 调度 12 项浏览器工具（0.77+）。',
      description:
        'cua-driver 0.77+ 极速聚合模式的浏览器分发入口：顶层仅接收必填 action（page / get_browser_state / browser_prepare / browser_navigate / browser_motion_policy / browser_click / browser_type / browser_select / browser_dialog / browser_set_input_files / browser_download / browser_pointer）与可选 arguments 对象。packed 档位默认关闭以避免与 Antigravity 内置浏览器重叠，可在 packed+browser 中启用。',
    },
    recording: {
      summary: '【极速聚合】统一录制分发入口，通过 action 与 arguments 调度录制与回放工具（0.77+，默认裁剪）。',
      description:
        'cua-driver 0.77+ 极速聚合模式的录制分发入口：顶层接收必填 action（start_recording / stop_recording / get_recording_state / replay_trajectory / install_ffmpeg）与可选 arguments 对象。日常交互无需持续录制，packed / packed+browser 档位默认关闭，可按需单独开启。',
    },
    parse_visual_regions: {
      summary: '对已注册的窗口截图运行本地视觉区域解析，提取文字与图标热区坐标（需 cua-perception 扩展）。',
      description:
        '基于指定 capture_id 对应的不可变截图帧，通过可选扩展 cua-perception 运行本地视觉解析，提取模型无关的文字区域与图标热区坐标。适合无障碍树缺失的纯图形或 Canvas 界面，已在 desktop（36 工具）档位默认启用。',
    },
  };

  const PARAM_DOCS_ZH = {
    pid: '目标应用进程 ID（可从 list_windows 或 launch_app 获取）。',
    window_id: '目标顶层窗口唯一 ID（可从 list_windows 获取）。',
    session: '本次任务的公开会话标签名（建议在多步调用中保持一致，便于状态隔离与结束清理）。',
    conversation_id: '当前 Antigravity 对话 ID（用于将悬浮 PiP 精准绑定到本会话，转发给驱动前自动剥离）。',
    app: '按应用名称子串（不区分大小写）或 Bundle ID 过滤目标窗口。',
    on_screen_only: '为 true 时仅返回位于当前桌面空间且在屏幕内的窗口。',
    element_token: '由 get_window_state 返回的控件句柄（格式 `<snapshot_id>:<行号>`），后台点击/输入优先使用。',
    delivery_mode: '投递模式：默认 "background"（纯后台不抢焦点）；仅在必要时升级为 "foreground"（短暂前置后还原）。',
    query: '按关键字过滤无障碍树（不区分大小写，支持 `a|b` 或匹配），大幅缩小返回体积。',
    since: '传入上次读取的 snapshot_id 或 "latest" 开启差量增量读取，仅返回新增/变更/移除行。',
    include_screenshot: '是否附带窗口截图（默认 true；仅需读取控件树时设为 false 可显著提速省 Token）。',
    include_accessibility_tree: '是否遍历无障碍控件树（默认 true；仅需看图或实时预览时设为 false 且不影响已有 token）。',
    display_only: '纯展示取帧标记（默认 false）：配合跳过无障碍树使用时不会覆盖或失效 Agent 的操作快照。',
    max_dimension: '限制返回截图长边的最大像素值（保持宽高比），与全局上限取更小值。',
    max_image_dimension: '单次调用覆盖截图长边上限（像素；传 0 返回原生分辨率）。',
    screenshot_format: '截图编码格式："png"（默认，支持 capture_id）或 "jpeg"（体积小约 4 倍，适合实时预览）。',
    screenshot_quality: 'JPEG 压缩画质（1–95，默认 85，仅在 screenshot_format="jpeg" 时生效）。',
    screenshot_out_file: '将截图直接写入本地文件路径，而非以 base64 内嵌在返回结果中。',
    max_elements: '无障碍树遍历的最大节点数上限（默认 250；配合 query 时用于限制匹配行数）。',
    max_depth: '无障碍树递归遍历的最大深度上限（默认 25）。',
    tree_format: '控件树返回格式："markdown"（默认紧凑文本）、"elements"（结构化数组）或 "both"（两者兼有）。',
    timeout_ms: '本次操作或遍历的墙钟超时时间预算（毫秒）。',
    verbose: '为 true 时额外附带详细说明及完整后台输入能力报告（默认 false 以节省上下文）。',
    full_output: '为 true 时恢复完整旧版输出（同时返回 markdown 与 elements，节点上限 2000，不可与 since 混用）。',
    capture_mode: '【已废弃并忽略】兼容旧参数，目前始终按操作时的寻址方式自动决定无障碍或像素模式。',
    ui_tree_revision: '传入读取快照时的 ui_tree_revision；若期间界面树已变化，操作会在发送输入前被安全拒绝。',
    post_action_wait: '动作后等待策略："default"（最多等待 300ms 观察新窗口/菜单）或 "none"（立即返回）。',
    x: '目标位置的 X 坐标（窗口局部截图像素或桌面全局像素）。',
    y: '目标位置的 Y 坐标（窗口局部截图像素或桌面全局像素）。',
    from_x: '拖拽起点的 X 坐标（窗口局部截图像素）。',
    from_y: '拖拽起点的 Y 坐标（窗口局部截图像素）。',
    to_x: '拖拽终点的 X 坐标（窗口局部截图像素）。',
    to_y: '拖拽终点的 Y 坐标（窗口局部截图像素）。',
    x1: '局部放大裁剪区域左上角 X 坐标。',
    y1: '局部放大裁剪区域左上角 Y 坐标。',
    x2: '局部放大裁剪区域右下角 X 坐标。',
    y2: '局部放大裁剪区域右下角 Y 坐标。',
    button: '鼠标按键："left"（默认左键）、"right"（右键）或 "middle"（中键）。',
    count: '像素点击次数（默认 1；双击传 2）。',
    action: '要执行的具体操作指令或无障碍动作名（如 press / show_menu / create / list / remove 等）。',
    modifier: '点击或拖拽时同时按住的修饰键列表（cmd / shift / option / ctrl）。',
    modifiers: '按键时附带的修饰键列表（cmd / shift / option / ctrl）。',
    key: '要按下的单个按键名称（如 Return、Escape、Tab、Space、Left 等）。',
    keys: '组合快捷键数组（例如 ["cmd", "c"]、["cmd", "shift", "p"]）。',
    text: '要输入或写入剪贴板的文本字符串。',
    value: '要直接写入目标控件的值（字符串、数字或布尔值）。',
    literal: '为 true 时按字面字符逐个键入，不解释特殊转义或组合键。',
    locked_input: '在锁定输入模式下安全投递按键/文本，减少与宿主键盘状态互相干扰。',
    delay_ms: '步骤之间或按键字符之间的间隔延迟（毫秒）。',
    duration_ms: '拖拽手势的总持续时间（毫秒）。',
    steps: '要按顺序批量执行的动作步骤数组（或拖拽插值步数）。',
    observe: '批量步骤执行完毕后自动执行的观测配置（如读取最终控件树或截图）。',
    foreground_fallback: '当后台投递受阻时是否允许自动回退到短暂前台执行。',
    window: '目标窗口标题关键字（用于按标题辅助匹配窗口）。',
    direction: '滚动方向：up（上）、down（下）、left（左）或 right（右）。',
    amount: '单次滚动的步数或像素量。',
    by: '滚动计量单位（如行、页或像素）。',
    path: '应用顶部原生菜单的逐层名称路径数组（如 ["文件", "保存"]）。',
    bundle_id: 'macOS 应用唯一 Bundle 标识符（如 com.google.Chrome），优先于 name 使用。',
    name: '应用显示名称、.app 绝对路径，或虚拟屏/扩展名称。',
    urls: '启动应用时同时传递打开的网址或本地文件/文件夹路径列表。',
    creates_new_application_instance: '为 true 时强制开启新进程实例（open -n），避免多会话共用同一应用窗口冲突。',
    additional_arguments: '启动应用时追加在 --args 之后的额外命令行参数。',
    webkit_inspector_port: '为 Tauri / WebKit 应用开启 WebKit 调试器监听端口。',
    display_id: '目标虚拟显示器的 ID（创建后由 agent_display 返回）。',
    annotations: '要绘制的屏幕标注列表（最多 12 条，每条支持 type: box/arrow/dot/label、坐标与文字标签）。',
    duration_ms: '标注自动淡出时间（毫秒，默认 8000，范围 1000..60000）。',
    instruction: '展示给用户的单步操作指引文案（最多 200 字）。',
    step: '当前所处的分步引导序号（1–20）。',
    total_steps: '本次分步交互教学的总步骤数（1–20）。',
    timeout_sec: '等待用户完成当前步骤的最长秒数（5–120 秒，默认 45 秒）。',
    detect_window_change: '为 true 时每约 1 秒轻量检查目标窗口无障碍树修订号与标题变化并在变化时自动推进（默认 true）。',
    width: '宽度（像素/逻辑点）。',
    height: '高度（像素/逻辑点）。',
    expect: '期望验证的断言条件列表（如某文本出现、控件启用或属性值匹配）。',
    stable_samples: '要求连续满足断言的稳定采样次数（防止界面仍在过渡期时误判通过）。',
    include_text: '是否读取并返回隐私敏感的剪贴板纯文本内容（默认 false）。',
    file_path: '要写入剪贴板的本地文件绝对路径。',
    image_path: '要写入剪贴板的本地图片绝对路径。',
    scope: '坐标作用域："window"（默认，窗口内坐标）或 "desktop"（全局桌面像素坐标）。',
    target: '精确目标描述对象（指定 kind 为 window 或 desktop，及对应 pid/window_id/display_id）。',
    capture_id: '关联的 PNG 截图捕获 ID，用于原子校验像素坐标或执行视觉区域解析。',
    from_zoom: '为 true 时将 (x, y) 按最近一次 zoom 局部放大图的坐标系自动换算回原窗口坐标。',
    debug_image_out: '可选调试输出路径：生成一张在点击位置画有十字准星的校验截图。',
    script: '要在驱动内置沙箱中执行的 JavaScript 自动化脚本源码。',
    max_calls: '脚本运行期间允许调用底层驱动动作的最大次数上限。',
    enabled: '布尔开关：true 启用 / 显示，false 关闭 / 隐藏。',
    cursor_id: '要移动的目标代理光标 ID。',
    style: '代理光标移动轨迹风格（signature_arc / spring_settle / magnetic / comet_swoop / adaptive / classic）。',
    timing: '代理光标移动时长策略（steady / native / fitts / fixed / relaxed / calm / deliberate）。',
    effects: '光标视觉特效开关集合（glow / magnet / ripple / squish / trail）。',
    theme_id: '已安装的代理光标主题标识符。',
    reduced_motion: '减弱动态效果策略："auto"（跟随系统）、"on" 或 "off"。',
    show_session_label: '是否在代理光标下方显示当前会话名称标签。',
    probe_direct_capture: '为 true 时主动试截一帧以实测屏幕录制通道是否真正可用。',
    prompt: '为 true 时若权限缺失则触发 macOS 系统授权弹窗。',
    include: '仅包含指定诊断模块列表。',
    skip: '跳过指定的诊断检查模块。',
    topic: '要阅读的内置指南主题名称（如 batching、background、permissions 等）。',
    confirm: '显式确认执行安装或修改操作（传 false 时仅预览变更不落盘）。',
    options: '视觉区域解析的可选参数对象。',
    tab_id: '目标浏览器标签页 ID。',
    target_id: '目标浏览器调试 Target ID。',
    ref: '浏览器页面快照中的元素引用标识。',
    url: '要导航访问的目标网址（支持 http / https / about）。',
    mode: '执行模式配置项（如媒体特性模拟模式或输入模式）。',
    replace: '为 true 时在输入前先清空并替换目标输入框原有文本。',
    label: '下拉框选项的可见文本标签。',
    dialog_id: '页面当前 JavaScript 弹窗的唯一 ID。',
    prompt_text: '响应 prompt() 弹窗时要填入的文本内容。',
    files: '要绑定到文件上传控件的本地文件绝对路径列表。',
    destination_root: '允许保存浏览器下载文件的根目录绝对路径。',
    delta_x: '水平方向滚动或指针位移量（像素）。',
    delta_y: '垂直方向滚动或指针位移量（像素）。',
    destination_ref: '拖拽目标元素的引用标识。',
    input_route: '浏览器底层输入事件路由方式。',
    allow_launch: '当未发现已运行的目标浏览器时是否允许自动启动新实例。',
    profile: '浏览器隔离用户配置文件名称。',
    strategy: '浏览器附着或启动策略。',
    css_selector: '用于筛选页面元素的 CSS 选择器。',
    attributes: '要提取的 DOM 元素属性名列表。',
    include_snapshot: '是否包含浏览器页面无障碍/DOM 快照。',
    snapshot_format: '浏览器页面快照输出格式。',
    scope_ref: '限定只读取指定子树节点 ref 下的页面结构。',
    continuation: '分页续读游标（用于继续拉取超长页面快照）。',
    screenshot_clip: '浏览器截图的局部裁剪矩形区域。',
    output_dir: '轨迹与视频录制产物的本地保存目录。',
    record_video: '是否在录制轨迹的同时录制视频文件。',
    redact_values: '是否在录制日志中对敏感输入文本自动脱敏。',
    state_timeout_ms: '录制期间抓取单步窗口状态的超时时间（毫秒）。',
    dir: '已保存轨迹文件的本地目录路径。',
    stop_on_error: '回放过程中遇到任意步骤失败时是否立即中止。',
    cursor: '列表分页游标。',
    limit: '单次返回的最大条目数。',
    capture_scope: '【已废弃兼容】会话默认捕获范围，新版请直接在各工具调用参数中指定。',
    cursor_badge: '会话启动时的初始光标标签显示配置。',
    cursor_motion: '会话启动时的初始光标动效配置。',
    cursor_theme: '会话启动时的初始光标主题配置。',
    arc_flow: '轨迹弧线偏移系数（-1 到 1）。',
    arc_size: '轨迹弧度弯曲幅度（0 为直线，默认 0.25）。',
    dwell_after_click_ms: '点击动画结束后的停顿时长（毫秒）。',
    start_handle: '贝塞尔曲线起点控制柄比例（0 到 1）。',
    end_handle: '贝塞尔曲线终点控制柄比例（0 到 1）。',
    glide_duration_ms: '固定时长模式下的光标滑行耗时（毫秒）。',
    idle_hide_ms: '空闲多久后自动隐藏代理光标（毫秒，0 表示永不隐藏）。',
    spring: 'classic 风格的到达弹簧阻尼系数（0.3 到 1）。',
    turn_radius: 'classic 风格轨迹的最小转弯半径（点）。',
    fast_path: '是否启用驱动底层快速路径优化。',
    'get_window_state.max_depth': '全局默认的无障碍树遍历最大深度。',
    'get_window_state.max_elements': '全局默认的无障碍树遍历最大节点数。',
    'cursor.badges': '全局默认是否显示代理光标会话徽章。',
    'cursor.float': '全局默认是否启用代理光标悬浮呼吸动效。',
    'cursor.halo': '全局默认是否显示点击光环效果。',
    'cursor.marks': '全局默认是否保留短暂点击落点标记。',
    'cursor.motion': '全局默认的代理光标动效总配置。',
    'cursor.motion.style': '全局默认的光标轨迹风格。',
    'cursor.motion.timing': '全局默认的光标时长曲线。',
    'cursor.motion.effects.glow': '全局默认的光标速度光晕开关。',
    'cursor.motion.effects.magnet': '全局默认的磁性吸附光效开关。',
    'cursor.motion.effects.ripple': '全局默认的点击水波纹开关。',
    'cursor.motion.effects.squish': '全局默认的点击按压缩放开关。',
    'cursor.motion.effects.trail': '全局默认的光标拖尾开关。',
    select: '要选中供 computer 操控的应用进程 ID（正整数 PID，来自 apps 列表，最小值 1）。',
    launch: '要启动并选中的应用名称（非空字符串，Packed 模式）。',
    view: '配合 actions 使用的单次有效视图编号（integer，由上一次 computer 观察返回）。',
    actions: '按序执行的动作数组（最多 12 项，支持 click / double_click / right_click / drag / scroll / type / insert / set / key / shortcut / expect）。',
    image_only: '为 true 时仅返回窗口截图，不附带无障碍控件编号列表。',
    replay: '为 true 时在当前视图前附带最近有变化的预览帧。',
    wait_for: '等待画面变化（"change"）或窗口变化（"window"），默认等待 1500ms。',
    wait_ms: '动作执行后返回新视图前的最长等待毫秒数（0–3000）。',
    stop: '为 true 时结束当前会话并丢弃预览缓存（同时触发悬浮 PiP 收尾状态）。',
    arguments: '传给所选 action 子工具的参数对象（Packed browser / recording 分发器使用）。',
    'cursor.rotate': '全局默认是否随移动方向微旋光标。',
  };

  window.AgyCuToolDocsZh = {
    tools: TOOL_DOCS_ZH,
    params: PARAM_DOCS_ZH,
  };
})();
