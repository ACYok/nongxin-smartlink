# 前端结构改造：公共外壳注入 + 原生 ES Module 拆分

日期：2026-12-21

## 背景与目标

前端控制台已拆为五个独立页面（`main` / `trend` / `report` / `alert` / `config`），页面之间通过侧栏点击做局部切换：抓取目标页 HTML、取其中的 `.view-section` 替换当前内容区，顶栏与侧栏保持不变。这一结构带来四个问题：

1. **外壳重复**：五个 HTML 各自完整复制了背景场景、顶栏、离线/告警横幅、侧栏、管理员令牌弹窗、toast，每页约 130 行重复标记，且各页激活态写在各自的 HTML 里。
2. **脚本集中**：`frontend/js/main.js` 2120 行单文件，靠 `currentPage` 分支和大量 `if (has(id))` 守卫同时承载五个页面的逻辑。趋势页的 ECharts 多 CDN 加载内联在 `trend.html` 底部，另有一份 `ensureEcharts` 在 `main.js` 里用于局部切入趋势页。
3. **后端地址硬编码**：`main.js` 的 `BASE_URL` 与 `auth.js` 的 `AUTH_API_BASE` 两处写死 `http://127.0.0.1:5000/api`，换部署地址需改两个文件。
4. **后台轮询不暂停**：5 秒仪表盘刷新、10 秒告警轮询、5 秒指令轮询在标签页不可见时仍持续发请求。

本次改造目标：

- 公共外壳只维护一份，由脚本在页面加载时注入；各页 HTML 只保留 `<head>` 与自己的 `.view-section` 内容。
- `main.js` 拆为原生 ES Module，按职责分文件，不引入构建工具与新依赖。
- 后端地址收敛到一处配置，并允许部署时用全局变量覆盖。
- 页面隐藏时暂停自动刷新与轮询，切回前台立即刷新一次。
- 所有现有行为、URL、登录跳转、局部导航、DOM 契约保持不变。

## 非目标

- 不改后端任何文件，不改数据库，不改 API 契约。
- 不改 UI 样式、布局与文案（仅新增一条首屏占位 CSS）。
- 不做前端鉴权加固（登录令牌仍只在前端检查），不处理此前梳理的安全/性能/业务一致性项。
- 不引入打包器、npm、TypeScript 或任何新依赖。
- 不改变 `login.html` 的页面结构与登录/注册逻辑。

## 方案选择

### 公共外壳去重

- **方案 A（选定）**：保留五个独立 HTML 入口与现有 URL。每页只保留 `<head>`、`<body data-page="...">` 和本页 `.view-section`；公共外壳由 `js/shell.js` 注入，侧栏高亮按当前 URL 计算。局部导航仍抓取目标页的 `.view-section` 替换。
- 方案 B（未选）：单一 `console.html` 外壳 + 五个内容片段，JS 路由切换并重定向旧地址。HTML 最干净，但改动 URL、登录回跳与收藏链接，回归面更大。
- 其他不可行：无构建系统，无法用 HTML include；iframe 引入样式与通信成本。

选 A：URL、登录回跳、局部切换全部保持原样，改动集中在「删重复标记 + 搬函数」，风险最低。代价是每页仍保留十来行 `<head>` 样板，首屏外壳由 JS 渲染（用一条 CSS 规则避免未注入前的内容闪烁）。

### 脚本拆分

原生 ES Module（不引构建工具）。ECharts 仍通过 CDN 多源容错按需加载，加载逻辑从 `trend.html` 内联脚本挪进 `trend.js`，`ensureEcharts` 与内联加载合并为一份。`auth.js` 改为 module，从 `config.js` 读取 `API_BASE` 与会话 key。

## 设计

### 目录结构

```text
frontend/js/
  config.js       API_BASE、localStorage key、轮询常量、METRICS/REPORT_METRICS、
                  GAUGE 常量、TREND_PRESETS、GRANULARITY_SHORT_LABELS
  state.js        共享可变状态 state（含 state.page）与 getCurrentPage 语义
  ui.js           has()、showToast()、isPercentValue/isPercentRange、formatDuration、
                  pad2、getRangeLabel 等通用小工具
  api.js          authHeaders()、buildUrl()、apiGet()、apiSend()
  shell.js        公共外壳模板与注入、侧栏高亮/展开、会话门控 requireSession/logout、
                  时钟 startClock、令牌输入框回填 restoreAdminToken
  trend.js        ECharts 懒加载、五图网格、十字准星、统计表、范围/精度控件、
                  趋势历史刷新 refreshTrendHistory、历史 CSV 导出
  alerts.js       当前告警/告警历史渲染、告警轮询与横幅提醒、refreshAlertHistory
  report.js       报表默认范围、查询、渲染、CSV 导出
  config-page.js  配置区二级标签切换 initConfigTabs
  dashboard.js    设备列表与选择、refreshDashboard、状态/实时值/控制/执行器渲染、
                  指令下发与指令轮询、阈值表单/历史、设备档案、迷你趋势线、阈值条、
                  主区域历史应用 applyHistory、自动刷新调度与刷新进度条
  app.js          入口：注入外壳、绑定事件、局部导航 navigateTo、initPageModules、
                  页面可见性处理、启动流程
  auth.js         登录/注册（改为 module）
```

依赖方向单向、无循环：

```text
config → state / ui / api → trend / alerts / report / config-page → dashboard → shell → app
```

- `trend.js`、`alerts.js`、`report.js`、`config-page.js` 只依赖 `config/state/ui/api`。
- `dashboard.js` 可导入 `trend.js`（`applyTrendHistory`、`renderTrendCharts`、`refreshTrendHistory`、`currentTrendWindow`、`toApiTime`、`updateGranularityLabel`、`renderTrendRangeLabel`）与 `alerts.js`（`renderActiveAlerts`、`applyAlertHistory`）。
- `shell.js` 不导入任何页面模块。
- `app.js` 导入全部模块，是唯一做跨模块事件绑定的地方（原 `bindShellEvents` / `bindContentEvents` / `bindLocalNavigation` / `navigateTo` / `initPageModules`）。告警横幅「查看」的 `viewAlertsFromBanner` 移到 `app.js`，因为它需要同时切换设备、刷新仪表盘并调用 `navigateTo`，这样 `alerts.js` 不必反向依赖 `dashboard.js`。

### 外壳注入（shell.js）

`renderShell()` 在 module 执行时（DOM 已解析）把以下公共标记写入 `body` 顶部，与现有各页外壳逐字一致：

- `.bg-scene`
- `header.topbar`（品牌、设备选择 `#device-select`、连接状态 `#conn-dot`/`#conn-pill`、时钟、刷新间隔 `#refresh-interval`、`#refresh-now`、用户 `#user-name`、`#logout`、`#open-settings`、`#refresh-progress`）
- `#offline-banner`、`#alert-banner`
- `.console-layout`：`aside.sidebar`（含 `#config-sub` 子菜单） + `main.page-shell`（内含占位插槽与 `footer.foot`）
- `#settings-modal` 弹窗、`#toast`

注入后把页面自带的 `.view-section` 移动到 `.page-shell` 中页脚之前，给 `body` 加 `is-shell-ready` 类。侧栏链接不带激活态，由 `updateSideNavState(location.href)` 按 URL 文件名（`main.html` / `trend.html` / `report.html` / `alert.html` / `config.html`）设置 `is-active`；`config.html` 额外展开 `#config-sub`，具体子项高亮由 `initConfigTabs` 负责。首屏与局部导航后都走同一套逻辑，去掉各 HTML 里手写的 `is-active` / `hidden`。

`style.css` 增加一条规则：`body[data-page]:not(.is-shell-ready) > .view-section { visibility: hidden; }`，避免模块加载前内容区以无外壳状态闪现；`style.css` 版本号从 `?v=22` 提到 `?v=23`。

### 页面 HTML

五个 `frontend/pages/{main,trend,report,alert,config}.html` 保留：

- `<head>`（charset / viewport / title / favicon / 字体 / `style.css?v=23`）
- `<body data-page="...">` + 本页唯一的 `<section class="view-section is-active" id="view-...">…</section>`
- 底部一句 `<script type="module" src="../js/app.js?v=23"></script>`

删除背景、顶栏、横幅、侧栏、页脚、弹窗、toast 标记，删除底部内联脚本（`trend.html` 的 ECharts 加载逻辑并入 `trend.js`）。`login.html` 只需把脚本标签改为 `<script type="module" src="../js/auth.js?v=5"></script>`，其余不动。

局部导航 `navigateTo(url)` 不变：`fetch(url)` → `DOMParser` → 取目标 `.view-section` 与 `doc.body.dataset.page` → 销毁趋势图表 → 替换当前 `.view-section` → 更新 `state.page`、`document.body.dataset.page`、标题、`history.pushState`、`updateSideNavState(url)` → `bindContentEvents()` → `initPageModules()` → 若已有选中设备则 `refreshDashboard()`，报表页再 `refreshReport()`。因为目标页 HTML 已不含外壳，抓取与解析更轻，替换逻辑无需改动。

### 入口与启动（app.js）

模块脚本默认 defer，执行时 DOM 已解析；入口不再依赖 `window.load` 事件（避免动态脚本时序问题），直接在模块顶层执行启动流程：

1. `renderShell()`；`if (!requireSession()) return;`（未登录重定向 `login.html`）
2. `bindLocalNavigation()`、`bindEvents()`（外壳事件一次 + 当前内容区事件）
3. `initPageModules()`、`startClock()`、`restoreAdminToken()`
4. `await loadDevices()`、`await refreshDashboard()`、报表页 `await refreshReport()`
5. `startAlertPoll()`、`scheduleAutoRefresh()`

`initPageModules()` 按 `state.page`：`main` → `buildMetricCards()`；`trend` → `initTrendPage()`（建网格、绑定准星、同步控件、若有绝对窗口先 `refreshTrendHistory()`、`ensureEcharts` 回调里初始化并渲染图表与统计表）；`report` → `setupReport()`；`config` → `initConfigTabs()`。

### 配置集中（config.js）

```js
export const API_BASE = (window.AGRI_API_BASE || "http://127.0.0.1:5000/api").replace(/\/$/, "");
```

- `api.js` 用 `API_BASE` 拼 URL；`auth.js` 直接导入同一常量与 `SESSION_KEY` / `AUTH_TOKEN_KEY`。
- 部署换地址只需改 `config.js` 一行，或在页面 `<head>` 里于模块脚本之前写 `window.AGRI_API_BASE = "http://<host>:<port>/api"`。
- localStorage key 统一在 `config.js` 导出：`TOKEN_STORAGE_KEY`、`SEEN_ALERTS_KEY`、`SESSION_KEY`、`AUTH_TOKEN_KEY`。

### 轮询在页面隐藏时暂停

- `dashboard.js`：自动刷新 interval 回调开头 `if (document.hidden) return;`；`pollCommandStatus()` 开头同样判断。
- `alerts.js`：`pollAlerts()` 开头同样判断。
- `app.js`：监听 `document.visibilitychange`，回到前台（`!document.hidden`）时若有选中设备立即 `refreshDashboard({ silent: true })` 与 `restartProgress()`，并立即 `pollAlerts()` 一次。
- 时钟仍每秒走（成本可忽略），CSS 进度条动画不改。

### 行为保持清单

- 所有 `id` / `class` / `data-*` 契约、接口路径与参数、localStorage key、提示文案、缓存键不变。
- 趋势页从其他页面局部切入时仍按需加载 ECharts；直接打开趋势页时在首屏加载。
- 告警横幅「查看」行为不变：必要时切换设备、刷新、标记已读、跳转 `alert.html`（经 `app.js` 中的 `viewAlertsFromBanner(navigateTo)`）。
- `main.js` 在拆分完成后删除，不保留兼容层。

## 验证

仓库无测试框架与 lint，验证靠浏览器手动走查（后端 `python app.py`，前端 `python -m http.server 8000`）：

1. 启动静态服务器后确认 `.js` 响应头为 JavaScript MIME（Windows 下 `python -m http.server` 可能把 `.js` 识别成 `text/plain`，会让 ES Module 被浏览器拒绝；若是，需换静态服务器或修 MIME 映射，属前置检查）。
2. 打开 `http://127.0.0.1:8000/pages/login.html`：注册/登录 → 进入主区域；退出登录回到登录页；已登录直接访问 `login.html` 自动跳到 `main.html`。
3. 五个页面分别直接刷新打开，检查外壳完整、侧栏高亮正确、`config.html?tab=device` 激活设备档案标签。
4. 侧栏逐页点击：内容区局部替换、顶栏与侧栏不重载、浏览器前进/后退正常、无重复事件（连续切换后再点刷新/查询只触发一次）。
5. 趋势页：直接打开与从主区域切入均能出图；悬停联动准星与提示；预设/自定义/翻页/精度/导出 CSV 正常；图表窗口 resize 正常。
6. 主区域：指标卡、仪表盘、迷你趋势线、阈值条、控制面板、指令下发与状态轮询、阈值保存、设备档案保存、令牌弹窗正常。
7. 告警页：当前告警、筛选、历史列表；模拟新告警时横幅出现，「查看」跳转告警页；已读记录写入 localStorage。
8. 报表页：日报/月报、日期范围、查询、导出 CSV。
9. 标签页切到后台再回来：Network 面板在隐藏期间不再出现 5 秒刷新与 10 秒告警轮询请求，切回后立刻补发一次刷新。
10. 全程浏览器控制台无报错、无 404/模块加载错误。

## 风险与取舍

- **ES Module 需要 HTTP(S) 且 MIME 正确**：`file://` 直接打开不再可用（README 本来就要求静态服务器）；Windows 下静态服务器 MIME 是主要坑，验证第 1 步先确认。
- **首屏短暂空白**：外壳由 JS 注入，用 `visibility: hidden` 遮住未组装的内容区；若脚本加载失败页面会保持空白（整站本就依赖 JS，可接受）。
- **模块缓存**：入口 `app.js?v=23` 带版本；被导入的子模块不带 query，更新依赖浏览器 ETag/Last-Modified 或强刷。
- **文件仍按页面共享一个状态对象**：`state.page` 取代全局 `currentPage`，跨模块共享可变状态是有意保留的现状，不在本次整改范围内。
