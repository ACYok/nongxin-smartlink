# 历史趋势自定义时间范围 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让历史趋势页支持自选起止时间点与聚合粒度，设备停机后可按任意区间复盘全部历史数据。

**Architecture:** 后端在 `utils/queries.py` 增加粒度解析与 SQL 桶聚合（`GROUP BY from_unixtime(floor(unix_timestamp()/N)*N)`），`/api/data/history` 新增 `granularity` 参数并保持旧调用兼容；前端趋势页工具区改为「预设 + 起止时间输入 + 查询 + 粒度 chip」，自定义范围下自动刷新不再重跑历史查询。

**Tech Stack:** Flask + Flask-SQLAlchemy + MySQL（PyMySQL）；原生 JS + ECharts 5。

**Spec:** `docs/superpowers/specs/2026-11-25-trend-custom-range-design.md`

## Global Constraints

- 不引入新依赖，不改数据库结构，不做数据迁移。
- 仓库无测试框架、无 lint（见 `AGENTS.md`）：后端用 `python -c` 断言与 `curl` 验证，前端用浏览器手动验证。
- 中文 UI 文案；提交信息遵循仓库 Conventional Commits 规范（`feat: 中文简述`）。
- `/api/data/history` 的 `hours` 参数与现有调用必须保持兼容；主区域（main.html）、报表页、告警页行为不得改变。
- 时间格式：前端输入 `YYYY-MM-DDTHH:MM`，调用接口时转成 `YYYY-MM-DD HH:MM:SS`；后端 `parse_dt` 已支持。
- 粒度取值固定为 `auto|raw|1m|10m|1h|1d`，桶宽分别 `None|60|600|3600|86400` 秒。
- 每条任务一个 commit，只提交本任务涉及的文件。

## Review Focus

- 起止时间颠倒、相等或未填：点「查询」应 toast 报错且**不发请求**，而不是返回整段数据或空图。
- 所选区间完全没数据：图显示「当前范围暂无历史数据」，统计卡显示等待态，不抛异常、不残留上一区间数据。
- 聚合桶里 CO₂ 全为 NULL：`co2_ppm` 为 `null`，图表断点、CSV 空单元格、统计接口不 500。
- auto 档位与桶对齐：24h 应落 10 分钟档、7d 落 1 小时档；桶起点分钟数对 10 分钟档必须能被 10 整除。
- 内容区局部导航（trend → main → trend）后：控件事件不重复叠加（一次点击只发一次请求），图表实例重建后仍能渲染。

---

### Task 1: 后端粒度解析纯函数

**Files:**
- Modify: `backend/utils/queries.py`

**Interfaces:**
- Produces:
  - `GRANULARITY_SECONDS: dict[str, int] = {"1m": 60, "10m": 600, "1h": 3600, "1d": 86400}`
  - `AUTO_TARGET_POINTS = 600`，`RAW_SAMPLE_SECONDS = 5`
  - `resolve_granularity(mode: str | None, span_seconds: float) -> int | None`（返回桶宽秒数，`None` 表示原始点）
  - `granularity_label(seconds: int | None) -> str`（`None→"raw"`，`600→"10m"`）

- [ ] **Step 1: 先跑断言，确认函数尚不存在**

在 `backend/` 目录执行：

```bash
python -c "
from utils.queries import resolve_granularity, granularity_label
assert resolve_granularity('auto', 86400) == 600
"
```

Expected: `ImportError: cannot import name 'resolve_granularity'`

- [ ] **Step 2: 在 `backend/utils/queries.py` 顶部常量区实现**

放在 `build_sensor_query` 之前。规则：

- `mode` 为 `raw`/`None`/未知值 → `None`；
- `mode` 命中 `GRANULARITY_SECONDS` → 对应秒数；
- `mode == "auto"`：`span_seconds <= AUTO_TARGET_POINTS * RAW_SAMPLE_SECONDS`（3000 秒）→ `None`；否则在 `(60, 600, 3600, 86400)` 里取第一个满足 `span_seconds / seconds <= AUTO_TARGET_POINTS` 的档位；都超过则 `86400`。
- `granularity_label` 用反向映射，未知秒数返回 `str(seconds)`。

- [ ] **Step 3: 跑断言验证**

在 `backend/` 目录执行：

```bash
python -c "
from utils.queries import resolve_granularity, granularity_label
assert resolve_granularity('raw', 86400) is None
assert resolve_granularity(None, 86400) is None
assert resolve_granularity('1m', 86400) == 60
assert resolve_granularity('10m', 60) == 600
assert resolve_granularity('1d', 86400 * 400) == 86400
assert resolve_granularity('auto', 3000) is None
assert resolve_granularity('auto', 3001) == 60
assert resolve_granularity('auto', 3600) == 60
assert resolve_granularity('auto', 86400) == 600
assert resolve_granularity('auto', 7 * 86400) == 3600
assert resolve_granularity('auto', 400 * 86400) == 86400
assert resolve_granularity('bogus', 86400) is None
assert granularity_label(None) == 'raw'
assert granularity_label(600) == '10m'
print('ok')
"
```

Expected: `ok`

- [ ] **Step 4: Commit**

```bash
git add backend/utils/queries.py
git commit -m "feat: 新增历史趋势粒度解析工具函数"
```

---

### Task 2: 后端聚合历史查询 + 接口接线 + summary 默认值修正

**Files:**
- Modify: `backend/utils/queries.py`
- Modify: `backend/blueprints/data.py`

**Interfaces:**
- Consumes: Task 1 的 `resolve_granularity`、`granularity_label`、`GRANULARITY_SECONDS`
- Produces: `build_history_rows(device_id=None, hours=None, start_time=None, end_time=None, granularity="raw", limit=200) -> tuple[list[dict], str]`，返回 `(rows, effective_granularity)`；`rows` 元素在原始模式下与 `serialize_sensor_row` 同构，在聚合模式下为
  `{server_time, timestamp, device_id, soil_humidity, env_temperature, env_humidity, brightness, co2_ppm, sample_count}`，数值保留 2 位小数，CO₂ 无值为 `None`。

- [ ] **Step 1: 当前接口在长区间下的行为（基线）**

后端已启动（`cd backend && python app.py`，`.env` 需已填真实 MySQL 密码）时执行：

```bash
curl -s "http://127.0.0.1:5000/api/data/history?device_id=Agri_IoT_002&hours=168&limit=600" | python -c "import json,sys; d=json.load(sys.stdin); print(len(d['data']['rows']))"
```

Expected: 一个 ≤600 的数字；再打开前端确认 7d 视图只有最近一小段——这就是要解决的问题，记下这个数字。

- [ ] **Step 2: 在 `backend/utils/queries.py` 实现 `build_history_rows`**

算法要点（测试无法确定，按此实现）：

1. `base = apply_time_filters(build_sensor_query(device_id), hours=hours, start_time=start_time, end_time=end_time)`
2. `granularity == "auto"` 时先求真实跨度：`base.with_entities(func.min(SensorData.server_time), func.max(SensorData.server_time)).first()`，两端都存在则 `(max - min).total_seconds()`，否则 `0`；其余模式跨度传 `0`。
3. `seconds = resolve_granularity(granularity, span)`；`seconds is None` 时走原始路径：`base.order_by(SensorData.server_time.desc()).limit(limit).all()`，反序后逐条 `serialize_sensor_row`，返回 `(rows, "raw")`。
4. 聚合路径：桶表达式 `func.from_unixtime(func.floor(func.unix_timestamp(SensorData.server_time) / seconds) * seconds).label("bucket")`；`base.with_entities(bucket, func.count(SensorData.id).label("sample_count"), func.avg(<五个指标>))`，`.group_by(bucket).order_by(bucket.asc()).limit(2000).all()`。
5. 每桶转 dict：`server_time=format_dt(item.bucket)`、`timestamp=int(item.bucket.timestamp())`、`device_id=device_id`、均值 `round(float(v), 2)`（`None` 原样保留）、`sample_count=int(item.sample_count or 0)`。
6. 返回 `(rows, granularity_label(seconds))`。

新增 `from .time_utils import format_dt` 导入（`queries.py` 目前只导入了 `serialize_sensor_row`）。

- [ ] **Step 3: 在 `backend/blueprints/data.py` 接线**

`get_history_data`：

- 读取 `granularity = (request.args.get("granularity") or "raw").strip().lower()`；
- 用 `build_history_rows(...)` 替换现有查询，`rows` 与 `filters.granularity = effective_granularity` 一起返回；`filters` 其余字段与 `data.series` 结构保持现状（series 仍从 `rows` 派生，聚合行同样有五个指标键）。

`get_data_summary`：把 `hours = request.args.get("hours", 24, type=int)` 改为 `hours = request.args.get("hours", type=int)`，并在 `start_time`、`end_time`、`hours` **同时**缺省时才置 `hours = 24`。

- [ ] **Step 4: 重启后端并用 curl 验证**

```bash
curl -s "http://127.0.0.1:5000/api/data/history?device_id=Agri_IoT_002&start_time=2026-11-20%2008:00:00&end_time=2026-11-25%2012:00:00&granularity=10m" > /tmp/h10.json
python - <<'EOF'
import json, datetime
d = json.load(open('/tmp/h10.json'))
assert d['status'] == 'success', d
assert d['filters']['granularity'] == '10m', d['filters']
rows = d['data']['rows']
assert rows, '所选区间应有数据，请换一个有数据的历史区间'
for r in rows:
    assert r['sample_count'] >= 1
    assert datetime.datetime.strptime(r['server_time'], '%Y-%m-%d %H:%M:%S').minute % 10 == 0, r['server_time']
print('buckets:', len(rows), 'ok')
EOF
```

Expected: `buckets: N ok`

```bash
curl -s "http://127.0.0.1:5000/api/data/history?device_id=Agri_IoT_002&start_time=2026-11-20%2008:00:00&end_time=2026-11-25%2012:00:00&granularity=auto" | python -c "import json,sys; d=json.load(sys.stdin); print(d['filters']['granularity'], len(d['data']['rows']))"
```

Expected: `10m`（5 天跨度），行数为该区间的 10 分钟桶数。

```bash
curl -s "http://127.0.0.1:5000/api/data/history?device_id=Agri_IoT_002&start_time=2026-11-25%2008:00:00&end_time=2026-11-20%2008:00:00&granularity=10m" | python -c "import json,sys; d=json.load(sys.stdin); print(d['status'], len(d['data']['rows']))"
```

Expected: `success 0`（起止颠倒时返回空，不 500）。

```bash
curl -s "http://127.0.0.1:5000/api/data/summary?device_id=Agri_IoT_002&start_time=2026-11-20%2008:00:00&end_time=2026-11-25%2012:00:00" | python -c "import json,sys; d=json.load(sys.stdin); print(d['status'], d['data']['sample_count'])"
curl -s "http://127.0.0.1:5000/api/data/summary?device_id=Agri_IoT_002" | python -c "import json,sys; d=json.load(sys.stdin); print(d['data']['hours'])"
```

Expected: 第一条 `sample_count` 明显大于「近 24 小时」的样本数（证明没有被 24h 默认值截断）；第二条输出 `24`（无参时默认不变）。

再任取一个含 `co2_ppm` 为空的区间（可用 `SELECT MIN(server_time), MAX(server_time) FROM sensor_data WHERE co2_ppm IS NULL;` 定位）调用 `granularity=1h`，确认 `status=success` 且对应行 `co2_ppm` 为 `null`。

- [ ] **Step 5: Commit**

```bash
git add backend/utils/queries.py backend/blueprints/data.py
git commit -m "feat: 历史数据接口支持按粒度聚合查询"
```

---

### Task 3: 趋势页工具区控件

**Files:**
- Modify: `frontend/pages/trend.html:136-144`
- Modify: `frontend/css/style.css`（`.date-input` 与新增 `.range-hint`）

**Interfaces:**
- Produces: DOM 节点及 id/class，供 Task 4/5 绑定：
  - `#history-range .range-btn[data-hours]`（预设，保留三个）
  - `#history-start`、`#history-end`（`input[type=datetime-local].date-input`）
  - `#history-query`（查询按钮）
  - `#history-granularity .chip[data-granularity]`（取值 `auto|raw|1m|10m|1h|1d`，`auto` 默认 `.is-active`）
  - `#range-hint`（`p.range-hint`，位于 `.section-head` 与 `#history-chart` 之间）

- [ ] **Step 1: 改 `trend.html` 的 `.head-tools`**

保留 `#metric-toggles` 与「导出 CSV」按钮；在 `.range-switch` 之后依次加入起止时间输入、`~` 分隔符、查询按钮、粒度 chip 组（文案：自动 / 原始 / 1分钟 / 10分钟 / 1小时 / 1天）；粒度 chip 使用报表页同款 `.chip` 与 `.chip-row` 类。`#range-hint` 放在 `.section-head` 闭合之后、`#history-chart` 之前，初始为空。

- [ ] **Step 2: 补 CSS**

`.date-input` 追加 `color-scheme: dark;`，让原生时间选择器在深色背景下可读；新增：

```css
.range-hint { margin: 4px 2px 10px; color: var(--text-faint); font-size: 12.5px; font-family: var(--mono); }
.range-sep { color: var(--text-faint); font-size: 12.5px; }
```

（实际变量名与既有样式保持一致；若 `.chip-row`/`.chip` 已覆盖布局则不要重复定义。）

- [ ] **Step 3: 浏览器确认控件呈现**

`cd frontend && python -m http.server 8000`，登录后打开 `http://127.0.0.1:8000/pages/trend.html`。

Expected: 一行内可见 1h/24h/7d、两个时间输入、查询、六个粒度 chip、导出按钮；窄屏时换行不溢出；控制台无新增报错（此时点击无反应属正常，事件在 Task 4 绑定）。

- [ ] **Step 4: Commit**

```bash
git add frontend/pages/trend.html frontend/css/style.css
git commit -m "feat: 历史趋势页新增自定义时间范围控件"
```

---

### Task 4: 前端状态、事件与查询接线

**Files:**
- Modify: `frontend/js/main.js:45-68`（state）
- Modify: `frontend/js/main.js:117-128`（趋势页初始化）
- Modify: `frontend/js/main.js:369-431`（内容区事件）
- Modify: `frontend/js/main.js:583-637`（`refreshDashboard` / `refreshHistoryAndSummary`）
- Modify: `frontend/js/main.js:1752-1786`（时间辅助函数）

**Interfaces:**
- Consumes: Task 3 的 DOM id；Task 2 的 `/data/history` `granularity` 参数与 `filters.granularity` 回填。
- Produces:
  - state：`historyMode`（`"preset"|"custom"`）、`historyGranularity`（默认 `"auto"`）；保留 `historyHours`
  - 辅助函数：`pad2(n) -> string`、`toDateTimeInput(date) -> "YYYY-MM-DDTHH:mm"`、`toApiTime(value) -> "YYYY-MM-DD HH:MM:SS"`、`trendWindow() -> {startValue, endValue}`

- [ ] **Step 1: 在 state 增加字段**

`historyHours: 24` 之后加 `historyMode: "preset"`、`historyGranularity: "auto"`。

- [ ] **Step 2: 加时间辅助函数（放在 `getRangeLabel` 附近）**

- `pad2`、`toDateTimeInput`：两位补零，`toDateTimeInput` 输出 `YYYY-MM-DDTHH:mm`；
- `toApiTime`：把 `T` 换成空格并补 `:00` 秒；
- `trendWindow()`：`preset` 模式按 `state.historyHours` 从「现在」倒推返回 `{startValue, endValue}`；`custom` 模式直接读 `#history-start` / `#history-end` 的 value（节点不存在时返回空串）。

- [ ] **Step 3: 趋势页初始化填默认区间**

`initPageModules()` 的 `currentPage === "trend"` 分支里，在 `buildMetricToggles()` 之后调用一个新函数 `syncHistoryInputs()`：按 preset（24h）计算并把值写进两个输入框（不触发查询）。

- [ ] **Step 4: 替换 `.range-btn` 绑定，新增控件事件**

删掉现有「`.range-btn` 点击 → 改 `state.historyHours` → `refreshHistoryAndSummary()`」的绑定，改为：

- `#history-range .range-btn` 点击：`state.historyMode="preset"`、`state.historyHours=Number(button.dataset.hours)`、`setRangeButtonState(state.historyHours)`、`syncHistoryInputs()`、`refreshHistoryAndSummary()`；
- `#history-start` / `#history-end` 的 `change` 与 `#history-query` 点击：`state.historyMode="custom"`、`setRangeButtonState(null)`、`refreshHistoryAndSummary()`；
- `#history-granularity .chip` 点击：设置 `state.historyGranularity = chip.dataset.granularity`，切换 `.is-active`，调用 `refreshHistoryAndSummary()`。

`setRangeButtonState(null)` 现有实现天然支持（不会匹配任何按钮）。

- [ ] **Step 5: 重写 `refreshHistoryAndSummary()`**

- 无 `state.selectedDeviceId` 或无 `#history-chart` 时直接返回；
- `const win = trendWindow()`；`!win.startValue || !win.endValue` → `showToast("请填写起止时间", "error")` 并返回；`win.startValue >= win.endValue`（字符串比较即可，格式等长）→ `showToast("起始时间必须早于结束时间", "error")` 并返回；
- 并行请求：`/data/history`（带 `device_id`、`start_time`、`end_time`、`granularity`、`limit: 600`）、`/data/summary`（带 `start_time`/`end_time`，不带 `hours`）、`/device/status`；
- 成功后 `applyHistory` / `applySummary` / `applyStatus`，并调用 `renderRangeHint(...)`（Task 5 实现；本任务可先传参占位，若 Task 5 未实现则先不调用）。

- [ ] **Step 6: 让 `refreshDashboard()` 感知趋势页**

- 趋势页且 `historyMode === "preset"`：每次都按 `trendWindow()` 重算窗口（滑动），先 `syncHistoryInputs()`，再带 `start_time`/`end_time`/`granularity` 请求 history 与 summary；
- 趋势页且 `historyMode === "custom"`：**不请求** history 与 summary（其余 status/realtime/threshold/alerts 照旧）；
- 其他页面：保持现在的 `hours: state.historyHours` 行为不变。

- [ ] **Step 7: 浏览器验证**

1. 打开趋势页：默认「近 24 小时」，输入框已填好，点 24h 预设正常出图。
2. 选一个有历史数据的自定义区间点「查询」：图、统计卡随之更新（Network 中只有一次 history + 一次 summary 请求）。
3. 起止颠倒点查询：toast「起始时间必须早于结束时间」，Network **无**新请求。
4. 清空任一输入：toast「请填写起止时间」，无请求。
5. 自动刷新开着（5s）停留在自定义区间 30 秒：Network 只见 status/realtime/threshold/alerts，不见 history/summary。
6. 反复在 趋势 → 主区域 → 趋势 间切换后点一次粒度 chip：只发一次请求（事件未重复绑定），图正常渲染。

- [ ] **Step 8: Commit**

```bash
git add frontend/js/main.js
git commit -m "feat: 历史趋势页接入自定义时间范围查询"
```

---

### Task 5: 聚合提示、CSV 样本数列与空态

**Files:**
- Modify: `frontend/js/main.js`（`renderRangeHint`、`exportHistoryCsv`）
- Modify: `frontend/pages/trend.html`（仅当 `#range-hint` 尚未加入时）

**Interfaces:**
- Consumes: Task 4 的 `trendWindow()`、Task 2 返回的 `filters.granularity`
- Produces: `renderRangeHint(granularity: string, win: {startValue, endValue}) -> void`

- [ ] **Step 1: 实现 `renderRangeHint(granularity, win)`**

映射：`raw→"原始采样"`、`1m→"每 1 分钟均值"`、`10m→"每 10 分钟均值"`、`1h→"每 1 小时均值"`、`1d→"每 1 天均值"`，未知值原样显示。文本格式：`` `${label} · ${win.startValue.replace("T", " ")} ~ ${win.endValue.replace("T", " ")}` ``，写入 `#range-hint`（节点不存在则跳过）。在 `refreshHistoryAndSummary()` 拿到 history 响应后，用 `history.payload.filters.granularity` 调用它。

- [ ] **Step 2: CSV 追加样本数列**

`exportHistoryCsv()` 的 `headers` 在 `co2_ppm` 之后、`timestamp` 之前插入 `"sample_count"`；`row[key] ?? ""` 的现有映射即可让原始行输出空、聚合行输出桶样本数。

- [ ] **Step 3: 浏览器验证**

1. 粒度选 10 分钟 → 图上方提示「每 10 分钟均值 · … ~ …」；选「原始」→「原始采样 · …」。
2. 导出 CSV：表头含 `sample_count`，聚合行有值、原始行为空；Excel 打开中文不乱码（UTF-8 BOM 已存在）。
3. 选一个肯定无数据的区间 → 图显示「当前范围暂无历史数据」，提示行仍显示所选范围，统计卡不报错。

- [ ] **Step 4: Commit**

```bash
git add frontend/js/main.js frontend/pages/trend.html
git commit -m "feat: 历史趋势聚合视图提示与 CSV 样本数列"
```

---

### Task 6: 端到端回归验证

**Files:**
- 无代码改动；如发现缺陷，回到对应任务修复后再提交。

- [ ] **Step 1: 按设计文档的验证清单逐项走查**

1. 设备离线状态下（`devices.last_heard_at` 超 20 秒），选一个包含历史数据的自定义区间：图、统计卡、CSV 均有数据。
2. 粒度六档逐一验证点数与提示文案；`auto` 在 1h（→1m）、24h（→10m）、7d（→1h）、60d（→1d）四个跨度落到预期档位。
3. 起止颠倒、未填、区间无数据三种情况行为符合 Review Focus。
4. 自定义范围下自动刷新不重跑历史查询。
5. 主区域、报表页、告警页回归：数据与交互不变（尤其报表页 `/report/summary` 与日期输入）。

- [ ] **Step 2: 记录结果**

把实际观察到的现象与偏差写进本次会话回复；若全部通过，向用户报告改动清单与验证结论，不新增空提交。

---

## 自检记录

- 规格覆盖：自定义起止（Task 3/4）、粒度聚合（Task 1/2）、summary 默认值修正（Task 2）、自动刷新策略（Task 4）、粒度提示（Task 5）、CSV 样本数（Task 5）、手动验证（Task 6）。
- 类型一致性：`resolve_granularity` / `granularity_label` / `build_history_rows` / `trendWindow` / `renderRangeHint` / `syncHistoryInputs` / `toApiTime` 在各任务中签名一致。
- 无测试框架下的替代验证已写入每步（`python -c` 断言、`curl`、浏览器 + Network 面板）。
