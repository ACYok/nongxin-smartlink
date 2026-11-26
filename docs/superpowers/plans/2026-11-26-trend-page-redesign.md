# 历史趋势页重设计：两列网格 + 巡检优先控件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把历史趋势页重做成巡检优先的两列网格趋势图：五项指标同时可见、预设优先的时间范围、默认自动的聚合粒度、带极值时间的纯数据统计表，由用户自行判断。

**Architecture:** 纯前端改造。`trend.html` 换成工具条 + 2×3 网格 + 统计表；`main.js` 为每个指标建一个 ECharts 实例、共享同一时间范围，用自定义十字准星/浮层提示联动五图；统计表基于当前 `historyRows` 在前端计算，移除对 `/api/data/summary` 的依赖与旧的三轴叠加图。后端不动。

**Tech Stack:** 原生 HTML/CSS/JS；ECharts 5.4.3（CDN）；Flask 后端仅作为数据源。

**Spec:** `docs/superpowers/specs/2026-11-26-trend-page-redesign-design.md`

## Global Constraints

- 不改后端任何文件；不改数据库；不引入新依赖。
- 仓库无测试框架、无 lint（见 `AGENTS.md`）：验证靠浏览器手动操作 + 控制台 + Network 面板。
- UI 文案全中文；提交信息遵循 Conventional Commits（`feat: 中文简述`），一个任务一个 commit，只提交本任务涉及文件。
- 前端不再请求 `/api/data/summary`；后端接口保留。
- 预设固定为 `24h|3d|7d|30d`，默认 `3d`；粒度取值固定为 `auto|raw|1m|10m|1h|1d`，默认 `auto`。
- 主区域、数据报表、告警、配置页行为不得改变。
- 不做正常/异常、上升/下降等判断性提示。
- 修改 `trend.html` 时把 `style.css` / `main.js` 的版本号从 `?v=16` 提到 `?v=17`；手动验证时强制刷新缓存。
- 统计表与图表使用同一份 `state.historyRows`，不得另拉数据。

## Review Focus

- 悬停某一图时，五张图的准星必须落在**同一时间索引**上；CO₂ 为空的桶不能让索引错位或抛错。
- 自定义起止为空或 `start >= end` 时只 toast 报错、**不发请求**、不残留上一区间数据。
- 翻页不得越过「最新」：已在最新时 `▶` 禁用；翻页后 `回到最新` 能恢复最近一次预设。
- 统计表：聚合行按 `sample_count` 加权求平均；CO₂ 空值跳过、数据点数少于其他指标；空区间全部显示 `--`。
- 页面内导航切走再回来：图表实例销毁重建、事件不重复绑定；绝对窗口（翻页/自定义）下自动刷新**不**拉历史。

---

### Task 1: 趋势页骨架、网格容器与样式

**Files:**
- Modify: `frontend/pages/trend.html`（`#view-trend` 区块，约 128–193 行）
- Modify: `frontend/css/style.css`（图表区样式，约 472–548 行；响应式区块约 780–795 行）
- Modify: `frontend/js/main.js`（`initPageModules` 约 121–137 行；新增 `buildTrendGrid`）

**Interfaces:**
- Consumes: `METRICS`（`main.js` 顶部，含 key/label/color/unit/decimals）。
- Produces: DOM 契约，供后续任务使用：
  - 工具条：`#history-range .range-btn[data-preset]`、`#custom-range-toggle`、`#range-popover`、`#history-start`、`#history-end`、`#history-query`、`#history-prev`、`#history-next`、`#history-latest`、`#history-range-label`、`#granularity-toggle`、`#granularity-current`、`#granularity-menu .granularity-item[data-granularity]`
  - 网格：`#trend-grid`，由 `buildTrendGrid()` 生成五个 `.trend-cell[data-metric]`，每个含 `#trend-latest-<key>`、`#trend-chart-<key>`（内含 `.trend-crosshair[hidden]` 与 `#trend-empty-<key>`）
  - 统计表：`#trend-stats-body`、`.trend-stats-note`
  - `buildTrendGrid(): void`

- [ ] **Step 1: 替换 `trend.html` 的 `#view-trend` 内容**

保留顶栏、侧栏、设置弹窗、toast 与页面底部 ECharts 加载脚本；只替换 `.page-shell` 内的视图区。目标结构：

```html
<section class="view-section is-active" id="view-trend">
  <section class="panel chart-panel reveal">
    <div class="section-head">
      <div>
        <p class="section-eyebrow">HISTORY TREND</p>
        <h2>历史趋势与分析</h2>
      </div>
      <button id="export-history" class="btn btn-ghost" type="button">导出 CSV</button>
    </div>

    <div class="trend-toolbar">
      <div class="range-switch" id="history-range">
        <button type="button" class="range-btn" data-preset="24h">24小时</button>
        <button type="button" class="range-btn" data-preset="3d">3天</button>
        <button type="button" class="range-btn" data-preset="7d">7天</button>
        <button type="button" class="range-btn" data-preset="30d">30天</button>
      </div>

      <div class="custom-range">
        <button id="custom-range-toggle" class="btn btn-ghost" type="button" aria-expanded="false">自定义 ▾</button>
        <div class="range-popover" id="range-popover" hidden>
          <label class="range-field"><span>起</span><input type="datetime-local" id="history-start" class="date-input"></label>
          <label class="range-field"><span>止</span><input type="datetime-local" id="history-end" class="date-input"></label>
          <button id="history-query" class="btn btn-primary" type="button">应用</button>
        </div>
      </div>

      <div class="range-pager">
        <button id="history-prev" class="btn btn-ghost btn-icon" type="button" title="上一段">◀</button>
        <button id="history-next" class="btn btn-ghost btn-icon" type="button" title="下一段">▶</button>
      </div>

      <div class="history-range-text">
        <span id="history-range-label">--</span>
        <span class="granularity-wrap">
          <button id="granularity-toggle" class="granularity-btn" type="button" aria-expanded="false">精度 <b id="granularity-current">--</b> ▾</button>
          <div class="granularity-menu" id="granularity-menu" hidden>
            <button type="button" class="granularity-item" data-granularity="auto"><span>自动</span><small>按范围选择</small></button>
            <button type="button" class="granularity-item" data-granularity="raw"><span>原始采样</span><small>长区间仅返回最后 600 条</small></button>
            <button type="button" class="granularity-item" data-granularity="1m"><span>1 分钟</span></button>
            <button type="button" class="granularity-item" data-granularity="10m"><span>10 分钟</span></button>
            <button type="button" class="granularity-item" data-granularity="1h"><span>1 小时</span></button>
            <button type="button" class="granularity-item" data-granularity="1d"><span>1 天</span></button>
          </div>
        </span>
        <button id="history-latest" class="btn btn-ghost" type="button" hidden>回到最新</button>
      </div>
    </div>

    <div class="trend-grid" id="trend-grid">
      <div class="trend-hover-tip" id="trend-hover-tip" hidden></div>
    </div>

    <div class="trend-stats">
      <table>
        <thead>
          <tr><th>指标</th><th>平均</th><th>最低</th><th>最高</th><th>最新</th><th>数据点</th></tr>
        </thead>
        <tbody id="trend-stats-body"></tbody>
      </table>
    </div>
    <p class="trend-stats-note">统计基于当前精度</p>
  </section>
  <footer class="foot">…保持原样…</footer>
</section>
```

同时删除 `#metric-toggles`、`#history-chart`、`#analysis-list`、`.insight-grid` 整块。把 `style.css?v=16` 与 `main.js?v=16` 改为 `?v=17`。

- [ ] **Step 2: 加新 CSS，删除旧图表/概览卡样式**

新增（使用现有 CSS 变量，数值按下表）：

```css
.trend-toolbar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
.custom-range, .granularity-wrap { position:relative; }
.range-pager { display:flex; gap:4px; }
.history-range-text { margin-left:auto; display:flex; align-items:center; gap:8px; font-family:var(--mono); font-size:12px; color:var(--text-faint); flex-wrap:wrap; }
.range-popover { position:absolute; top:calc(100% + 8px); left:0; z-index:20; display:flex; gap:8px; align-items:center; padding:12px; border:1px solid var(--line-strong); border-radius:12px; background:var(--panel-solid, #101a14); box-shadow:var(--shadow); }
.range-field { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--text-faint); }
.granularity-btn { border:1px solid var(--line); border-radius:8px; background:rgba(255,255,255,.03); color:var(--text); font:12px/1 var(--mono); padding:5px 8px; cursor:pointer; }
.granularity-btn b { color:var(--accent); font-weight:700; }
.granularity-menu { position:absolute; top:calc(100% + 6px); right:0; z-index:20; width:190px; padding:5px; border:1px solid var(--line-strong); border-radius:10px; background:var(--panel-solid, #101a14); box-shadow:var(--shadow); }
.granularity-item { width:100%; display:flex; justify-content:space-between; gap:8px; padding:7px 9px; border:0; border-radius:6px; background:transparent; color:var(--text-faint); font-size:12px; cursor:pointer; text-align:left; }
.granularity-item small { color:var(--text-faint); font-size:10px; font-family:var(--mono); }
.granularity-item.is-active { background:rgba(143,227,136,.12); color:var(--text); }
.trend-grid { position:relative; display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; }
.trend-cell { border:1px solid var(--line); border-radius:14px; background:rgba(255,255,255,.02); padding:12px 14px 8px; min-width:0; }
.trend-cell-head { display:flex; justify-content:space-between; align-items:baseline; gap:8px; margin-bottom:6px; }
.trend-cell-name { font-size:13px; font-weight:700; }
.trend-cell-latest { font-family:var(--mono); font-size:13px; color:var(--text); }
.trend-chart { position:relative; height:150px; }
.trend-crosshair { position:absolute; top:0; bottom:0; width:0; border-left:1px dashed rgba(143,227,136,.45); pointer-events:none; z-index:2; }
.trend-empty { position:absolute; inset:0; display:flex; align-items:center; justify-content:center; color:var(--text-faint); font-size:12px; pointer-events:none; z-index:1; }
.trend-empty[hidden] { display:none; }
.trend-legend { border:1px solid var(--line); border-radius:14px; padding:12px 14px; display:grid; gap:8px; align-content:center; font-size:12px; color:var(--text-faint); }
.trend-legend .row { display:flex; justify-content:space-between; gap:10px; }
.trend-legend i { display:inline-block; width:10px; height:2px; border-radius:2px; margin-right:6px; vertical-align:middle; }
.trend-hover-tip { position:absolute; z-index:30; pointer-events:none; padding:8px 10px; border:1px solid var(--line-strong); border-radius:10px; background:rgba(13,21,17,.97); font:10px/1.6 var(--mono); color:var(--text); box-shadow:var(--shadow); }
.trend-hover-tip[hidden] { display:none; }
.trend-hover-tip .tt-row { display:flex; align-items:center; gap:6px; }
.trend-hover-tip .tt-row i { width:8px; height:2px; border-radius:2px; }
.trend-hover-tip .tt-row b { margin-left:auto; padding-left:12px; }
.trend-stats { margin-top:16px; border:1px solid var(--line); border-radius:14px; overflow:hidden; }
.trend-stats table { width:100%; border-collapse:collapse; }
.trend-stats th { text-align:left; font-size:11px; font-weight:500; color:var(--text-faint); padding:8px 12px; border-bottom:1px solid var(--line); }
.trend-stats td { font-size:12px; color:var(--text); padding:7px 12px; border-bottom:1px solid rgba(255,255,255,.04); }
.trend-stats tr:last-child td { border-bottom:0; }
.trend-stats td.num { font-family:var(--mono); }
.trend-stat-time { display:block; font-size:10px; color:var(--text-faint); font-family:var(--mono); }
.trend-stat-name i { display:inline-block; width:10px; height:2px; border-radius:2px; margin-right:6px; vertical-align:middle; }
.trend-stats-note { margin:6px 2px 0; font-size:11px; color:var(--text-faint); }
@media (max-width:900px) { .trend-grid { grid-template-columns:1fr; } }
```

删除：`.metric-toggles`、`.mtoggle`、`.mtoggle i`、`.mtoggle.is-on`、`.chart`、`.analysis-list`、`.analysis-item` 及其子规则、`.insight-grid`、`.insight-card`、`.insight-label`、`.insight-label.co2`、`.insight-value`、`.insight-card small`；并移除响应式区块里对 `.analysis-list` / `.insight-grid` 的引用（`.metrics-grid` 保留）。

- [ ] **Step 3: 在 `main.js` 增加 `buildTrendGrid()` 并接入初始化**

`buildTrendGrid(): void` 把 `#trend-grid` 的 `innerHTML` 设为五个指标格 + 图例（保留已有的 `#trend-hover-tip` 节点，或重新插入并保持 id）：

```js
function buildTrendGrid() {
    const grid = document.getElementById("trend-grid");
    if (!grid) return;
    const cells = METRICS.map((metric) => `
        <article class="trend-cell" data-metric="${metric.key}">
            <header class="trend-cell-head">
                <span class="trend-cell-name">${metric.label}</span>
                <strong class="trend-cell-latest" id="trend-latest-${metric.key}">--</strong>
            </header>
            <div class="trend-chart" id="trend-chart-${metric.key}">
                <span class="trend-crosshair" hidden></span>
                <span class="trend-empty" id="trend-empty-${metric.key}" hidden>当前范围暂无数据</span>
            </div>
        </article>
    `).join("");
    const legend = `
        <aside class="trend-legend">
            ${METRICS.map((m) => `<span class="row"><span><i style="background:${m.color}"></i>${m.label}</span></span>`).join("")}
            <span>虚线 · 阈值　　没有数据的时间段留空，不连线</span>
        </aside>`;
    grid.innerHTML = `<div class="trend-hover-tip" id="trend-hover-tip" hidden></div>${cells}${legend}`;
}
```

`initPageModules()` 的 `currentPage === "trend"` 分支：把 `buildMetricToggles()` 换成 `buildTrendGrid()`，保留 `syncHistoryControls()` 与 `ensureEcharts` 调用（旧逻辑此时仍能安全空转）。同时删除 `bindContentEvents` 中旧的趋势控件绑定四段（`.range-btn[data-hours]`、起止输入 `change`、`#history-query`、`#history-granularity .chip`，约 422–454 行）；本任务不添加新绑定，控件暂不响应，Task 2 再接。

- [ ] **Step 4: 浏览器验证**

启动后端与 `cd frontend && python -m http.server 8000`，登录后打开 `pages/trend.html`：

1. 工具条显示预设、自定义按钮、翻页、范围占位 `--`、精度按钮；五张空格子带指标名与 `--`，下方统计表只有表头。
2. 控制台无新增报错；此时点击预设/精度无反应属正常（下一步接线）。
3. 宽度缩到 900px 以下，网格变单列、工具条换行不溢出。
4. 主区域、报表、告警、配置页打开正常。

- [ ] **Step 5: Commit**

```bash
git add frontend/pages/trend.html frontend/css/style.css frontend/js/main.js
git commit -m "feat: 重做历史趋势页布局骨架"
```

---

### Task 2: 时间范围与精度控件、历史请求接线

**Files:**
- Modify: `frontend/js/main.js`（state 约 45–73 行；`initPageModules` 121–137；`bindContentEvents` 422–454；`refreshDashboard` 618–685；`refreshHistoryAndSummary` 687–721；时间辅助函数 1894–1935）

**Interfaces:**
- Consumes: Task 1 的 DOM；`/api/data/history` 的 `start_time`/`end_time`/`granularity` 参数与 `filters.granularity` 回填；`toDateTimeInput`、`toApiTime`、`pad2` 现有辅助函数。
- Produces:
  - 常量：`TREND_PRESETS = { "24h":24, "3d":72, "7d":168, "30d":720 }`；`GRANULARITY_SHORT_LABELS = { auto:"自动", raw:"原始采样", "1m":"每1分钟", "10m":"每10分钟", "1h":"每1小时", "1d":"每1天" }`
  - state 新增：`historyPreset: "3d"`、`historyLastPreset: "3d"`、`historyAtLatest: true`、`historyStart: ""`、`historyEnd: ""`、`historyEffectiveGranularity: "auto"`、`historyCharts: []`；删除 `historyMode`、`historyGranularity` 保留、`chart` 与 `hiddenMetrics` 暂留到 Task 6
  - 函数：
    - `currentTrendWindow(): { startValue: string, endValue: string }`
    - `syncTrendControls(): void`
    - `renderTrendRangeLabel(win): void`
    - `setTrendPreset(preset: string): Promise<void>`
    - `applyCustomTrendRange(): Promise<void>`
    - `shiftTrendWindow(direction: -1|1): Promise<void>`
    - `backToLatestTrend(): Promise<void>`
    - `selectTrendGranularity(mode: string): Promise<void>`
    - `updateGranularityLabel(): void`
    - `refreshTrendHistory(): Promise<void>`
    - `updateTrendCells(rows: object[]): void`
    - `lastValue(rows: object[], key: string): number|null`

- [ ] **Step 1: 改 state 与常量**

在 `state` 中删除 `historyMode`，加入上列字段（`historyHours: 24` 保留，主区域仍用）。在 `METRICS` 附近新增 `TREND_PRESETS` 与 `GRANULARITY_SHORT_LABELS`。

- [ ] **Step 2: 实现时间窗口与控件同步函数**

放在现有 `toApiTime` 之后：

- `currentTrendWindow()`：若 `state.historyPreset && state.historyAtLatest`，取 `hours = TREND_PRESETS[state.historyPreset]`，`end = new Date()`，`start = new Date(end - hours*3600*1000)`，返回 `{startValue: toDateTimeInput(start), endValue: toDateTimeInput(end)}`；否则返回 `{startValue: state.historyStart, endValue: state.historyEnd}`。
- `renderTrendRangeLabel(win)`：`#history-range-label` 写入 `` `${fmt(win.startValue)} → ${fmt(win.endValue)}` ``，`fmt` 把 `YYYY-MM-DDTHH:mm` 截成 `MM-DD HH:mm`（`v.slice(5,10) + " " + v.slice(11,16)`）；空值显示 `--`。
- `syncTrendControls()`：取 `currentTrendWindow()` 写回 `state.historyStart/End`；调用 `renderTrendRangeLabel`；预设按钮 `.is-active` 仅当 `state.historyAtLatest && btn.dataset.preset === state.historyPreset`；`#history-latest.hidden = state.historyAtLatest`；`#history-next.disabled = state.historyAtLatest`；粒度菜单项 `.is-active` 匹配 `state.historyGranularity`；调用 `updateGranularityLabel()`；把窗口值写进两个 `datetime-local`。
- `updateGranularityLabel()`：`#granularity-current.textContent = GRANULARITY_SHORT_LABELS[state.historyEffectiveGranularity] || state.historyEffectiveGranularity`。
- `setTrendPreset(preset)`：设 `historyPreset/historyLastPreset = preset`、`historyAtLatest = true`；`syncTrendControls()`；`await refreshTrendHistory()`。
- `applyCustomTrendRange()`：读两个输入；空 → `showToast("请填写起止时间","error")` 返回；`start >= end` → `showToast("起始时间必须早于结束时间","error")` 返回；设 `historyStart/End`、`historyPreset = null`、`historyAtLatest = false`；关弹层；`syncTrendControls()`；`await refreshTrendHistory()`。
- `shiftTrendWindow(direction)`：取窗口，`new Date(startValue)` / `new Date(endValue)` 计算 `span`，起止各平移 `direction * span`，写回 `historyStart/End`，`historyPreset = null`、`historyAtLatest = false`，`syncTrendControls()`，`await refreshTrendHistory()`。
- `backToLatestTrend()`：`historyPreset = historyLastPreset || "3d"`、`historyAtLatest = true`，`syncTrendControls()`，`await refreshTrendHistory()`。
- `selectTrendGranularity(mode)`：设 `historyGranularity = mode`，关菜单，`syncTrendControls()`，`await refreshTrendHistory()`。

- [ ] **Step 3: 实现历史请求与单元格最新值**

- `lastValue(rows, key)`：从后往前找第一个 `row[key] != null` 的数值；没有返回 `null`。
- `updateTrendCells(rows)`：对每个 `METRICS` 项，写 `#trend-latest-<key>` 为 `--` 或 `${value.toFixed(metric.decimals)}${metric.unit}`。
- `refreshTrendHistory()`：无 `state.selectedDeviceId` 直接返回；取窗口并校验（空/颠倒同上 toast 且返回）；`apiGet("/data/history", { device_id, start_time: toApiTime(startValue), end_time: toApiTime(endValue), granularity: state.historyGranularity, limit: 600 })`；失败 toast；成功时 `state.historyEffectiveGranularity = payload.filters?.granularity || "raw"`，`renderTrendRangeLabel`，`updateGranularityLabel`，`applyHistory(payload.data?.rows || [])`。
- 修改 `applyHistory(rows)`：`state.historyRows = rows`；`currentPage === "trend"` 时调用 `updateTrendCells(rows)`（Task 3/5 再追加图表与统计）；否则保持 `renderSparklines()` + `renderThresholdBars(latestValues())`。

- [ ] **Step 4: 替换事件绑定**

在 `bindContentEvents` 中（旧趋势控件绑定已在 Task 1 删除）添加新绑定：

- `#history-range .range-btn` → `setTrendPreset(btn.dataset.preset)`
- `#custom-range-toggle` → 切换 `#range-popover` 的 `hidden` 与 `aria-expanded`；打开时用当前窗口填两个输入
- `#history-query` → `applyCustomTrendRange()`；两个输入 `keydown` 为 Enter 时同样调用
- `#history-prev` → `shiftTrendWindow(-1)`；`#history-next` → `shiftTrendWindow(1)`
- `#history-latest` → `backToLatestTrend()`
- `#granularity-toggle` → 切换 `#granularity-menu` 的 `hidden` 与 `aria-expanded`
- `#granularity-menu .granularity-item` → `selectTrendGranularity(item.dataset.granularity)`

在 `bindShellEvents()`（只绑定一次）里加 `document` 的 `click` 与 `keydown` 监听：点击不在 `.custom-range` / `.granularity-wrap` 内则关闭对应弹层；`Escape` 关闭两个弹层。

- [ ] **Step 5: 改 `refreshDashboard` 与初始化，移除 summary 请求**

`refreshDashboard`：

- 删除 `/data/summary` 请求与 `applySummary` 调用；`Promise.all` 少一项。
- 趋势页：仅当 `state.historyPreset && state.historyAtLatest` 时按 `currentTrendWindow()` 拉 `/data/history`（参数同上），并 `renderTrendRangeLabel(win)`；绝对窗口（翻页/自定义）时不请求 history。拿到结果后更新 `historyEffectiveGranularity`、`updateGranularityLabel`，再 `applyHistory(rows)`。
- 非趋势页：保持 `{ ...params, hours: state.historyHours, limit: 600 }` 不变。

`initPageModules` 趋势分支：`buildMetricToggles()` 已替换为 `buildTrendGrid()`；把 `syncHistoryControls()` 改为 `syncTrendControls()`。

- [ ] **Step 6: 浏览器验证**

1. 打开趋势页：默认「3天」高亮，范围文字为最近三天，精度显示「每10分钟」；五格显示最新值。
2. 点 24小时 / 7天 / 30天：范围、图表数据、精度档位随之更新；Network 只有 `/data/history`，**没有** `/data/summary`。
3. 自定义：选一个含数据的区间点「应用」→ 弹层关闭、预设取消高亮、数据更新；起止颠倒或留空 → toast 且 Network 无新请求。
4. 翻页：`◀` 窗口前移一页、预设取消高亮、「回到最新」出现；`▶` 在最新时禁用；点「回到最新」恢复 3 天。
5. 翻页或自定义后停留 30 秒：Network 不再出现 history（只有 status/realtime/threshold/alerts）。
6. 精度菜单六项切换：当前项高亮，范围后文字随之变化；「原始采样」项能看到「长区间仅返回最后 600 条」说明。
7. 反复 趋势 ↔ 主区域 切换后点预设：只发一次请求（事件未重复绑定）。

- [ ] **Step 7: Commit**

```bash
git add frontend/js/main.js
git commit -m "feat: 历史趋势页接入预设时间范围与精度控件"
```

---

### Task 3: 五指标网格趋势图渲染

**Files:**
- Modify: `frontend/js/main.js`（新增图表函数；`applyHistory`、`applyThreshold`、`navigateTo`、resize 监听）

**Interfaces:**
- Consumes: Task 2 的 `state.historyRows`、`state.historyCharts`、`state.threshold`、`thresholdLines(metric)`。
- Produces:
  - `initTrendCharts(): void` — 为五个 `#trend-chart-<key>` 建实例，push `{ key, metric, instance }` 到 `state.historyCharts`
  - `renderTrendCharts(): void`
  - `trendChartOption(metric: object, rows: object[]): object`
  - `disposeTrendCharts(): void`
  - `resizeTrendCharts(): void`

- [ ] **Step 1: 实现图表初始化与销毁**

`initTrendCharts()`：`if (!window.echarts || state.historyCharts.length) return;` 遍历 `METRICS`，取 `#trend-chart-<key>`，存在则 `echarts.init(el)` 并 push。`disposeTrendCharts()`：逐个 `instance.dispose()` 后清空数组。`resizeTrendCharts()`：逐个 `instance.resize()`（实例不存在时直接返回）。

- [ ] **Step 2: 实现 `trendChartOption(metric, rows)` 与 `renderTrendCharts()`**

`trendChartOption` 返回：`animationDuration: 250`、`grid: { left:8, right:10, top:10, bottom:20, containLabel:true }`、`tooltip: { show:false }`、category X 轴（`data: rows.map(r => r.server_time)`、`boundaryGap:false`、`axisLabel` 用 `formatter: v => v.slice(5,16)`、`hideOverlap:true`、fontSize 10）、数值 Y 轴（`scale:true`、`splitNumber:2`、fontSize 10、`splitLine` 用现有低透明线色）、单条 line series：`smooth:false`、`symbol:"none"`、`connectNulls:false`、`lineStyle:{width:1.6,color:metric.color}`、`data: rows.map(r => r[metric.key] == null ? null : Number(r[metric.key]))`。当 `state.threshold` 存在且 `thresholdLines(metric).length` 时，附加 `markLine: { symbol:"none", silent:true, animation:false, data: thresholdLines(metric) }`。

`renderTrendCharts()`：无实例直接返回；对每个 `{metric, instance}`：`instance.setOption(trendChartOption(metric, state.historyRows), true)`；根据该指标是否存在非空值切换 `#trend-empty-<key>.hidden`。

- [ ] **Step 3: 接入生命周期**

- `applyHistory` 趋势分支：`updateTrendCells(rows)` 之后调用 `renderTrendCharts()`。
- `applyThreshold`（约 1019–1026 行）：把 `renderChart()` 换成 `renderTrendCharts()`。
- `initPageModules` 的 `ensureEcharts` 回调：`initTrendCharts(); renderTrendCharts();`（统计表在 Task 5 接）。
- `navigateTo`（约 178–183 行）：把销毁 `state.chart` 的逻辑换成 `disposeTrendCharts()`。
- `window.addEventListener("resize", ...)`：把 `if (state.chart) state.chart.resize()` 换成 `resizeTrendCharts()`。
- `initConfigTabs` 里的 `if (state.chart) state.chart.resize()` 删除。

- [ ] **Step 4: 浏览器验证**

1. 趋势页五张图都出线；颜色与图例一致；没有面积填充。
2. 阈值虚线出现在对应图（土壤/温湿度/光照/CO₂ 上下限）；改阈值后刷新页面，虚线更新。
3. CO₂ 有 `NULL` 的区间：曲线在该处断开，其他图正常。
4. 选一个无数据区间：五格显示「当前范围暂无数据」，不抛错。
5. 缩放窗口：五图跟随 resize；趋势 ↔ 主区域切换后图表重新出现且无控制台报错。

- [ ] **Step 5: Commit**

```bash
git add frontend/js/main.js
git commit -m "feat: 历史趋势改为五指标网格趋势图"
```

---

### Task 4: 五图共享十字准星与联动提示

**Files:**
- Modify: `frontend/js/main.js`（新增指针处理函数；`initPageModules` 绑定）

**Interfaces:**
- Consumes: Task 3 的 `state.historyCharts`；Task 1 的 `.trend-crosshair`、`#trend-hover-tip`。
- Produces:
  - `handleTrendPointer(event: MouseEvent): void`
  - `showTrendTooltip(row: object, event: MouseEvent): void`
  - `hideTrendPointer(): void`
  - `bindTrendPointer(): void`（在 `#trend-grid` 上绑定一次）

- [ ] **Step 1: 实现指针映射与准星**

在 `#trend-grid` 上绑定 `mousemove`、`mouseleave`、`click`（触屏）。处理算法：

```js
function handleTrendPointer(event) {
    const cell = event.target.closest(".trend-cell");
    const chartEl = cell && cell.querySelector(".trend-chart");
    if (!chartEl || !state.historyRows.length) return;
    const entry = state.historyCharts.find((c) => c.key === cell.dataset.metric);
    if (!entry) return;

    const rect = chartEl.getBoundingClientRect();
    const raw = entry.instance.convertFromPixel(
        { xAxisIndex: 0 },
        [event.clientX - rect.left, event.clientY - rect.top]
    );
    const index = Math.max(0, Math.min(state.historyRows.length - 1, Math.round(Array.isArray(raw) ? raw[0] : raw)));
    const px = entry.instance.convertToPixel({ xAxisIndex: 0 }, index);
    const percent = Math.max(0, Math.min(100, (px / rect.width) * 100));

    document.querySelectorAll("#trend-grid .trend-crosshair").forEach((line) => {
        line.hidden = false;
        line.style.left = `${percent}%`;
    });
    showTrendTooltip(state.historyRows[index], event);
}
```

`hideTrendPointer()`：隐藏全部 `.trend-crosshair` 与 `#trend-hover-tip`。`bindTrendPointer()` 用元素标记避免重复绑定（每次 `buildTrendGrid()` 重建后重新绑定一次即可，因为旧节点已移除）。

- [ ] **Step 2: 实现共享浮层提示**

`showTrendTooltip(row, event)`：内容为时间 + 五行 `指标：值单位`（`null` → `无数据`），颜色点用 `metric.color`；定位相对 `#trend-grid`：`left = clamp(鼠标 x - gridLeft + 12, 8, gridWidth - tipWidth - 8)`、`top = clamp(鼠标 y - gridTop + 12, 8, gridHeight - tipHeight - 8)`，写入 `style.left/top` 并去掉 `hidden`。用 `getBoundingClientRect()` 读浮层尺寸；先显示再测量或设 `visibility` 临时可见。

- [ ] **Step 3: 绑定与生命周期**

`initPageModules` 趋势分支在 `buildTrendGrid()` 之后调用 `bindTrendPointer()`。`navigateTo` 切页时旧 DOM 被替换，无需解绑；`buildTrendGrid()` 每次重建后重新绑定。

- [ ] **Step 4: 浏览器验证**

1. 鼠标在任意一张图上移动：五张图同时出现同一位置的竖向虚线；浮层显示该时刻五个数值。
2. CO₂ 断档时刻：浮层中 CO₂ 显示「无数据」，其余正常；准星不错位。
3. 鼠标移出网格：准星与浮层消失。
4. 只有 1 个数据点时悬停不报错、准星贴在该点。
5. 切到主区域再回趋势：悬停功能仍只响应一次（无重复浮层）。

- [ ] **Step 5: Commit**

```bash
git add frontend/js/main.js
git commit -m "feat: 历史趋势五图共享十字准星与联动提示"
```

---

### Task 5: 带极值时间的统计表

**Files:**
- Modify: `frontend/js/main.js`（新增统计函数；`applyHistory` 调用）

**Interfaces:**
- Consumes: `METRICS`；`state.historyRows`。
- Produces:
  - `computeMetricStats(rows: object[], metric: object): { avg: number|null, min: number|null, minTime: string|null, max: number|null, maxTime: string|null, latest: number|null, points: number }`
  - `renderTrendStats(rows: object[]): void`
  - `formatMetricNumber(value: number, metric: object): string`
  - `formatStatTime(serverTime: string): string`

- [ ] **Step 1: 实现 `computeMetricStats`**

算法（测试无法确定，按此实现）：

```js
let weightedSum = 0, weightSum = 0;
let min = null, minTime = null, max = null, maxTime = null;
let latest = null, points = 0;
for (const row of rows) {
    const raw = row[metric.key];
    if (raw == null) continue;
    const value = Number(raw);
    if (!Number.isFinite(value)) continue;
    const weight = row.sample_count != null ? Number(row.sample_count) : 1;
    weightedSum += value * weight;
    weightSum += weight;
    points += 1;
    if (min === null || value < min) { min = value; minTime = row.server_time; }
    if (max === null || value > max) { max = value; maxTime = row.server_time; }
    latest = value;
}
return {
    avg: weightSum ? weightedSum / weightSum : null,
    min, minTime, max, maxTime, latest, points,
};
```

严格 `<` / `>` 保证并列极值取最早出现的时间。

- [ ] **Step 2: 实现渲染与格式化**

`formatMetricNumber(value, metric)`：`value == null ? "--" : Number(value).toFixed(metric.decimals)`。
`formatStatTime(serverTime)`：`serverTime ? serverTime.slice(5,16) : ""`。
`renderTrendStats(rows)`：对每个 `METRICS` 生成一行写入 `#trend-stats-body`：

```html
<tr>
  <td class="trend-stat-name"><i style="background:${m.color}"></i>${m.label}</td>
  <td class="num">${avg}</td>
  <td class="num">${min}${minTime ? `<span class="trend-stat-time">${fmtTime}</span>` : ""}</td>
  <td class="num">${max}${maxTime ? `<span class="trend-stat-time">${fmtTime}</span>` : ""}</td>
  <td class="num">${latest}</td>
  <td class="num">${points || "--"}</td>
</tr>
```

数值带单位（`m.unit`），平均与极值用 `formatMetricNumber`。空区间时各数值列为 `--`。

- [ ] **Step 3: 接入 `applyHistory`**

趋势分支在 `updateTrendCells(rows)` / `renderTrendCharts()` 之后调用 `renderTrendStats(rows)`。`initPageModules` 的 `ensureEcharts` 回调里也补一次 `renderTrendStats(state.historyRows)`，覆盖图表异步初始化前的数据。

- [ ] **Step 4: 浏览器验证**

1. 任选一个有数据的 3 天区间：表内五行数值与图上目测一致；最低/最高下方有 `MM-DD HH:mm`。
2. 切到「原始采样」：数据点数变为原始样本数，极值时间落到具体采样点；切回自动档点数变为桶数。
3. 选一个 CO₂ 断档区间：CO₂ 数据点数少于其他指标，平均/极值跳过空值。
4. 无数据区间：五行全部 `--`，表格不报错。
5. 切换范围/粒度后表格与图同步更新，不残留旧值。

- [ ] **Step 5: Commit**

```bash
git add frontend/js/main.js
git commit -m "feat: 历史趋势新增带极值时间的统计表"
```

---

### Task 6: 清理旧代码与全站回归

**Files:**
- Modify: `frontend/js/main.js`（删除旧图表/统计/工具函数）
- Modify: `frontend/css/style.css`（若有遗留选择器）
- Verify: `frontend/pages/*.html`

**Interfaces:**
- Consumes: 前五个任务的最终实现。
- Produces: 无新增导出；删除以下不再使用的符号：
  - 函数：`initChart`、`renderChart`、`refreshHistoryAndSummary`、`applySummary`、`setInsight`、`formatTrendLabel`、`renderRangeHint`、`syncHistoryInputs`、`syncHistoryControls`、`trendWindow`、`setRangeButtonState`、`buildMetricToggles`、`hexA`
  - state：`chart`、`hiddenMetrics`、`historyMode`
  - `renderEmptyDashboard` 中对 `analysis-list` 与 `summary-*` 的复位
  - `initConfigTabs` 中已删除的 `state.chart` 引用（若 Task 3 未删净）

- [ ] **Step 1: 删除旧符号并全局搜索确认**

逐项删除后执行：

```bash
grep -rn "renderChart\|initChart\|applySummary\|setInsight\|formatTrendLabel\|renderRangeHint\|syncHistoryControls\|syncHistoryInputs\|setRangeButtonState\|buildMetricToggles\|hiddenMetrics\|state.chart\|analysis-list\|summary-temp" frontend/js frontend/pages frontend/css
```

Expected: 无输出（`state.chart` 的 `chart` 字段在其它页面无引用）。

- [ ] **Step 2: 清理 `renderEmptyDashboard` 与 CSS 残留**

删除 `setHtml("analysis-list", ...)` 与 `["summary-temp", ...].forEach(...)` 两段；`applyHistory([])` 仍保留（趋势页据此显示空态）。检查 `style.css` 中 `.chart`、`.analysis-*`、`.insight-*`、`.mtoggle*`、`.metric-toggles` 已无定义。

- [ ] **Step 3: 全站回归**

逐页验证（硬刷新）：

1. 主区域：指标卡、迷你趋势线、阈值条、远程控制、告警横幅正常；`/data/history` 仍按 24h 拉取。
2. 历史趋势：Task 2–5 的所有行为仍正常；Network 无 `/data/summary`；导出 CSV 的行数与当前图表范围一致，聚合行带 `sample_count`、原始行该列为空。
3. 数据报表：日/月切换、日期输入、导出正常（`/report/summary` 不受影响）。
4. 告警页：列表、筛选、已读逻辑正常。
5. 配置页：阈值历史、设备档案保存正常。
6. 登录/退出、页面内导航、浏览器前进后退正常；控制台无报错。

- [ ] **Step 4: Commit**

```bash
git add frontend/js/main.js frontend/css/style.css
git commit -m "refactor: 清理历史趋势旧图表与统计代码"
```

---

## 自检记录

- 规格覆盖：布局（Task 1/3）、时间范围与精度控件（Task 1/2）、五图渲染与阈值（Task 3）、共享准星与提示（Task 4）、统计表与极值时间（Task 5）、移除 summary 与旧代码（Task 2/6）、响应式（Task 1）、手动验证清单（各任务）。
- 类型一致性：`currentTrendWindow`、`refreshTrendHistory`、`applyHistory`、`renderTrendCharts`、`computeMetricStats`、`renderTrendStats`、`historyCharts` 在任务间名称与签名一致。
- 无测试框架下的替代验证：每个任务都有浏览器步骤与 Network/控制台断言，Task 6 有 grep 断言。
- Review Focus 五条分别由 Task 2（非法范围、翻页边界、自动刷新策略）、Task 4（索引对齐、空值）、Task 5（加权与空值统计）覆盖。
