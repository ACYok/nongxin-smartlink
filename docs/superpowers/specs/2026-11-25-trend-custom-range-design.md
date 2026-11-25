# 历史趋势：自定义时间范围与粒度

日期：2026-11-25

## 背景与目标

设备停掉后需要按自己的时间点翻旧数据做复盘。现状只有 1h / 24h / 7d 三个相对当前时间的窗口，且前端固定 `limit=600`，5 秒一条采样时 600 条只覆盖约 50 分钟——选「24h」实际也只画出最近一段，窗口外无数据时图直接为空。

目标：

- 用户可自选起止时间点（精确到分钟），不再受三个固定窗口限制。
- 自选粒度（原始 / 1 分钟 / 10 分钟 / 1 小时 / 1 天 / 自动），长区间下用聚合均值保证点数可控。
- 统计卡片、图表、CSV 导出与所选范围保持一致。

## 非目标

- 不做原始点分页懒加载（点击某个聚合桶再拉该段原始点是后续需求）。
- 不改主区域（main.html）的「近 24 小时」概览、报表页、告警页。
- 不加极值/最小最大带，不改阈值线逻辑，不做数据保留/清理策略。
- 不引入新依赖、不改数据库结构。

## 现状与约束

- `/api/data/history` 已支持 `start_time` / `end_time`（`backend/blueprints/data.py`），`parse_dt` 接受 `YYYY-MM-DDTHH:MM`（`utils/time_utils.py`），前端 `datetime-local` 的值可直接传。
- `/api/data/summary` 的 `hours` 默认值是 24——只传起止时间时仍会被叠加「近 24 小时」过滤，必须修正。
- 报表页已有成熟写法：粒度 chip + 日期输入 + 查询按钮 + 导出（`frontend/pages/report.html`、`js/main.js` 的 `setupReport`/`refreshReport`），本次沿用同一套视觉与交互习惯。
- 仓库无测试、无 lint，改动靠手动启动前后端验证。

## 方案对比

- **A（选定）** 报表页模式 + 显式粒度：起止时间输入 + 预设按钮 + 粒度 chip，聚合在后端 SQL 完成。粒度可控，与报表页一致。
- **B** 只加起止时间、不加粒度：改动最小，但长区间仍只显示末端 600 条，复盘全史做不到。
- **C** 后端按跨度自动选粒度、不给控件：少一个控件，但用户无法指定「这一天按小时看」，图表语义也不够透明。

选 A。

## 设计

### 前端（trend.html + main.js）

工具区（`pages/trend.html` 的 `.head-tools`）：

```
[1h][24h][7d]  起 [YYYY-MM-DD HH:MM] ~ 止 [YYYY-MM-DD HH:MM] [查询]
粒度 [自动][原始][1分钟][10分钟][1小时][1天]     [导出 CSV]
```

- 预设按钮只负责填好起止时间并触发查询，不删除、不改变 1h/24h/7d 语义。
- 未点预设时视为自定义范围，预设按钮取消高亮。
- 查询前校验：起止都填了且 start < end，否则 toast 报错、不发请求。
- `state` 新增 `historyStart` / `historyEnd` / `historyGranularity`（默认 `auto`）；`historyHours` 保留给主区域使用。
- 趋势页请求：`/data/history` 与 `/data/summary` 都传 `device_id`、`start_time`、`end_time`（`YYYY-MM-DD HH:MM:SS`），history 额外传 `granularity` 与 `limit=600`。
- 自动刷新：自定义范围下**不**重跑 history/summary（只刷新状态、实时值、告警）；预设模式下每轮按「现在往前的 N 小时」滑动窗口并同步输入框。点「查询」或切粒度才拉历史。
- 图表：空数据仍显示「当前范围暂无历史数据」；聚合时在工具区用 `#range-hint` 标明「每 10 分钟均值」字样，避免误读为原始采样。
- CSV：沿用手写表头；聚合行追加「样本数」列，原始行该列为空。
- 页面首屏默认：近 24 小时、粒度「自动」。

### 后端

`GET /api/data/history` 新增 `granularity` 参数，取值 `auto|raw|1m|10m|1h|1d`（缺省 `raw`，兼容旧调用）。

- `raw`：保持现有逻辑（按窗口过滤、取最后 `limit` 条、升序返回）。
- 聚合：SQL `GROUP BY` 桶，桶起点用
  `from_unixtime(floor(unix_timestamp(server_time) / N) * N)`，
  `N` 为 60 / 600 / 3600 / 86400 秒；`SELECT` 桶起点、`count(id)`、五个指标的 `avg`。
  两个函数同在 MySQL 会话时区下互逆，桶边界对齐本地墙钟；中国无夏令时，可接受。
- `auto` 按「目标 ≤ 600 桶」从 `[raw, 1m, 10m, 1h, 1d]` 里取最小的一档；命中原始档时走 `raw` 路径。
- 聚合结果行结构与 `serialize_sensor_row` 对齐：`server_time` 为桶起点字符串、`timestamp` 为桶起点 epoch、五个指标为均值（保留 2 位，CO₂ 无有效值为 `null`），额外带 `sample_count`；`series` 字段结构不变。
- 响应 `filters` 中回填实际生效的 `granularity`（`auto` 解析后的档位）与请求的起止时间。
- `limit` 后端上限维持 2000；聚合路径点数天然受桶数约束。
- 聚合逻辑放在 `utils/queries.py` 新函数里（如 `build_history_series`），蓝图只做参数解析与序列化，符合现有分层。

`GET /api/data/summary` 修正：`hours` 不再无条件默认 24，仅在 `start_time`/`end_time` 都缺省时才用 24；其余聚合统计逻辑不变（已支持任意区间）。

### 数据契约示例

```json
{
  "status": "success",
  "filters": {"device_id": "Agri_IoT_002", "granularity": "10m",
              "start_time": "2026-11-20 08:00:00", "end_time": "2026-11-25 12:00:00"},
  "data": {
    "rows": [
      {"server_time": "2026-11-20 08:00:00", "timestamp": 1790000000,
       "soil_humidity": 41.2, "env_temperature": 23.6, "env_humidity": 58.1,
       "brightness": 33.0, "co2_ppm": 620.0, "sample_count": 120}
    ]
  }
}
```

## 待实现时的判断项（可作为评审修正）

- `auto` 档位梯度按 `[raw, 1m, 10m, 1h, 1d]` 与 600 桶目标；若实际数据密度不同再调。
- 聚合图只画均值，不加 min/max 带。
- 自定义范围下自动刷新只刷实时/状态/告警，不刷历史。
- 粒度 chip 直接复用报表页 `.chip` 样式，时间输入复用 `.date-input`。

## 影响文件

- `frontend/pages/trend.html`（工具区）
- `frontend/js/main.js`（状态、事件、请求、图表提示、CSV）
- `frontend/css/style.css`（如有必要，补 `#range-hint` 等少量样式）
- `backend/blueprints/data.py`（参数与 summary 默认值修正）
- `backend/utils/queries.py`（聚合查询）

## 验证

无自动化测试，手动验证：

1. 启动后端 + `python -m http.server`，打开趋势页。
2. 设备离线状态下选一个包含历史数据点的自定义区间，确认图、统计卡、CSV 都有数据。
3. 逐档切换粒度，确认点数、提示文案（如「每 10 分钟均值」）与精度相符；`auto` 在短/长区间分别落到预期档位。
4. 起止颠倒、空区间、区间无数据三种情况的行为。
5. 观察自定义范围下自动刷新不会周期性重跑历史查询（Network 面板）。
6. 主区域、报表页、告警页回归：行为不变。
