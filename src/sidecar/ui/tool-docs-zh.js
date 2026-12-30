// Complete Simplified Chinese documentation for `cua-driver >= 0.88.0` (verified on `0.88.2`) MCP tools (packed + legacy) and AGY local synthetic tools (`src/sidecar/ui/tool-docs-zh.js`).
// Loaded alongside i18n.js in Settings so both 2-column summary cards and the Tool Detail Modal are 100% localized.
(function () {
  const TOOL_DOCS_ZH = {
    // ── Packed MCP Tools (cua-driver 0.88+ `mcp`, 3 upstream tools) ──
    apps: {
      summary: '【极速聚合】列出可见应用/窗口与浏览器 CDP 状态（{}）、按 PID 选中目标（select）或启动应用（launch）。',
      description:
        'cua-driver 0.88+ 极速聚合模式的应用入口：空参调用 {} 列出可见应用、窗口及 browser.cdp / can_launch_isolated 状态；传入 {"select": PID}（可选 focus: true 在宿主允许时置前）切换后续 computer 操控的目标进程并重置视图；传入 {"launch": "应用名"} 启动并选中应用。',
    },
    computer: {
      summary: '【极速聚合】对已选应用执行读屏观察、批量有序操控（click/hover/drag/scroll/type/insert/set/key/shortcut/expect）或 stop 结束会话。',
      description:
        'cua-driver 0.88+ 极速聚合模式的核心桌面操控工具：空参 {} 返回窗口截图、带编号无障碍控件列表与单次有效视图号 view；传入 view 与 actions 数组按序批量执行 click、double_click、right_click、hover、drag、scroll、type、insert、set、key、shortcut、expect 等动作（支持按行号 row、精确 name 或截图坐标 [x, y] 寻址）；支持 format、quality、max_width、window、query、image_only、replay、wait_for、wait_ms 参数，任务结束传 stop: true 清理会话与预览。',
    },
    browser: {
      summary: '【极速聚合】声明式浏览器操控入口，支持隔离配置（profile: "isolated"）或绑定已有浏览器并执行 1–20 步页面动作。',
      description:
        'cua-driver 0.88+ 极速聚合模式的声明式浏览器工具：传 profile: "isolated" 或 "isolated:<name>" 无需登录态授权即可启动并复用驱动托管的隔离 Chromium；也可按 pid / app / window_id 绑定可见浏览器（已启用远程调试与限时授权时）。空参 {} 读取标签页、CSS 控件坐标与页面文本；传 steps（1–20 步）顺序执行 navigate、click、type、scroll、eval、cdp 与 tab 切换，并支持 query、image、format、quality 与 max_width。',
    },

    // ── Legacy MCP Tools (cua-driver 0.88.2 `mcp --legacy-mcp`, 38 upstream tools) ──
    list_apps: {
      summary: '列出本机正在运行及已安装的桌面应用及其 PID、Bundle ID 与窗口状态。',
      description:
        '枚举 macOS 上当前正在运行和已安装但未启动的桌面应用，返回每个应用的名称、Bundle ID、启动路径（launch_path）、PID 以及是否处于运行/前后台状态。常用于确定 launch_app 所需的精确 bundle_id，避免按本地化应用名猜测。',
    },
    list_windows: {
      summary: '列出 WindowServer 管理的全部顶层窗口（含后台、最小化与跨桌面空间窗口）。',
      description:
        '枚举系统顶层窗口（包含后台、最小化、隐藏或位于其他桌面空间/虚拟屏的窗口），返回每个窗口的 window_id、pid、app_name、标题、坐标尺寸（bounds）、层级（layer/z_index）及所在空间信息。建议传入 app 或 pid 进行过滤，跳过系统共享指示条窗口后再传给 get_window_state。',
    },
    get_window_state: {
      summary: '抓取目标窗口的无障碍控件树（生成 element_token）与可选窗口截图，支持抓帧超时上限与原生局部裁切。',
      description:
        '对指定窗口执行快照读取，默认返回紧凑 Markdown 无障碍控件树（每行 [N] 对应 element_token `<snapshot_id>:N`）、窗口截图与各阶段耗时（timings_ms）。支持 capture_timeout_ms（500–30000ms）防冷启动卡死、region 在缩图前按原生像素高清局部裁切、coordinate_space 防宿主缩放漂移，以及 query 过滤与 since: "latest" 差量读取。实时预览侧栏使用 display_only: true 与 include_accessibility_tree: false 零干扰取帧，绝不使已有 token 失效。',
    },
    get_desktop_state: {
      summary: '截取主显示器全屏快照或局部原生裁切，也支持通过 metadata_only 零截屏读取屏幕尺寸与指针位置。',
      description:
        '捕获整个主显示器的桌面截图并返回逻辑分辨率、Retina 缩放倍率与 capture_id，支持 max_image_dimension、region 原生局部裁切、coordinate_space 坐标换算与 screenshot_out_file 落盘。只需查询显示器尺寸或系统鼠标位置时，传入 metadata_only: "display" 或 "pointer" 即可零截屏秒回，无需额外截图工具。',
    },
    parse_visual_regions: {
      summary: '对已注册的窗口截图运行本地视觉区域解析，提取文字与图标热区坐标（需 cua-perception 扩展）。',
      description:
        '基于指定 capture_id 对应的不可变截图帧，通过可选扩展 cua-perception 运行本地视觉解析，提取模型无关的文字区域与图标热区坐标。适合无障碍树缺失的纯图形、游戏或 Canvas 界面。',
    },
    launch_app: {
      summary: '纯后台静默启动指定桌面应用（绝不抢占当前键鼠焦点），并直接返回其窗口列表。',
      description:
        '在后台静默启动桌面应用，目标窗口不会弹到最前端打断用户当前工作。优先传入明确的 bundle_id（如 com.apple.calculator），也支持传入应用名或 .app 绝对路径，并可附带 urls、additional_arguments 或 webkit_inspector_port。并发多会话控制单实例应用时可设 creates_new_application_instance: true 强制新开独立进程。',
    },
    kill_app: {
      summary: '按 PID 强制终止目标应用进程（高危操作，等同于 kill -9 / taskkill /F，受安全守卫保护）。',
      description:
        '根据传入的 pid 立即强制结束目标进程（macOS/Linux 相当于 kill -9，Windows 相当于 taskkill /F）。不会触发保存确认弹窗，未保存数据将直接丢失；日常关闭窗口建议优先使用 invoke_menu 调用应用自身退出菜单，仅在进程无响应或清理孤立后台实例时使用。',
    },
    agent_display: {
      summary: '创建、查看或移除 macOS 独立虚拟显示器，实现纯后台无打扰桌面隔离操作。',
      description:
        '在 macOS 上管理专供 Agent 使用的虚拟显示器（支持 create / list / remove）。创建后可通过 set_window_frame 将目标应用窗口移入虚拟屏坐标区域，使自动化过程完全脱离主屏幕、零视觉遮挡，并可通过右侧实时控制台或悬浮 PiP 随时围观。任务结束后请务必移除所建虚拟屏。',
    },
    bring_to_front: {
      summary: '将指定应用或窗口前置激活到屏幕最前端（会切换当前焦点，需宿主策略允许）。',
      description:
        '持续激活指定 pid 或 window_id 对应的应用并将其窗口拉到桌面最前端。由于该操作会抢占用户当前键鼠焦点，常规后台自动化应尽量避免使用，仅在目标应用不支持后台输入且 MCP 前台策略允许时调用。',
    },
    set_window_frame: {
      summary: '精确设置单个顶层窗口的桌面坐标与宽高（常用于把窗口移入虚拟屏或规整布局）。',
      description:
        '按照 list_windows 汇报的全局桌面坐标系，直接调整指定窗口的左上角位置 (x, y) 与尺寸 (width, height)。常用于将后台窗口移入 agent_display 创建的虚拟显示器边界内，或在像素操作前规整窗口大小。',
    },
    invoke_menu: {
      summary: '按层级路径直接触发 macOS 应用顶部原生菜单项（无需模拟点击展开菜单）。',
      description:
        '逐层解析并直接调用目标应用的原生菜单栏命令（例如 ["File", "Save"] 或 ["文件", "新建窗口"]）。全程通过系统无障碍接口后台触发，无需移动鼠标或拉起下拉菜单，比快捷键和坐标点击更稳定且不打断当前焦点。',
    },
    run_steps: {
      summary: '【推荐】单次调用按顺序批量执行最多 64 步桌面操作，遇错即停并支持结束时统一观测。',
      description:
        '执行多步连续 GUI 操作的首选方式：在单次工具调用（60 秒总预算）内按序执行点击、悬停、拖拽、输入、按键、滚动等动作列表（最多 64 步），预先校验所有步骤并在首个失败处中止。支持 delay_ms、统一 pid/window_id 与结尾 observe: {} 自动返回差量观测快照，大幅减少模型往返轮次。',
    },
    click: {
      summary: '对无障碍控件（element_token）或窗口坐标执行单击、多击（count）、右键/中键（button）或跨调用按住（hold）。',
      description:
        'cua-driver 0.88+ 统一鼠标点击入口：优先传入 get_window_state 返回的 element_token 在后台无焦点干扰地触发（右键映射 AXShowMenu，双击优先 AXOpen）；Canvas 或自绘区域可传截图坐标 (x, y) 与可选 coordinate_space。支持 button（left/right/middle）、count（双击传 2、三击传 3）、hold（跨调用按住/释放按键）、modifier 修饰键及 show_alternate_ui。',
    },
    hover: {
      summary: '将指针悬停到目标窗口或桌面坐标 (x, y) 而不按下按键，用于唤出悬停工具栏或提示气泡。',
      description:
        'cua-driver 0.88+ 专用悬停工具：不触发点击直接移动光标。针对窗口目标时 (x, y) 直接使用 get_window_state 截图坐标（无需读取整屏）；默认 background 模式在支持的应用（AXShowAlternateUI、Electron 页面）中不移动用户物理鼠标；foreground 模式移动真实指针唤出原生 tooltip 与悬停按钮（不置前窗口并拒绝被遮挡坐标），随后调用 get_window_state 读取新出现的控件。',
    },
    drag: {
      summary: '执行从起点到终点或沿多点折线路径（path）的平滑按住—拖拽—释放手势。',
      description:
        '在窗口局部截图坐标系下执行平滑拖拽：既支持直线 (from_x, from_y) 到 (to_x, to_y)，也支持 cua-driver 0.88+ 新增的连续多点折线路径 path（[[x, y], ...] 航点数组），全程保持 modifier 修饰键按下并可调 duration_ms、steps 与 button。后台窗口拖拽不抢占物理鼠标与前台焦点，适用于滑块、排序、画布平移与手绘路径。',
    },
    scroll: {
      summary: '在目标窗口、控件或指定坐标区域执行上下/左右滚动操作。',
      description:
        '按指定方向（direction：up/down/left/right）和幅度（amount / by）在目标窗口或控件区域内平滑滚动，支持传入 element_token 或 (x, y) 与 coordinate_space，常用于浏览长列表、网页、设置面板或表格内容。',
    },
    type_text: {
      summary: '向指定控件（element_token）或聚焦输入框输入文本内容。',
      description:
        '优先通过无障碍接口（AXSetAttribute / kAXSelectedText）直接把 text 写入目标 element_token 对应输入框，速度快且支持中英文与后台静默输入；当目标控件不支持无障碍写入时可配合 literal、locked_input 或 delay_ms 逐字键入。',
    },
    press_key: {
      summary: '发送单个键盘按键或带修饰键（modifiers / "cmd+c"）的组合快捷键。',
      description:
        'cua-driver 0.88+ 统一按键与快捷键入口：支持单键（return、escape、tab、space、delete、方向键、f1–f12、字母数字）以及组合快捷键——既可传 key: "c" + modifiers: ["cmd"]，也可直接传合并写法 "cmd+c"。后台模式直接向目标 pid 投递或走菜单快捷键，前台模式需指定 window_id 发送 HID 事件；传入 element_token 会先确保焦点命中。',
    },
    set_value: {
      summary: '通过无障碍接口直接写入输入框、滑块或表单控件的值（无须逐字敲击）。',
      description:
        '直接通过 element_token 修改目标控件的底层无障碍值（value），一次性覆盖文本框内容或选定下拉项，避免全选退格和输入法干扰，也不需要把窗口提到前台。',
    },
    clipboard_read: {
      summary: '查看系统剪贴板可用数据类型，并可按需读取当前纯文本内容。',
      description:
        '枚举当前系统剪贴板中包含的数据格式（文本、图片、文件 URL 等）；出于隐私保护，默认不返回明文内容，只有显式传入 include_text: true 时才读取并返回剪贴板纯文本。',
    },
    clipboard_write: {
      summary: '向系统剪贴板写入纯文本、本地图片或文件路径（每次限写一种类型）。',
      description:
        '使用指定内容替换系统剪贴板：可传入 text（纯文本）、image_path（本地图片绝对路径）或 file_path（本地文件绝对路径），三者互斥。常与 press_key("cmd+v") 组合用于高速粘贴大段文本或向桌面应用传图。',
    },
    start_session: {
      summary: '显式创建或复用一个命名的桌面操控生命周期会话（幂等操作）。',
      description:
        '在正式操作前显式初始化一个带公开标签（session）的独立生命周期会话，可附带 cursor_badge 配置；也可用于重新激活已结束的同名会话。多步任务建议统一传入简短清晰的 session 名以便隔离状态和统一清理。',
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
      summary: '结束指定桌面操控会话，并一次性清理其光标叠层、按住按键、录制与临时配置。',
      description:
        '幂等终止指定 session（省略时结束隐式默认会话），自动释放关联的代理光标、解除未释放的 click(hold) 按键、停止录制并触发 Sidecar 侧栏与悬浮 PiP 的任务结束收尾逻辑。每次桌面任务完成后都应调用。',
    },
    start_recording: {
      summary: '为当前会话开启桌面操作轨迹与可选视频录制（支持敏感值脱敏）。',
      description:
        '开始记录当前 session 的每一步操作轨迹、可选无障碍快照（include_accessibility_tree）与视频画面（record_video）到指定 output_dir，并支持 redact_values 脱敏输入值与 state_timeout_ms 状态超时控制，适合评测采集或复盘回放。',
    },
    stop_recording: {
      summary: '停止当前会话的轨迹/视频录制并刷新落盘输出。',
      description:
        '结束当前 session 正在运行的录制任务并关闭视频/轨迹文件句柄，返回录制产物摘要与路径。配合 start_recording 一同使用。',
    },
    get_recording_state: {
      summary: '查询当前会话的轨迹录制状态、输出目录与已录步数。',
      description:
        '只读报告当前 session 是否处于录制中、录制产物保存路径以及当前步数，便于确认录制是否正常落盘。',
    },
    get_config: {
      summary: '读取本地 cua-driver 运行时的当前持久化配置项（截屏格式、AX 遍历预算与光标徽章）。',
      description:
        '返回 cua-driver 守护进程当前的持久化配置快照，包括 image.format / image.quality、max_image_dimension、get_window_state.max_elements / max_depth / timeout_ms 以及 cursor.badges 等全局运行参数。',
    },
    set_config: {
      summary: '持久化更新 cua-driver 运行时配置，包括截屏编码、最大边长、AX 树预算与光标徽章样式。',
      description:
        '动态更新并持久化 cua-driver 0.88+ 的全局运行配置，支持 image.format（png/jpeg）、image.quality（1–95）、max_image_dimension（256–4096 或 0 清除）、cursor.badges（minimal/verbose/off）以及 get_window_state.max_elements / max_depth / timeout_ms。修改立即生效于后续读取。',
    },
    set_agent_cursor: {
      summary: '统一更新当前会话 Agent 可视化光标的显隐开关（enabled）与徽章样式（badge）。',
      description:
        'cua-driver 0.88+ 精简后的统一代理光标控制接口：通过单次调用更新指定 session 代理光标的可见状态（enabled）与徽章显示配置（badge），未传入的字段保持原值不变。',
    },
    get_agent_cursor_state: {
      summary: '读取当前会话 Agent 代理光标的实时坐标、显隐状态与徽章配置。',
      description:
        '只读查询当前 session 代理光标的运行时状态，包括当前坐标位置、是否启用显示以及徽章设置，便于诊断或同步光标叠加层状态。',
    },
    check_permissions: {
      summary: '检测 macOS 辅助功能范围（all_apps/per_app）、屏幕录制、直接抓帧与安全输入状态。',
      description:
        '查询 CuaDriver.app 的 macOS TCC 系统权限与责任进程归属，返回 accessibility、macOS 27.3+ 的 accessibility_scope（all_apps / per_app / none）、screen_recording、可选 input_monitoring、secure_event_input_enabled 与 direct_capture_status / direct_capture_verification。默认严格只读；仅受信任安装流程可传 prompt: true 请求授权。',
    },
    health_report: {
      summary: '单次调用输出 schema_version="1" 的 cua-driver 端到端健康检查与环境诊断报告。',
      description:
        '一次调用即可汇总二进制版本、平台支持、会话活跃度、Bundle 身份、TCC 权限、AX/截屏能力、WindowServer 连接与安全输入状态，按稳定契约（schema_version="1"，overall: ok/degraded/failed）返回结构化 checks，并支持 include / skip 筛选诊断项。',
    },
    check_for_update: {
      summary: '检查 cua-driver 上游发布通道（stable / nightly）是否存在新版本。',
      description:
        '查询当前所选更新频道是否存在比本机更新的 cua-driver 二进制版本与发布摘要。本插件在「设置 → 概览与诊断」的驱动驾驶舱中也提供了可视化一键检查与升级。',
    },
    browser_prepare: {
      summary: '【浏览器工具】绑定已开启远程调试的浏览器（existing_profile）或启动隔离沙箱浏览器（isolated_new / isolated_named）。',
      description:
        'cua-driver 0.88+ 浏览器会话准备入口：针对用户已打开的 Chromium 浏览器，在用户开启 chrome://inspect/#remote-debugging 并经本地终端 Touch ID 授予 existing-profile 限时授权后以 strategy: {"kind":"existing_profile"} 挂载；或传 allow_launch: true 与 profile: {"mode":"isolated_new"|"isolated_named"} 启动由驱动托管、随会话销毁的独立隔离浏览器。就绪时直接返回 target_id、window_id 与 tabs。',
    },
    get_browser_state: {
      summary: '【浏览器工具】按 pid 与 window_id 绑定浏览器窗口，读取标签页列表、页面快照或局部裁剪截图。',
      description:
        'cua-driver 0.88+ 浏览器观测接口：将可见浏览器窗口绑定为会话级 target_id，返回所有标签页的 tab_id、标题、URL 与活跃状态，可选读取页面 DOM/无障碍快照（include_snapshot）、关键字筛选（query）、局部裁剪截图（include_screenshot + region）及按 refresh_target_id 刷新绑定而不丢失未关闭标签页 ID。',
    },
    browser_cdp: {
      summary: '【浏览器工具】向已精确绑定的浏览器标签页发送受策略过滤的 Chrome DevTools Protocol (CDP) 指令。',
      description:
        'cua-driver 0.88+ 统一浏览器控制通道：针对 get_browser_state / browser_prepare 返回的精确 target_id 与 tab_id，按 method 与 params 派发受安全策略过滤的 CDP 命令（如 Page.navigate、Page.reload、Runtime.evaluate、Input.dispatchMouseEvent 等），用单一轻量入口替代旧版十余个分散 browser_* 工具。',
    },

    // ── Local Synthetic AGY Tools (3 sidecar-backed tools) ──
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
    run_macro: {
      summary: '按 ID 或名称执行已保存的 AGY 桌面宏，支持参数替换并全程经过暂停与安全守卫校验。',
      description:
        '由 AGY Sidecar 提供的本地合成宏回放工具（可在设置中按需启用）：按 macro（ID 或精确名称）触发「桌面宏库」中保存的可复用多步工作流，支持通过 params 替换 <INPUT_TEXT> 或 {{param}} 占位符、可选覆盖 pid / window_id，并全程受人机协同暂停门禁与 Fail-Closed 高危安全守卫保护。',
    },
  };

  const PARAM_DOCS_ZH = {
    pid: '目标应用进程 ID（可从 list_windows、apps 或 launch_app 获取）。',
    window_id: '目标顶层窗口唯一 ID（可从 list_windows 或 apps 获取）。',
    session: '本次任务的公开会话标签名（建议在多步调用中保持一致，便于状态隔离与结束清理）。',
    conversation_id: '当前 Antigravity 对话 ID（用于将悬浮 PiP 精准绑定到本会话，转发给驱动前自动剥离）。',
    app: '按应用名称子串（不区分大小写）或 Bundle ID 过滤/选中目标窗口。',
    on_screen_only: '为 true 时仅返回位于当前桌面空间且在屏幕内的窗口。',
    element_token: '由 get_window_state 返回的控件句柄（格式 `<snapshot_id>:<行号>`），后台点击/输入优先使用。',
    delivery_mode: '投递模式：默认 "background"（纯后台不抢焦点）；仅在宿主策略允许且必要时升级为 "foreground"。',
    query: '按关键字过滤无障碍树或网页内容（不区分大小写，支持 `a|b` 或匹配），大幅缩小返回体积。',
    since: '传入上次读取的 snapshot_id 或 "latest" 开启差量增量读取，仅返回新增/变更/移除行。',
    include_screenshot: '是否附带截图（默认 true；仅需读取控件树或文本时设为 false 可显著提速省 Token）。',
    include_accessibility_tree: '是否遍历无障碍控件树（默认 true；仅需看图或实时预览时设为 false 且不影响已有 token）。',
    display_only: '纯展示取帧标记（默认 false）：配合跳过无障碍树使用时不会覆盖或失效 Agent 的操作快照。',
    max_image_dimension: '截图长边像素上限（256–4096；传 0 返回原生分辨率）。',
    max_width: 'Packed 模式截图最大宽度像素上限（返回坐标与缩放后图像保持一致）。',
    format: 'Packed 模式截图编码格式："png" 或 "jpeg"。',
    quality: 'Packed 模式 JPEG 压缩画质（1–95，仅 format="jpeg" 时生效）。',
    screenshot_format: '截图编码格式："png"（默认，支持 capture_id）或 "jpeg"（体积小约 4 倍，适合实时预览）。',
    screenshot_quality: 'JPEG 压缩画质（1–95，默认 85，仅在 screenshot_format="jpeg" 时生效）。',
    screenshot_out_file: '将截图直接写入本地文件路径，而非以 base64 内嵌在返回结果中。',
    capture_timeout_ms: 'macOS 窗口截屏硬截止时间（500–30000 ms，默认 5000）；超时仍返回无障碍树并标记 capture_timed_out。',
    coordinate_space: '当宿主或模型客户端对截图进行了二次缩放时，传入你读坐标所用的宽高 {width, height}，驱动自动换算防漂移。',
    region: '在缩图前按原生像素执行局部高清裁切区域 {x, y, width, height}（或浏览器视口 CSS 像素裁切矩形）。',
    metadata_only: '传 "display"（屏幕尺寸与缩放）或 "pointer"（系统光标位置）时仅返回元数据，不执行截屏。',
    max_elements: '无障碍树遍历的最大节点数上限（默认 250；配合 query 时用于限制匹配行数）。',
    max_depth: '无障碍树递归遍历的最大深度上限（默认 25）。',
    tree_format: '控件树返回格式："markdown"（默认紧凑文本）、"elements"（结构化数组）或 "both"（两者兼有）。',
    timeout_ms: '本次操作或无障碍树遍历的墙钟超时时间预算（毫秒）。',
    verbose: '为 true 时额外附带详细说明及完整后台输入能力报告（默认 false 以节省上下文）。',
    full_output: '为 true 时恢复完整输出（同时返回 markdown 与 elements，节点上限 2000，不可与 since 混用）。',
    ui_tree_revision: '传入读取快照时的 ui_tree_revision；若期间界面树已变化，操作会在发送输入前被安全拒绝。',
    post_action_wait: '动作后等待策略："default"（最多等待观察新窗口/菜单）或 "none"（立即返回以加速批量操作）。',
    x: '目标位置的 X 坐标（窗口局部截图像素或桌面全局像素）。',
    y: '目标位置的 Y 坐标（窗口局部截图像素或桌面全局像素）。',
    from_x: '直线拖拽起点的 X 坐标（窗口局部截图像素）。',
    from_y: '直线拖拽起点的 Y 坐标（窗口局部截图像素）。',
    to_x: '直线拖拽终点的 X 坐标（窗口局部截图像素）。',
    to_y: '直线拖拽终点的 Y 坐标（窗口局部截图像素）。',
    button: '鼠标按键："left"（默认左键）、"right"（右键）或 "middle"（中键）。',
    count: '点击次数（默认 1；双击传 2，三击传 3）。',
    hold: '在后台窗口跨调用按住（"down"）或释放（"up"）单个鼠标键；会话结束时自动释放残留按住状态。',
    action: '要执行的具体动作指令（如 show/clear、create/list/remove 或无障碍动作 show_alternate_ui 等）。',
    modifier: '点击或拖拽时同时按住的修饰键列表（cmd / shift / option / ctrl）。',
    modifiers: '按键时附带的修饰键列表（cmd / shift / option / ctrl），用于组成快捷键。',
    key: '要按下的按键名称（如 return、escape、tab、space、方向键、f1–f12）或组合写法（如 "cmd+c"）。',
    text: '要输入或写入剪贴板的文本字符串。',
    value: '要直接写入目标控件的值（字符串、数字或布尔值）。',
    literal: '为 true 时按字面字符逐个键入，不解释特殊转义或组合键。',
    locked_input: '在锁定输入模式下安全投递按键/文本，减少与宿主键盘状态互相干扰。',
    delay_ms: '步骤之间或按键字符之间的间隔延迟（毫秒）。',
    duration_ms: '持续时间（毫秒）：拖拽手势总耗时，或 annotate_screen 屏幕标注自动淡出时长（1000–60000，默认 8000）。',
    steps: '按序执行的步骤列表（run_steps 最多 64 步、browser 最多 20 步），或在 drag 中表示路径插值步数（默认 20）。',
    observe: 'run_steps 批量步骤执行完毕后自动执行的观测配置（如 {} 返回最终窗口差量快照）。',
    foreground_fallback: '当后台投递受阻时是否允许自动回退到短暂前台执行。',
    window: '目标窗口 ID 或标题关键字（Packed computer 用于在多窗口应用中锁定窗口）。',
    direction: '滚动方向：up（上）、down（下）、left（左）或 right（右）。',
    amount: '单次滚动的步数或像素量。',
    by: '滚动计量单位（如行、页或像素）。',
    path: 'invoke_menu 中为顶部原生菜单逐层名称路径（如 ["文件", "保存"]）；drag 中为连续多点拖拽航点 [[x, y], ...]。',
    bundle_id: 'macOS 应用唯一 Bundle 标识符（如 com.google.Chrome），优先于 name 使用。',
    name: '应用显示名称、.app 绝对路径，或虚拟显示器名称。',
    urls: '启动应用时同时传递打开的网址或本地文件/文件夹路径列表。',
    creates_new_application_instance: '为 true 时强制开启新进程实例（open -n），避免多会话共用同一应用窗口冲突。',
    additional_arguments: '启动应用时追加在 --args 之后的额外命令行参数。',
    webkit_inspector_port: '为 Tauri / WebKit 应用开启 WebKit 调试器监听端口。',
    display_id: '目标虚拟显示器或屏幕的 CGDirectDisplayID。',
    annotations: '要绘制的屏幕标注列表（最多 12 条，支持 type: box/arrow/dot/label、坐标、颜色与文字步骤标签）。',
    instruction: '展示给用户的单步操作指引文案（必填，最多 200 字）。',
    step: '当前所处的分步引导序号（1–20）。',
    total_steps: '本次分步交互教学的总步骤数（1–20）。',
    timeout_sec: '等待用户完成当前步骤的最长秒数（5–120 秒，默认 45 秒）。',
    detect_window_change: '为 true 时每约 1 秒轻量检查目标窗口无障碍树修订号与标题变化并在变化时自动推进（默认 true）。',
    macro: '已保存的 AGY 桌面宏 ID 或精确名称（run_macro 必填）。',
    params: '命令参数对象：browser_cdp 中为 CDP 方法参数；run_macro 中为替换 <INPUT_TEXT> / {{param}} 的键值映射。',
    width: '宽度（像素或逻辑点）。',
    height: '高度（像素或逻辑点）。',
    include_text: '是否读取并返回隐私敏感的剪贴板纯文本内容（默认 false）。',
    file_path: '要写入剪贴板的本地文件绝对路径。',
    image_path: '要写入剪贴板的本地图片绝对路径。',
    scope: '坐标作用域："window"（默认，窗口内坐标）或 "desktop"（全局桌面像素坐标）。',
    target: '精确目标描述对象（指定 kind 为 window 或 desktop，及对应 pid/window_id/display_id）。',
    capture_id: '关联的截图捕获 ID，用于原子校验像素坐标、原生 region 换算或运行视觉区域解析。',
    debug_image_out: '可选调试输出路径：生成一张在点击位置画有十字准星的校验截图。',
    enabled: '布尔开关：true 开启 / 显示，false 关闭 / 隐藏。',
    badge: '会话级 Agent 代理光标的徽章显示设置（如 minimal / verbose / off）。',
    probe_direct_capture: '搭配 prompt: true 使用，设为 false 时仅注册/请求两项 TCC 权限而不立即触发直接抓帧探测。',
    prompt: '为 true 时若权限缺失则触发受信任的 macOS 系统授权请求（默认 false 严格只读）。',
    include: '仅运行指定的健康诊断检查项列表（与 skip 同时传入时 include 优先）。',
    skip: '跳过指定的健康诊断检查项列表。',
    options: '视觉区域解析的可选参数对象。',
    tab: 'Packed browser 要切换或操作的目标标签页 ID。',
    tab_id: '目标浏览器标签页 ID（来自 get_browser_state 或 browser_prepare）。',
    target_id: '会话级浏览器窗口绑定 ID（来自 get_browser_state 或 browser_prepare）。',
    refresh_target_id: '刷新指定 target_id 的窗口绑定并保留同窗口内未关闭标签页的 tab_id。',
    method: '要通过 browser_cdp 发送的受策略过滤 CDP 方法名（如 Page.navigate、Runtime.evaluate）。',
    image: 'Packed browser 设为 true 时在返回中附带当前标签页截图。',
    allow_launch: 'browser_prepare 设为 true 时允许启动由驱动托管的独立隔离 Chromium 实例。',
    profile: '浏览器配置模式：Packed 中为 "existing" / "isolated" / "isolated:<name>"；browser_prepare 中为 {"mode":"isolated_new"|"isolated_named"}。',
    strategy: 'browser_prepare 挂载策略对象（如 {"kind":"existing_profile"} 挂载用户已开启远程调试的浏览器）。',
    include_snapshot: '是否在 get_browser_state 返回中包含浏览器页面 DOM/无障碍快照。',
    output_dir: '轨迹与视频录制产物的本地保存目录。',
    record_video: '是否在录制轨迹的同时录制视频文件。',
    redact_values: '是否在录制日志中对敏感输入文本自动脱敏。',
    state_timeout_ms: '录制期间抓取单步窗口状态的超时时间（毫秒）。',
    cursor: '会话列表分页游标。',
    limit: '单次返回的最大会话条目数。',
    cursor_badge: '会话启动时的初始光标徽章显示配置。',
    'cursor.badges': '全局默认代理光标徽章样式（minimal 精简 / verbose 详细 / off 关闭）。',
    'image.format': '全局默认截屏编码格式（png / jpeg）。',
    'image.quality': '全局默认 JPEG 压缩质量（1–95，默认 85）。',
    'get_window_state.max_depth': '全局默认的无障碍树遍历最大深度（1–25，0 表示清除）。',
    'get_window_state.max_elements': '全局默认的无障碍树遍历最大节点数（1–5000，0 表示清除）。',
    'get_window_state.timeout_ms': '全局默认的无障碍树遍历超时预算（100–120000 ms，0 表示清除）。',
    select: '要选中供 computer 操控的应用进程 ID（正整数 PID，来自 apps 列表）。',
    launch: '要启动并选中的应用名称（非空字符串，Packed 模式）。',
    focus: 'Packed apps 设为 true 时在宿主前台策略允许的前提下置前选中应用。',
    view: '配合 actions 使用的单次有效视图编号（由上一次 computer 观察返回）。',
    actions: 'Packed computer 按序执行的动作数组（click / double_click / right_click / hover / drag / scroll / type / insert / set / key / shortcut / expect）。',
    image_only: '为 true 时仅返回窗口截图，不附带无障碍控件编号列表。',
    replay: '为 true 时在当前视图前附带最近有变化的预览帧。',
    wait_for: '等待画面变化（"change"）或窗口变化（"window"）。',
    wait_ms: '动作执行后返回新视图前的最长等待毫秒数（0–3000）。',
    stop: '为 true 时结束当前会话并丢弃预览缓存（同时触发悬浮 PiP 收尾状态）。',
  };

  window.AgyCuToolDocsZh = {
    tools: TOOL_DOCS_ZH,
    params: PARAM_DOCS_ZH,
  };
})();
