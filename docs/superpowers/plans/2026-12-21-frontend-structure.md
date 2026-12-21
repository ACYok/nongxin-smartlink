# 前端结构改造 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把五个控制台页面的重复外壳收敛为一份运行时注入的 `shell.js`，把 2120 行的 `main.js` 拆成按职责划分的原生 ES Module，后端地址集中到 `config.js`，页面隐藏时暂停轮询。

**Architecture:** 保留五个独立 HTML 入口与现有 URL；每个 HTML 只留 `<head>`、`<body data-page>` 与自己的 `.view-section`，公共外壳由 `shell.js` 注入；`main.js` 逐步拆为 `config / state / ui / api / shell / trend / alerts / report / config-page / dashboard / app` 模块，最终 `app.js` 作为唯一入口，不引入构建工具。

**Tech Stack:** 原生 HTML / CSS / ES Module；ECharts 5.4.3（CDN 多源容错按需加载）；Flask 后端仅作数据源。

**Spec:** `docs/superpowers/specs/2026-12-21-frontend-structure-design.md`

## Global Constraints

- 不改后端任何文件、数据库、API 契约；不改 UI 样式、布局与文案（仅新增一条 `body[data-page]:not(.is-shell-ready) > .view-section { visibility: hidden; }`）。
- 不引入打包器、npm、TypeScript 或任何新依赖；`frontend/js/` 下全部为原生 ES Module。
- `API_BASE = (window.AGRI_API_BASE || "http://127.0.0.1:5000/api").replace(/\/$/, "")`，只定义在 `config.js`。
- localStorage key 不变：`agri_iot_admin_token`、`agri_iot_seen_alert_ids`、`agri_iot_session`、`agri_iot_auth_token`，统一在 `config.js` 导出。
- 所有 DOM `id` / `class` / `data-*` 契约、接口路径与参数、提示文案不变。
- 依赖方向单向：`config → state / ui / api → trend / alerts / report / config-page → dashboard → shell → app`；禁止反向导入。
- 每个任务结束删除 `main.js` 中已迁走的旧定义，不留兼容别名；`main.js` 在 Task 6 删除。
- 缓存版本：`style.css?v=23`、入口脚本 `?v=23`、`auth.js?v=5`。
- 提交信息遵循 Conventional Commits，一次提交一件事：Task 1~6 用 `refactor: 中文简述`，Task 7 用 `feat: 中文简述`。
- 每个任务完成后用 `node --input-type=module --check < <file>` 校验新增/修改的 JS 文件（退出码 0 为通过）。
- 仓库无测试框架：浏览器验证需先启动后端（`cd backend && python app.py`）与静态服务器（`cd frontend && python -m http.server 8000`），打开 `http://127.0.0.1:8000/pages/login.html`；改动后先强刷（Ctrl+F5）再查 DevTools Console 无报错。

## Review Focus

- 直接打开/刷新任一页面（含 `config.html?tab=device`）时外壳完整、内容区不先闪现在无外壳状态，侧栏高亮与配置子菜单展开正确。
- 局部导航反复切换（main → trend → report → main 等）后，设备切换、导出、阈值保存等事件只触发一次；浏览器前进/后退正常，旧趋势图实例已销毁。
- 趋势页 ECharts 在「直接打开 trend.html」与「从主区域局部切入」两条路径都能加载并渲染；CDN 全部失败时不抛异常。
- 未登录/退出登录跳转 `login.html`；已登录访问 `login.html` 跳 `main.html`；换后端地址只改 `config.js` 或设置 `window.AGRI_API_BASE`。
- 标签页隐藏期间自动刷新、告警轮询、指令轮询不再发请求；切回前台立即补一次且不重复叠加定时器。

---

### Task 0: 提交设计与计划文档

**Files:**
- Add: `docs/superpowers/specs/2026-12-21-frontend-structure-design.md`
- Add: `docs/superpowers/plans/2026-12-21-frontend-structure.md`

- [ ] **Step 1: 提交文档**

```bash
git add docs/superpowers/specs/2026-12-21-frontend-structure-design.md docs/superpowers/plans/2026-12-21-frontend-structure.md
git commit -m "docs: 新增前端结构改造设计与实施计划"
```

---

### Task 1: 基础模块与登录页迁移

**Files:**
- Create: `frontend/js/config.js`
- Create: `frontend/js/state.js`
- Create: `frontend/js/ui.js`
- Create: `frontend/js/api.js`
- Modify: `frontend/js/auth.js`
- Modify: `frontend/pages/login.html:85`

**Interfaces:**
- Produces（`config.js` 具名导出）：`API_BASE`、`TOKEN_STORAGE_KEY`、`SEEN_ALERTS_KEY`、`SESSION_KEY`、`AUTH_TOKEN_KEY`、`COMMAND_POLL_MS`、`COMMAND_POLL_LIMIT_MS`、`ALERT_POLL_MS`、`GAUGE_R`、`GAUGE_C`、`METRICS`、`REPORT_METRICS`、`TREND_PRESETS`、`GRANULARITY_SHORT_LABELS`。
- Produces（`state.js`）：`state` 对象，字段与原 `main.js` 中 `state` 完全一致，另加 `page: document.body.dataset.page || "main"`；`seenAlertIds`/`alertSeenInitialized`/`adminToken` 仍从 localStorage 初始化。
- Produces（`ui.js`）：`has(id)`、`showToast(message, type = "success")`、`isPercentValue(value)`、`isPercentRange(min, max)`、`formatDuration(seconds)`、`pad2(value)`、`getRangeLabel(hours)`。
- Produces（`api.js`）：`authHeaders(extra = {})`、`buildUrl(path, params = {})`、`apiGet(path, params = {})`、`apiSend(path, method, body)`；`buildUrl` 使用 `API_BASE`。
- Consumes（`auth.js`）：从 `./config.js` 导入 `API_BASE`、`SESSION_KEY`、`AUTH_TOKEN_KEY`。

- [ ] **Step 1: 创建 `config.js`**

把 `main.js` 第 6–34 行的常量原样迁入并加 `export`，外加 `SESSION_KEY = "agri_iot_session"`、`AUTH_TOKEN_KEY = "agri_iot_auth_token"`（来自 `auth.js`）。`API_BASE` 定义为：

```js
export const API_BASE = (window.AGRI_API_BASE || "http://127.0.0.1:5000/api").replace(/\/$/, "");
```

- [ ] **Step 2: 创建 `state.js`**

把 `main.js` 第 55–88 行的 `state` 对象迁入并加 `export`，顶部加 `import { SEEN_ALERTS_KEY, TOKEN_STORAGE_KEY } from "./config.js";`，对象内新增 `page: document.body.dataset.page || "main"`（放在 `toastTimer` 等现有字段之外，不改其他字段名）。

- [ ] **Step 3: 创建 `ui.js`**

迁入 `has`（51–53）、`isPercentValue`（1781–1783）、`isPercentRange`（1785–1787）、`formatDuration`（1789–1795）、`pad2`（1797–1799）、`getRangeLabel`（2104–2109）、`showToast`（2111–2120），全部具名导出。`showToast` 改为 `import { state } from "./state.js";` 并读写 `state.toastTimer`（与原全局行为一致）。

- [ ] **Step 4: 创建 `api.js`**

迁入 `authHeaders`、`buildUrl`、`apiGet`、`apiSend`（如 `main.js` 532–576），全部具名导出；`buildUrl` 里的 `BASE_URL` 改为 `API_BASE`；`authHeaders` 读 `state.adminToken`。

- [ ] **Step 5: 迁移 `auth.js` 与 `login.html`**

`auth.js` 顶部删掉 `AUTH_API_BASE / SESSION_KEY / AUTH_TOKEN_KEY` 三行，改为：

```js
import { API_BASE, SESSION_KEY, AUTH_TOKEN_KEY } from "./config.js";
```

`postJson` 中 `AUTH_API_BASE` 全部替换为 `API_BASE`。`login.html` 第 85 行改为：

```html
<script type="module" src="../js/auth.js?v=5"></script>
```

- [ ] **Step 6: 语法校验**

Run: `for f in config state ui api auth; do node --input-type=module --check < frontend/js/$f.js || exit 1; done`
Expected: 无输出、退出码 0。

- [ ] **Step 7: 浏览器验证**

强刷 `login.html`：退出登录后注册/登录进入 `main.html`；控制台页面功能与改造前一致；DevTools Console 无报错。

- [ ] **Step 8: 提交**

```bash
git add frontend/js/config.js frontend/js/state.js frontend/js/ui.js frontend/js/api.js frontend/js/auth.js frontend/pages/login.html
git commit -m "refactor: 抽出前端配置、状态、工具与请求模块"
```

---

### Task 2: 主脚本转为 ES Module 并接入基础模块

**Files:**
- Modify: `frontend/js/main.js`
- Modify: `frontend/pages/main.html:188-196`、`trend.html:223-250`、`report.html:186-192`、`alert.html:187-193`、`config.html:323-329`（各页底部内联脚本）

**Interfaces:**
- Consumes：`config.js` 的 `METRICS`、`REPORT_METRICS`、`GAUGE_R`、`GAUGE_C`、`TREND_PRESETS`、`GRANULARITY_SHORT_LABELS`、`TOKEN_STORAGE_KEY`、`SEEN_ALERTS_KEY`、`COMMAND_POLL_MS`、`COMMAND_POLL_LIMIT_MS`、`ALERT_POLL_MS`；`state.js` 的 `state`；`ui.js` 的 `has`、`showToast`、`isPercentValue`、`isPercentRange`、`formatDuration`、`pad2`、`getRangeLabel`；`api.js` 的 `authHeaders`、`buildUrl`、`apiGet`、`apiSend`。
- Produces：无新导出；`main.js` 内全局 `currentPage` 替换为 `state.page`。

- [ ] **Step 1: 给 `main.js` 加导入并删除已迁出定义**

文件顶部加上述 `import` 语句；删除已迁到 Task 1 模块的常量、`has`、`state`、`authHeaders/buildUrl/apiGet/apiSend`、`isPercentValue/isPercentRange/formatDuration/pad2/getRangeLabel/showToast` 定义。删除 `let currentPage = ...`，全文将 `currentPage` 替换为 `state.page`（包括 `navigateTo` 里的赋值与 `document.body.dataset.page` 同步）。保留 `requireSession`/`logout`/`updateSideNavState` 等尚未拆出的函数不动。

- [ ] **Step 2: 五个页面改用模块脚本**

每个页面底部内联 `<script>…</script>` 整块替换为：

```html
<script type="module" src="../js/main.js?v=23"></script>
```

`trend.html` 的 ECharts 多 CDN 内联加载一并删除——`main.js` 的 `ensureEcharts` 会在趋势页初始化时按需加载。

- [ ] **Step 3: 语法校验**

Run: `node --input-type=module --check < frontend/js/main.js`
Expected: 退出码 0。

- [ ] **Step 4: 浏览器验证**

依次直接打开/强刷 `main.html`、`trend.html`、`report.html`、`alert.html`、`config.html`：页面正常渲染，趋势页五图能出图（直接打开时经 `ensureEcharts` 加载 CDN），侧栏点击局部切换正常，Console 无报错。

- [ ] **Step 5: 提交**

```bash
git add frontend/js/main.js frontend/pages/main.html frontend/pages/trend.html frontend/pages/report.html frontend/pages/alert.html frontend/pages/config.html
git commit -m "refactor: 主脚本改为原生 ES Module 并复用基础模块"
```

---

### Task 3: 公共外壳注入

**Files:**
- Create: `frontend/js/shell.js`
- Modify: `frontend/js/main.js`（删除外壳相关函数，boot 时先调用 `renderShell()`）
- Modify: `frontend/css/style.css`（末尾追加一条规则）
- Modify: `frontend/pages/main.html`、`trend.html`、`report.html`、`alert.html`、`config.html`（删除公共外壳标记，CSS 版本提到 `?v=23`）

**Interfaces:**
- Produces（`shell.js`）：`renderShell()`、`updateSideNavState(url)`、`initSideNav()`、`requireSession()`、`logout()`、`startClock()`、`restoreAdminToken()`。
- `renderShell()` 行为：创建模板并把现有 `.view-section` 移入 `main.page-shell` 的 `[data-shell-slot]` 位置（页脚之前），注入后 `document.body.classList.add("is-shell-ready")` 并调用 `updateSideNavState(window.location.href)`。
- `shell.js` 只导入 `config.js`（`SESSION_KEY`、`AUTH_TOKEN_KEY`）、`state.js`、`ui.js`（`pad2`），不导入任何页面模块。

- [ ] **Step 1: 创建 `shell.js`**

模板内容取自 `main.html` 第 14–125 行与 158–186 行（背景场景、顶栏、离线/告警横幅、侧栏、页脚、设置弹窗、toast），差异处按如下统一：

- 侧栏五个链接与 `#config-sub` 都不带 `is-active`；`#config-sub` 初始 `hidden`，`config-sub` 展开由 `updateSideNavState` 处理（保持现有函数逻辑）。
- `.console-layout > main.page-shell` 内放 `<div data-shell-slot></div>` + `<footer class="foot">…</footer>`。
- `renderShell()` 用 `<template>` 解析上述 HTML，把 `document.querySelector(".view-section")` 通过 `slot.replaceWith(viewSection)` 移入模板，再 `document.body.prepend(fragment)`，最后加 `is-shell-ready` 类并调用 `updateSideNavState(window.location.href)`。
- 从 `main.js` 原样迁入 `updateSideNavState`（240–261）、`initSideNav`（508–524）、`requireSession`（90–104）、`logout`（106–110）、`startClock`（1738–1748）、`restoreAdminToken`（526–528）；`requireSession`/`logout` 中的字符串 key 改用从 `config.js` 导入的 `SESSION_KEY`/`AUTH_TOKEN_KEY`。

- [ ] **Step 2: 在 `main.js` 接入 `shell.js`**

顶部导入上述导出并删除 `main.js` 内对应旧定义；`window.addEventListener("load", …)` 回调第一行调用 `renderShell()`，再 `if (!requireSession()) return;`。`bindShellEvents` 中对 `initSideNav` 的调用保留（使用导入的函数）。

- [ ] **Step 3: 精简五个页面 HTML**

每页删掉 `.bg-scene`、`header.topbar`、`#offline-banner`、`#alert-banner`、`.console-layout` 的开闭标签与 `aside.sidebar`、`footer.foot`、`#settings-modal`、`#toast`；`<body>` 内只剩：

```html
<body data-page="main">
    <section class="view-section is-active" id="view-main">
        …原内容原样保留…
    </section>

    <script type="module" src="../js/main.js?v=23"></script>
</body>
```

五页 `<link rel="stylesheet" href="../css/style.css?v=22">` 改为 `?v=23`。

- [ ] **Step 4: 追加首屏占位样式**

`frontend/css/style.css` 末尾追加：

```css
/* 公共外壳注入完成前隐藏内容区，避免无外壳闪烁 */
body[data-page]:not(.is-shell-ready) > .view-section {
    visibility: hidden;
}
```

- [ ] **Step 5: 语法校验**

Run: `node --input-type=module --check < frontend/js/shell.js && node --input-type=module --check < frontend/js/main.js`
Expected: 退出码 0。

- [ ] **Step 6: 浏览器验证**

强刷五页：外壳完整、侧栏高亮正确、`config.html?tab=device` 展开配置子菜单并激活「设备档案」；点击侧栏局部切换、前进/后退正常；退出登录与已登录访问 `login.html` 跳转正常；全程 Console 无报错。

- [ ] **Step 7: 提交**

```bash
git add frontend/js/shell.js frontend/js/main.js frontend/css/style.css frontend/pages/main.html frontend/pages/trend.html frontend/pages/report.html frontend/pages/alert.html frontend/pages/config.html
git commit -m "refactor: 公共外壳改由 shell.js 统一注入"
```

---

### Task 4: 拆出历史趋势模块 `trend.js`

**Files:**
- Create: `frontend/js/trend.js`
- Modify: `frontend/js/main.js`

**Interfaces:**
- Consumes：`config.js` 的 `METRICS`、`TREND_PRESETS`、`GRANULARITY_SHORT_LABELS`；`state.js`；`ui.js` 的 `has`、`showToast`；`api.js` 的 `apiGet`。
- Produces（`trend.js` 具名导出）：`initTrendPage()`、`disposeTrendCharts()`、`resizeTrendCharts()`、`applyTrendHistory(rows)`、`renderTrendCharts()`、`refreshTrendHistory()`、`currentTrendWindow()`、`toApiTime(value)`、`renderTrendRangeLabel(win)`、`updateGranularityLabel()`、`exportHistoryCsv()`、`setTrendPreset(preset)`、`applyCustomTrendRange()`、`shiftTrendWindow(direction)`、`backToLatestTrend()`、`toggleCustomRange(force)`、`toggleGranularityMenu(force)`、`selectTrendGranularity(mode)`、`closeTrendPopovers()`。

- [ ] **Step 1: 创建 `trend.js`**

把 `main.js` 以下函数原样迁入并加 `export`（保持函数体与 DOM 契约不变）：`buildTrendGrid`（154–181，内部使用）、`ensureEcharts`（263–288，内部使用）、`initTrendCharts`/`trendChartOption`/`renderTrendCharts`/`disposeTrendCharts`/`resizeTrendCharts`/`bindTrendPointer`/`handleTrendPointer`/`showTrendTooltip`/`hideTrendPointer`/`thresholdLines`（1083–1267）、`exportHistoryCsv`（1546–1569）、`toDateTimeInput`/`toApiTime`/`currentTrendWindow`/`formatRangeTime`/`renderTrendRangeLabel`/`updateGranularityLabel`/`syncTrendControls`/`closeTrendPopovers`/`toggleCustomRange`/`toggleGranularityMenu`/`setTrendPreset`/`applyCustomTrendRange`/`shiftTrendWindow`/`backToLatestTrend`/`selectTrendGranularity`/`lastValue`/`updateTrendCells`/`computeMetricStats`/`formatMetricNumber`/`formatStatTime`/`renderTrendStats`/`refreshTrendHistory`（1801–2102）。其中仅供模块内部使用的函数不加 `export`。

新增两个导出函数：

```js
export function initTrendPage() {
    buildTrendGrid();
    bindTrendPointer();
    syncTrendControls();
    if (!state.historyAtLatest && state.historyStart && state.historyEnd) {
        refreshTrendHistory();
    }
    ensureEcharts(() => {
        initTrendCharts();
        renderTrendCharts();
        renderTrendStats(state.historyRows);
    });
}

export function applyTrendHistory(rows) {
    updateTrendCells(rows);
    renderTrendCharts();
    renderTrendStats(rows);
}
```

`refreshTrendHistory()` 成功后不再调用 `applyHistory`，改为：

```js
    state.historyEffectiveGranularity = result.payload.filters?.granularity || "raw";
    renderTrendRangeLabel(win);
    updateGranularityLabel();
    state.historyRows = result.payload.data?.rows || [];
    applyTrendHistory(state.historyRows);
```

- [ ] **Step 2: 更新 `main.js` 引用**

顶部从 `./trend.js` 导入所需函数，删除已迁走的定义。`initPageModules` 的 trend 分支改为 `if (state.page === "trend") initTrendPage();`。`applyHistory(rows)` 改为：

```js
function applyHistory(rows) {
    state.historyRows = rows;
    if (state.page === "trend") {
        applyTrendHistory(rows);
        return;
    }
    renderSparklines();
    renderThresholdBars(latestValues());
}
```

`bindContentEvents` 中趋势控件绑定、`bindShellEvents` 的 `resizeTrendCharts`/`toggleCustomRange`/`closeTrendPopovers`/`toggleGranularityMenu`、`navigateTo` 的 `disposeTrendCharts`、`applyThreshold` 的 `renderTrendCharts`、`refreshDashboard` 的 `updateGranularityLabel` 等均改为使用导入符号。

- [ ] **Step 3: 语法校验**

Run: `node --input-type=module --check < frontend/js/trend.js && node --input-type=module --check < frontend/js/main.js`
Expected: 退出码 0。

- [ ] **Step 4: 浏览器验证**

直接打开 `trend.html` 与从主区域局部切入趋势页：五图渲染、悬停十字准星联动、预设/自定义/翻页/回到最新/精度切换、统计表、导出 CSV、窗口缩放 resizing 均正常；切走再切回不报错、不重复绑定准星；Console 无报错。

- [ ] **Step 5: 提交**

```bash
git add frontend/js/trend.js frontend/js/main.js
git commit -m "refactor: 拆分历史趋势模块"
```

---

### Task 5: 拆出告警、报表与配置页模块

**Files:**
- Create: `frontend/js/alerts.js`
- Create: `frontend/js/report.js`
- Create: `frontend/js/config-page.js`
- Modify: `frontend/js/main.js`

**Interfaces:**
- Produces（`alerts.js`）：`renderActiveAlerts(alerts)`、`applyAlertHistory(rows)`、`refreshAlertHistory()`、`startAlertPoll()`、`pollAlerts()`、`closeAlertBanner()`、`markAlertsSeen(rows)`、`hideAlertBanner()`；内部 `showAlertBanner`、`updateAlertUnread`。依赖 `config.js` 的 `SEEN_ALERTS_KEY`/`ALERT_POLL_MS`/`METRICS`、`state.js`、`ui.js` 的 `formatDuration`、`api.js` 的 `apiGet`。
- Produces（`report.js`）：`setupReport()`、`refreshReport()`；内部 `applyReport`、`toDateInput`、`setReportRangeDefaults`、`exportReportCsv`。依赖 `config.js` 的 `REPORT_METRICS`、`state.js`、`ui.js` 的 `has`/`showToast`、`api.js` 的 `apiGet`。
- Produces（`config-page.js`）：`initConfigTabs()`；无 import。

- [ ] **Step 1: 创建 `alerts.js`**

迁入 `renderActiveAlerts`（1283–1301）、`applyAlertHistory`（1303–1330）、`startAlertPoll`/`pollAlerts`/`showAlertBanner`/`hideAlertBanner`/`updateAlertUnread`/`markAlertsSeen`/`closeAlertBanner`（1334–1403，跳过 `viewAlertsFromBanner`）；`refreshAlertHistory`（695–705）随迁。`viewAlertsFromBanner` 暂留 `main.js`，改为调用导入的 `markAlertsSeen`、`hideAlertBanner`。`SEEN_ALERTS_KEY`、`ALERT_POLL_MS` 从 `config.js` 导入。

- [ ] **Step 2: 创建 `report.js` 与 `config-page.js`**

`report.js` 迁入 `setupReport`、`toDateInput`、`setReportRangeDefaults`、`refreshReport`、`applyReport`、`exportReportCsv`（1573–1702）。`config-page.js` 迁入 `initConfigTabs`（479–505）。

- [ ] **Step 3: 更新 `main.js` 引用**

导入上述符号并删除旧定义；`bindContentEvents` 中 `export-history` 仍走 `exportHistoryCsv`（来自 `trend.js`，与告警筛选、报表、配置页相关的引用改为导入版本）；`initPageModules` 的 report/config 分支保持调用 `setupReport()`/`initConfigTabs()`。`bindShellEvents` 中的 `viewAlertsFromBanner` 仍调用本地函数。

- [ ] **Step 4: 语法校验**

Run: `for f in alerts report config-page main; do node --input-type=module --check < frontend/js/$f.js || exit 1; done`
Expected: 退出码 0。

- [ ] **Step 5: 浏览器验证**

告警页：当前告警、进行中/已恢复筛选、告警历史；主区域模拟新告警横幅出现，点「查看」可跳到告警页并标记已读。报表页：日报/月报切换、日期查询、导出 CSV。配置页：阈值/设备档案标签切换与 URL `?tab=` 同步。Console 无报错。

- [ ] **Step 6: 提交**

```bash
git add frontend/js/alerts.js frontend/js/report.js frontend/js/config-page.js frontend/js/main.js
git commit -m "refactor: 拆分告警、报表与配置页模块"
```

---

### Task 6: 拆出 `dashboard.js` 并收敛为 `app.js` 入口

**Files:**
- Create: `frontend/js/dashboard.js`
- Create: `frontend/js/app.js`（由剩余 `main.js` 改名整理）
- Delete: `frontend/js/main.js`
- Modify: `frontend/pages/{main,trend,report,alert,config}.html`（脚本 src 改为 `../js/app.js?v=23`）

**Interfaces:**
- Produces（`dashboard.js`）：`buildMetricCards()`、`loadDevices()`、`renderDeviceSelect()`、`refreshDashboard({ silent } = {})`、`sendCommand(command, params)`、`updateThreshold()`、`updateDeviceProfile()`、`scheduleAutoRefresh()`、`restartProgress()`；内部保留 `renderDeviceProfile`、`applyStatus`、`applyRealtime`、`applyThreshold`、`renderThresholdBars`、`renderSparklines`、`applyHistory`、`setConnectionState`、`applyWriteAvailability`、`renderEmptyDashboard`、`commandStatusLabel`、`renderControl`、`renderActuators`、`startCommandPoll`、`stopCommandPoll`、`pollCommandStatus`、`isTerminalCommand`、`setGauge`、`latestValues`、`applyThresholdHistory`、`renderHeroBadges`（`refreshAlertHistory` 归 `alerts.js`，不在本模块）。依赖 `config.js` 的 `METRICS`/`GAUGE_R`/`GAUGE_C`/`COMMAND_POLL_MS`/`COMMAND_POLL_LIMIT_MS`、`state.js`、`ui.js` 的 `has`/`showToast`/`isPercentValue`/`isPercentRange`/`getRangeLabel`、`api.js`、`trend.js` 的 `applyTrendHistory`/`renderTrendCharts`/`refreshTrendHistory`/`currentTrendWindow`/`toApiTime`/`updateGranularityLabel`/`renderTrendRangeLabel`、`alerts.js` 的 `renderActiveAlerts`/`applyAlertHistory`。
- Produces（`app.js`）：入口模块；导入 `config.js` 的 `TOKEN_STORAGE_KEY`、`state.js`、`ui.js` 的 `showToast`、`shell.js` 全部导出、`trend.js` 的 `initTrendPage`/`disposeTrendCharts`/`resizeTrendCharts`/`refreshTrendHistory`/`exportHistoryCsv`/`setTrendPreset`/`applyCustomTrendRange`/`shiftTrendWindow`/`backToLatestTrend`/`toggleCustomRange`/`toggleGranularityMenu`/`selectTrendGranularity`/`closeTrendPopovers`、`alerts.js` 的 `refreshAlertHistory`/`startAlertPoll`/`closeAlertBanner`/`markAlertsSeen`/`hideAlertBanner`、`report.js` 的 `setupReport`/`refreshReport`、`config-page.js` 的 `initConfigTabs`、`dashboard.js` 的 `buildMetricCards`/`loadDevices`/`renderDeviceSelect`/`refreshDashboard`/`sendCommand`/`updateThreshold`/`updateDeviceProfile`/`scheduleAutoRefresh`/`restartProgress`。`app.js` 保留 `bindEvents`/`bindShellEvents`/`bindContentEvents`/`bindLocalNavigation`/`navigateTo`/`initPageModules`/`viewAlertsFromBanner` 以及启动流程。

- [ ] **Step 1: 创建 `dashboard.js`**

从 `main.js` 迁入仪表盘相关全部函数（`buildMetricCards` 291–325、`loadDevices`/`renderDeviceSelect`/`refreshDashboard` 580–705、`setConnectionState`/`applyWriteAvailability`/`applyStatus`/`renderHeroBadges`/`renderControl`/`renderActuators`/`commandStatusLabel`/`sendCommand`/`startCommandPoll`/`stopCommandPoll`/`pollCommandStatus`/`isTerminalCommand` 707–927、`applyRealtime`/`setGauge`/`applyThreshold`/`latestValues`/`renderThresholdBars`/`renderSparklines` 931–1079、`renderDeviceProfile`/`updateThreshold`/`updateDeviceProfile` 1428–1542、`scheduleAutoRefresh`/`restartProgress`/`renderEmptyDashboard` 1706–1779），按 Interfaces 加导出/导入。函数体内的跨模块调用替换为导入符号（`refreshAlertHistory` 仅由 `app.js` 的筛选按钮绑定调用，`refreshDashboard` 内直接用 `applyAlertHistory`；`refreshTrendHistory`/`currentTrendWindow`/`toApiTime`/`updateGranularityLabel`/`renderTrendRangeLabel`/`applyTrendHistory` 来自 `trend.js`）。

- [ ] **Step 2: 生成 `app.js` 并删除 `main.js`**

剩余的 `main.js` 内容（入口启动、外壳/内容事件绑定、局部导航、`initPageModules`、`viewAlertsFromBanner`）改名为 `app.js`，清理已迁出的定义并补齐 Imports。`bindShellEvents` 中 `save-token` 处理器继续使用 `TOKEN_STORAGE_KEY`（从 `config.js` 导入）。`viewAlertsFromBanner` 留在 `app.js`，调用导入的 `markAlertsSeen`、`hideAlertBanner`、`renderDeviceSelect`、`refreshDashboard` 和本文件 `navigateTo`。删除 `frontend/js/main.js`。

- [ ] **Step 3: 五个页面改指 `app.js`**

每页底部脚本改为：

```html
<script type="module" src="../js/app.js?v=23"></script>
```

- [ ] **Step 4: 语法校验**

Run: `for f in config state ui api shell trend alerts report config-page dashboard app; do node --input-type=module --check < frontend/js/$f.js || exit 1; done`
Expected: 退出码 0。再确认 `grep -rn "main.js" frontend/` 无结果。

- [ ] **Step 5: 浏览器全量走查**

按 Review Focus 逐项验证：五页直接打开与局部导航、设备切换、阈值/设备档案保存、指令下发与轮询、告警横幅查看、报表导出、趋势页 ECharts 两种路径与准星联动、登录/退出/回跳；Console 无报错、Network 无 404。

- [ ] **Step 6: 提交**

```bash
git add frontend/js/dashboard.js frontend/js/app.js frontend/js/main.js frontend/pages/main.html frontend/pages/trend.html frontend/pages/report.html frontend/pages/alert.html frontend/pages/config.html
git commit -m "refactor: 拆分仪表盘模块并收敛为 app.js 入口"
```

---

### Task 7: 页面隐藏时暂停轮询

**Files:**
- Modify: `frontend/js/dashboard.js`（`scheduleAutoRefresh`、`pollCommandStatus`）
- Modify: `frontend/js/alerts.js`（`pollAlerts`）
- Modify: `frontend/js/app.js`（启动时绑定 `visibilitychange`）

**Interfaces:**
- Consumes：`dashboard.js` 的 `refreshDashboard`、`restartProgress`；`alerts.js` 的 `pollAlerts`。

- [ ] **Step 1: 在轮询回调中跳过隐藏状态**

`dashboard.js` 的 `scheduleAutoRefresh` 定时回调第一行加 `if (document.hidden) return;`；`pollCommandStatus` 函数第一行加 `if (document.hidden) return;`。`alerts.js` 的 `pollAlerts` 第一行加 `if (document.hidden) return;`。

- [ ] **Step 2: 切回前台立即刷新**

`app.js` 启动流程中（`bindEvents()` 之后）注册：

```js
document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (state.selectedDeviceId) {
        refreshDashboard({ silent: true });
        restartProgress();
    }
    pollAlerts();
});
```

- [ ] **Step 3: 语法校验**

Run: `for f in dashboard alerts app; do node --input-type=module --check < frontend/js/$f.js || exit 1; done`
Expected: 退出码 0。

- [ ] **Step 4: 浏览器验证**

打开主区域，观察 Network 面板每 5 秒有 `/device/status`、`/data/realtime` 等请求、每 10 秒有 `/alerts?status=active`；切到其他标签页/窗口保持 30 秒后切回：隐藏期间无上述周期性请求，切回瞬间各补发一次，之后恢复原节奏且请求不翻倍；Console 无报错。

- [ ] **Step 5: 提交**

```bash
git add frontend/js/dashboard.js frontend/js/alerts.js frontend/js/app.js
git commit -m "feat: 页面隐藏时暂停前端轮询"
```
