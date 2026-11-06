# 新设备 bangbangargo 接入实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把新固件（补光 / 风扇 / 水泵三路执行器 + CO₂）接入现有农芯智联后端与前端，实现数据上报、阈值下发与远程手控。

**Architecture:** 后端先扩表与接口（CO₂ 入库、阈值新字段、三路执行器状态、三条新指令），固件再补 WiFi 上报与指令轮询并保留本地自动控制，最后前端增加 CO₂ 指标与三路执行器面板。每层完成后可独立验证。

**Tech Stack:** Flask + SQLAlchemy + MySQL（PyMySQL）/ ESP32 Arduino + PlatformIO + ArduinoJson v6 / 原生 JS + ECharts 5。

**Spec:** `docs/superpowers/specs/2026-11-06-bangbangargo-integration-design.md`

## Global Constraints

- 仓库无测试框架、无 linter、无 CI；每个任务的验证靠 curl / 浏览器 / PlatformIO 编译 / 串口输出，不新增测试依赖。
- 所有接口返回 `{"status": "success"|"error", ...}` 结构。
- 百分比类字段一律 0–100；`soil_humidity`、`brightness`、各 `*_speed` 越大越「多」（越大越湿 / 越亮 / 越快）。
- `co2_ppm` 允许为 `NULL`，表示本次无有效读数；任何聚合、告警、序列化都必须容忍 `NULL`。
- 设备每 5 秒上报；在线判定为 `devices.last_heard_at` 距今 ≤ 20 秒。
- 固件单次 HTTP 超时 2000ms；每轮循环先做水泵安全判断，再发网络请求。
- 固件使用 ArduinoJson v6（`StaticJsonDocument`）。
- 改动数据库必须同时提供 `database/migrations/v1.0.2.sql`；`db.create_all()` 不会给已有表加列。
- 前端静态资源带版本号查询串，改 `main.js` / `style.css` 时把 `?v=8` 提升为 `?v=9`。
- 提交信息遵循 Conventional Commits（`feat:` / `fix:` / `refactor:` + 中文简述）。

## Review Focus

1. JW01 预热或离线（`co2_ppm = null`）时，上传、告警、summary、history、报表都必须正常，不能 500 也不能误报。 → Task 4 / 5 / 6
2. DHT11 读数失败时固件跳过上传，但仍轮询指令，设备不会被判离线，也不会产生 0°C 假读数。 → Task 8
3. 水泵由网页手动、语音、串口启动时同样受「单次最长运行」约束，停止后进入冷却。 → Task 10
4. 设备上报 `led_mode = "breathe" / "blink"` 时上传不能被拒绝（这两种模式只能由本地串口触发）。 → Task 4 / 9
5. 数据库里旧阈值行新增列为 `NULL` 时，序列化与告警使用默认值而不是崩溃。 → Task 2 / 5

---

### Task 1: 数据模型扩展与迁移脚本

**Files:**
- Modify: `backend/models/sensor_data.py`
- Modify: `backend/models/threshold.py`
- Modify: `backend/models/device.py`
- Create: `database/migrations/v1.0.2.sql`
- Modify: `database/agri_iot.sql`（仅三处 `CREATE TABLE`，见 Step 4）

**Interfaces:**
- Produces: `SensorData.co2_ppm`（`Integer | None`）、`Threshold.co2_min / co2_max / brightness_max / pump_max_run_seconds / pump_cooldown_seconds`（`Integer`）、`Device.led_mode / led_brightness / fan_mode / fan_speed / pump_mode / pump_speed / actuator_updated_at`。后续任务的序列化与查询直接读这些属性。

- [ ] **Step 1: 给 `SensorData` 增加 `co2_ppm`**

在 `backend/models/sensor_data.py` 的 `server_time` 之后增加：

```python
co2_ppm = db.Column(db.Integer, nullable=True)
```

- [ ] **Step 2: 给 `Threshold` 增加五个字段**

在 `backend/models/threshold.py` 的 `brightness_min` 之后增加，全部 `nullable=False` 并带默认值：

```python
co2_min = db.Column(db.Integer, nullable=False, default=600)
co2_max = db.Column(db.Integer, nullable=False, default=1500)
brightness_max = db.Column(db.Integer, nullable=False, default=80)
pump_max_run_seconds = db.Column(db.Integer, nullable=False, default=30)
pump_cooldown_seconds = db.Column(db.Integer, nullable=False, default=600)
```

- [ ] **Step 3: 给 `Device` 增加执行器最新状态列**

在 `backend/models/device.py` 的 `last_heard_at` 之后增加，全部 `nullable=True`：

```python
led_mode = db.Column(db.String(8), nullable=True)
led_brightness = db.Column(db.Integer, nullable=True)
fan_mode = db.Column(db.String(8), nullable=True)
fan_speed = db.Column(db.Integer, nullable=True)
pump_mode = db.Column(db.String(8), nullable=True)
pump_speed = db.Column(db.Integer, nullable=True)
actuator_updated_at = db.Column(db.DateTime, nullable=True)
```

- [ ] **Step 4: 写迁移脚本 `database/migrations/v1.0.2.sql`**

```sql
-- v1.0.2: 新设备 bangbangargo 接入（CO2、三路执行器、浇水安全参数）
ALTER TABLE sensor_data
  ADD COLUMN co2_ppm INT NULL COMMENT 'CO2 浓度 (ppm)，无效时为 NULL';

ALTER TABLE thresholds
  ADD COLUMN co2_min INT NOT NULL DEFAULT 600,
  ADD COLUMN co2_max INT NOT NULL DEFAULT 1500,
  ADD COLUMN brightness_max INT NOT NULL DEFAULT 80,
  ADD COLUMN pump_max_run_seconds INT NOT NULL DEFAULT 30,
  ADD COLUMN pump_cooldown_seconds INT NOT NULL DEFAULT 600;

ALTER TABLE devices
  ADD COLUMN led_mode VARCHAR(8) NULL,
  ADD COLUMN led_brightness INT NULL,
  ADD COLUMN fan_mode VARCHAR(8) NULL,
  ADD COLUMN fan_speed INT NULL,
  ADD COLUMN pump_mode VARCHAR(8) NULL,
  ADD COLUMN pump_speed INT NULL,
  ADD COLUMN actuator_updated_at DATETIME NULL;
```

- [ ] **Step 5: 同步更新 `database/agri_iot.sql` 的三处建表语句**

只改 `CREATE TABLE` 的列定义，不动示例数据：`sensor_data` 加 `co2_ppm INT NULL`，`thresholds` 加上述五列（带 `NOT NULL DEFAULT`），`devices` 加上述七列（`NULL`）。若文件中的 `INSERT` 语句显式列出列名则无需改动；若使用 `INSERT INTO ... VALUES` 不带列名，按新增列补值（数值类用默认值、文本类用 `NULL`）。

- [ ] **Step 6: 执行迁移并验证列存在**

```bash
mysql -u root -p agri_iot < database/migrations/v1.0.2.sql
mysql -u root -p agri_iot -e "DESCRIBE sensor_data; DESCRIBE thresholds; DESCRIBE devices;"
```

预期：`sensor_data` 出现 `co2_ppm`；`thresholds` 出现五个新列且默认值正确；`devices` 出现七个新列。

- [ ] **Step 7: 验证旧行已回填**

```bash
mysql -u root -p agri_iot -e "SELECT id, co2_min, co2_max, brightness_max, pump_max_run_seconds, pump_cooldown_seconds FROM thresholds ORDER BY id DESC LIMIT 1;"
```

预期：旧阈值行的五个新列是 `600 / 1500 / 80 / 30 / 600`，不是 `NULL`。

- [ ] **Step 8: 提交**

```bash
git add backend/models database/migrations/v1.0.2.sql database/agri_iot.sql
git commit -m "feat: 扩展数据模型支持 CO2 与三路执行器"
```

---

### Task 2: 序列化层扩展

**Files:**
- Modify: `backend/utils/serializers.py`
- Modify: `backend/blueprints/device.py:155-158`（无设备记录时的兜底 dict）

**Interfaces:**
- Consumes: Task 1 的模型属性。
- Produces: `serialize_threshold` 输出 `co2_min`、`co2_max`、`brightness_max`、`pump_max_run_seconds`、`pump_cooldown_seconds`；`serialize_sensor_row` 输出 `co2_ppm`（`int | None`）；`serialize_device` 输出 `led_mode`、`led_brightness`、`fan_mode`、`fan_speed`、`pump_mode`、`pump_speed`、`actuator_updated_at`。

- [ ] **Step 1: 在 `serialize_threshold` 中增加五个字段，并对旧行的 `NULL` 兜底**

返回值中增加：

```python
"co2_min": 600 if threshold.co2_min is None else int(threshold.co2_min),
"co2_max": 1500 if threshold.co2_max is None else int(threshold.co2_max),
"brightness_max": 80 if threshold.brightness_max is None else clamp_percent_int(threshold.brightness_max),
"pump_max_run_seconds": 30 if threshold.pump_max_run_seconds is None else int(threshold.pump_max_run_seconds),
"pump_cooldown_seconds": 600 if threshold.pump_cooldown_seconds is None else int(threshold.pump_cooldown_seconds),
```

- [ ] **Step 2: 在 `serialize_sensor_row` 中增加 CO₂**

```python
"co2_ppm": None if row.co2_ppm is None else int(row.co2_ppm),
```

- [ ] **Step 3: 在 `serialize_device` 中增加执行器状态**

```python
"led_mode": device.led_mode,
"led_brightness": None if device.led_brightness is None else int(device.led_brightness),
"fan_mode": device.fan_mode,
"fan_speed": None if device.fan_speed is None else int(device.fan_speed),
"pump_mode": device.pump_mode,
"pump_speed": None if device.pump_speed is None else int(device.pump_speed),
"actuator_updated_at": format_dt(device.actuator_updated_at),
```

- [ ] **Step 4: 补全 `blueprints/device.py` 的兜底 dict**

在 `get_device_status` 内「设备记录不存在」分支的 dict 中补上同名字段，值全部为 `None`：

```python
"led_mode": None, "led_brightness": None,
"fan_mode": None, "fan_speed": None,
"pump_mode": None, "pump_speed": None,
"actuator_updated_at": None,
```

- [ ] **Step 5: 重启后端并用 curl 验证**

```bash
cd backend && python app.py   # 另开终端
curl -s http://127.0.0.1:5000/api/threshold/get
```

预期：`data` 中出现 `co2_min`、`co2_max`、`brightness_max`、`pump_max_run_seconds`、`pump_cooldown_seconds`，且不是 `null`。

- [ ] **Step 6: 提交**

```bash
git add backend/utils/serializers.py backend/blueprints/device.py
git commit -m "feat: 序列化输出 CO2 阈值与三路执行器状态"
```

---

### Task 3: 阈值写接口支持新字段

**Files:**
- Modify: `backend/blueprints/threshold.py`

**Interfaces:**
- Consumes: Task 1 的 `Threshold` 新列。
- Produces: `POST /api/threshold/update` 接收并落库五个新字段；校验失败返回 400 + 中文 `msg`。

- [ ] **Step 1: 扩展 `required_fields` 与范围校验**

在 `required_fields` 列表追加：

```python
"co2_min", "co2_max", "brightness_max", "pump_max_run_seconds", "pump_cooldown_seconds",
```

在现有大小关系校验之后追加：

```python
if data["co2_min"] >= data["co2_max"]:
    return jsonify({"status": "error", "msg": "CO₂ 最小值必须小于最大值"}), 400
if data["brightness_min"] >= data["brightness_max"]:
    return jsonify({"status": "error", "msg": "补光下限必须小于上限"}), 400
if not (0 <= data["co2_min"] <= 10000) or not (0 <= data["co2_max"] <= 10000):
    return jsonify({"status": "error", "msg": "CO₂ 阈值必须在 0 到 10000 之间"}), 400
if not (5 <= data["pump_max_run_seconds"] <= 3600):
    return jsonify({"status": "error", "msg": "单次最长浇水时间必须在 5 到 3600 秒之间"}), 400
if not (0 <= data["pump_cooldown_seconds"] <= 86400):
    return jsonify({"status": "error", "msg": "浇水冷却间隔必须在 0 到 86400 秒之间"}), 400
```

`brightness_max` 复用现有 `is_percent_value` 校验。

> 中间状态说明：Task 13 完成之前，旧前端保存阈值时不会提交五个新字段，后端会返回 400。这是分任务实施的预期结果，按任务顺序执行即可。

- [ ] **Step 2: 写入新字段**

构造 `Threshold(...)` 时补上：

```python
co2_min=data["co2_min"],
co2_max=data["co2_max"],
brightness_max=data["brightness_max"],
pump_max_run_seconds=data["pump_max_run_seconds"],
pump_cooldown_seconds=data["pump_cooldown_seconds"],
```

- [ ] **Step 3: 验证合法与非法请求**

```bash
curl -s -X POST http://127.0.0.1:5000/api/threshold/update -H "Content-Type: application/json" \
  -d '{"soil_humidity_min":30,"soil_humidity_max":70,"env_temp_min":18,"env_temp_max":32,"env_humidity_min":40,"env_humidity_max":85,"brightness_min":15,"brightness_max":80,"co2_min":600,"co2_max":1500,"pump_max_run_seconds":30,"pump_cooldown_seconds":600}'

curl -s -X POST http://127.0.0.1:5000/api/threshold/update -H "Content-Type: application/json" \
  -d '{"soil_humidity_min":30,"soil_humidity_max":70,"env_temp_min":18,"env_temp_max":32,"env_humidity_min":40,"env_humidity_max":85,"brightness_min":15,"brightness_max":80,"co2_min":1500,"co2_max":600,"pump_max_run_seconds":30,"pump_cooldown_seconds":600}'
```

预期：第一条 `status=success`；第二条 400 且 `msg` 为「CO₂ 最小值必须小于最大值」。

- [ ] **Step 4: 提交**

```bash
git add backend/blueprints/threshold.py
git commit -m "feat: 阈值接口支持 CO2 与浇水安全参数"
```

---

### Task 4: 上传接口支持 CO₂ 与执行器状态

**Files:**
- Modify: `backend/blueprints/upload.py`

**Interfaces:**
- Consumes: Task 1 的 `SensorData.co2_ppm`、`Device` 新列；Task 2 的序列化。
- Produces: 上传接受可选 `co2_ppm`、`led_mode`、`led_brightness`、`fan_mode`、`fan_speed`、`pump_mode`、`pump_speed`；写入 `sensor_data.co2_ppm` 并刷新 `devices` 执行器状态。

- [ ] **Step 1: 增加校验常量**

在 `VALID_LIGHT_STATES` 附近增加：

```python
VALID_LED_MODES = {"auto", "manual", "off", "breathe", "blink"}
VALID_ACTUATOR_MODES = {"auto", "manual", "off"}
```

- [ ] **Step 2: 校验可选字段**

在现有 `light_state` / `control_mode` 校验之后增加：

```python
co2_ppm = data.get("co2_ppm")
if co2_ppm is not None:
    if not isinstance(co2_ppm, int) or isinstance(co2_ppm, bool) or not 0 <= co2_ppm <= 10000:
        return jsonify({"status": "error", "msg": "co2_ppm 必须是 0 到 10000 的整数"}), 400

actuators = {
    "led_mode": data.get("led_mode"),
    "led_brightness": data.get("led_brightness"),
    "fan_mode": data.get("fan_mode"),
    "fan_speed": data.get("fan_speed"),
    "pump_mode": data.get("pump_mode"),
    "pump_speed": data.get("pump_speed"),
}
if actuators["led_mode"] is not None and actuators["led_mode"] not in VALID_LED_MODES:
    return jsonify({"status": "error", "msg": "led_mode 取值非法"}), 400
for key in ("fan_mode", "pump_mode"):
    if actuators[key] is not None and actuators[key] not in VALID_ACTUATOR_MODES:
        return jsonify({"status": "error", "msg": f"{key} 取值非法"}), 400
for key in ("led_brightness", "fan_speed", "pump_speed"):
    value = actuators[key]
    if value is not None and (not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= 100):
        return jsonify({"status": "error", "msg": f"{key} 必须是 0 到 100 的整数"}), 400
```

- [ ] **Step 3: 入库与更新设备状态**

`SensorData(...)` 增加 `co2_ppm=co2_ppm`。

在更新 `device.light_state` / `control_mode` 之后增加：

```python
actuator_updated = False
for key, value in actuators.items():
    if value is not None:
        setattr(device, key, value)
        actuator_updated = True
if actuator_updated:
    device.actuator_updated_at = now
```

- [ ] **Step 4: 验证上传（含预热期的 CO₂ 为空）**

```bash
curl -s -X POST http://127.0.0.1:5000/api/esp32/upload -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","soil_humidity":42.5,"env_temperature":26.3,"env_humidity":61,"brightness":18,"timestamp":123456789,"co2_ppm":780,"led_mode":"auto","led_brightness":100,"fan_mode":"auto","fan_speed":35,"pump_mode":"auto","pump_speed":0}'

curl -s -X POST http://127.0.0.1:5000/api/esp32/upload -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","soil_humidity":42.5,"env_temperature":26.3,"env_humidity":61,"brightness":18,"timestamp":123456790,"co2_ppm":null,"led_mode":"breathe","led_brightness":50,"fan_mode":"auto","fan_speed":0,"pump_mode":"auto","pump_speed":0}'

curl -s -X POST http://127.0.0.1:5000/api/esp32/upload -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","soil_humidity":42.5,"env_temperature":26.3,"env_humidity":61,"brightness":18,"timestamp":123456791,"fan_mode":"turbo"}'
```

预期：前两条 `status=success`（第二条 `led_mode=breathe` 被接受）；第三条 400。

- [ ] **Step 5: 验证入库结果**

```bash
curl -s "http://127.0.0.1:5000/api/device/status?device_id=Agri_IoT_002"
```

预期：`latest_data.co2_ppm` 为 `null`；`device.led_mode` 为 `breathe`、`led_brightness` 为 50。

- [ ] **Step 6: 提交**

```bash
git add backend/blueprints/upload.py
git commit -m "feat: 上传接口接收 CO2 与三路执行器状态"
```

---

### Task 5: CO₂ 告警

**Files:**
- Modify: `backend/utils/alerts.py`

**Interfaces:**
- Consumes: `SensorData.co2_ppm`（可空）、`Threshold.co2_max`（可空）。
- Produces: `build_alerts` 在 CO₂ 超上限时返回 `metric="co2_ppm"` 的告警；其余四条不变。

- [ ] **Step 1: 增加 CO₂ 告警分支**

在 `build_alerts` 的 `brightness` 判断之后追加：

```python
co2_ppm = getattr(sensor_row, "co2_ppm", None)
co2_max = getattr(threshold, "co2_max", None)
if co2_ppm is not None and co2_max is not None and int(co2_ppm) > int(co2_max):
    push_alert("co2_ppm", "CO₂ 浓度高于上限", int(co2_ppm), int(co2_max), "high")
```

- [ ] **Step 2: 验证超限告警**

```bash
curl -s -X POST http://127.0.0.1:5000/api/esp32/upload -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","soil_humidity":42.5,"env_temperature":26.3,"env_humidity":61,"brightness":18,"timestamp":123456800,"co2_ppm":2000}'

curl -s "http://127.0.0.1:5000/api/alerts?device_id=Agri_IoT_002&status=active"
```

预期：返回中出现 `metric` 为 `co2_ppm`、`direction` 为 `high` 的活动告警。

- [ ] **Step 3: 验证空值不告警、恢复后解除**

```bash
curl -s -X POST http://127.0.0.1:5000/api/esp32/upload -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","soil_humidity":42.5,"env_temperature":26.3,"env_humidity":61,"brightness":18,"timestamp":123456801,"co2_ppm":null}'

curl -s "http://127.0.0.1:5000/api/alerts?device_id=Agri_IoT_002&status=active"
```

预期：`co2_ppm` 告警已转为 `resolved`（或不再出现在 active 列表），且本次上传没有新增告警。

- [ ] **Step 4: 提交**

```bash
git add backend/utils/alerts.py
git commit -m "feat: CO2 超上限时生成告警"
```

---

### Task 6: 查询、统计与报表支持 CO₂

**Files:**
- Modify: `backend/utils/queries.py`
- Modify: `backend/utils/reports.py`
- Modify: `backend/blueprints/data.py:63-69`

**Interfaces:**
- Consumes: `SensorData.co2_ppm`（可空）。
- Produces: `/api/data/history` 的 `series.co2_ppm`；`/api/data/summary` 的 `metrics.co2_ppm`（含 `latest`）与 `trend.co2_ppm`（无数据时省略）；`/api/report/summary` 每行含 `co2_ppm`。

- [ ] **Step 1: `get_sensor_summary` 增加 CO₂ 聚合**

在 `with_entities(...)` 末尾追加三列：

```python
func.avg(SensorData.co2_ppm),
func.min(SensorData.co2_ppm),
func.max(SensorData.co2_ppm),
```

`sample_count == 0` 之外的路径中，用 `latest_data.co2_ppm` 作为 `latest`；`build_trend` 需要非空两端，因此：

```python
first_co2 = base_query.filter(SensorData.co2_ppm.isnot(None)).order_by(SensorData.server_time.asc()).first()
last_co2 = base_query.filter(SensorData.co2_ppm.isnot(None)).order_by(SensorData.server_time.desc()).first()
co2_summary = metric_summary(aggregates[13], aggregates[14], aggregates[15], last_co2.co2_ppm if last_co2 else None)
```

`metrics` 增加 `"co2_ppm": co2_summary`；`trend` 只在 `first_co2 and last_co2` 时增加 `"co2_ppm": build_trend(first_co2.co2_ppm, last_co2.co2_ppm, 30)`。

- [ ] **Step 2: `build_report` 增加 CO₂ 聚合**

`sensor_query` 追加三列并指定标签：`func.avg(SensorData.co2_ppm).label("co2_avg")`、`func.min(...).label("co2_min")`、`func.max(...).label("co2_max")`；桶 dict 增加 `"co2_ppm": _metric(row.co2_avg, row.co2_min, row.co2_max)`；`alert_rows` 补位分支的 dict 增加 `"co2_ppm": None`。

- [ ] **Step 3: `data/history` 的 `series` 增加 CO₂**

```python
"co2_ppm": [item["co2_ppm"] for item in rows],
```

- [ ] **Step 4: 验证 history 与 summary**

```bash
curl -s "http://127.0.0.1:5000/api/data/history?device_id=Agri_IoT_002&hours=24&limit=10"
curl -s "http://127.0.0.1:5000/api/data/summary?device_id=Agri_IoT_002&hours=24"
```

预期：`series.co2_ppm` 存在且含 `null`；`metrics.co2_ppm` 的 `avg/min/max` 有数值，`latest` 与最近一次有效读数一致。

- [ ] **Step 5: 验证只有 CO₂ 空值的时间窗不报错**

```bash
curl -s "http://127.0.0.1:5000/api/data/summary?device_id=Agri_IoT_002&hours=1"
```

在 CO₂ 全为 `null` 的窗口内，预期返回 200，`metrics.co2_ppm` 的 `avg/min/max/latest` 均为 `null`，`trend.co2_ppm` 缺省，不出现 500。

- [ ] **Step 6: 验证报表**

```bash
curl -s "http://127.0.0.1:5000/api/report/summary?device_id=Agri_IoT_002&granularity=day"
```

预期：每个 `row` 都有 `co2_ppm` 键（无数据时为 `null`）。

- [ ] **Step 7: 提交**

```bash
git add backend/utils/queries.py backend/utils/reports.py backend/blueprints/data.py
git commit -m "feat: 统计与报表纳入 CO2 指标"
```

---

### Task 7: 三路执行器远程指令

**Files:**
- Modify: `backend/utils/commands.py`
- Modify: `backend/blueprints/control.py`

**Interfaces:**
- Consumes: `Device.led_mode`（`None` 表示旧设备）。
- Produces: 指令白名单新增 `set_led` / `set_fan` / `set_pump`；`validate_command` 在 `manual` 时要求 0–100 的 `brightness`/`speed`。

- [ ] **Step 1: 扩展白名单与参数校验**

`COMMAND_WHITELIST` 增加：

```python
"set_led": ("mode", {"auto", "manual", "off"}),
"set_fan": ("mode", {"auto", "manual", "off"}),
"set_pump": ("mode", {"auto", "manual", "off"}),
```

在 `validate_command` 末尾增加手动转速校验：

```python
ACTUATOR_SPEED_KEY = {"set_led": "brightness", "set_fan": "speed", "set_pump": "speed"}
speed_key = ACTUATOR_SPEED_KEY.get(command)
if speed_key and value == "manual":
    speed = params.get(speed_key)
    if not isinstance(speed, int) or isinstance(speed, bool) or not 0 <= speed <= 100:
        return f"{command} 在手动模式下必须提供 0 到 100 的 {speed_key}"
return None
```

- [ ] **Step 2: 让 `set_light` 的手动模式前置校验只作用于旧设备**

把 `control.py` 中：

```python
if command == "set_light" and device.control_mode != "manual":
```

改为：

```python
if command == "set_light" and device.led_mode is None and device.control_mode != "manual":
```

- [ ] **Step 3: 验证下发与校验**

```bash
curl -s -X POST http://127.0.0.1:5000/api/device/control -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","command":"set_fan","params":{"mode":"manual","speed":60}}'

curl -s -X POST http://127.0.0.1:5000/api/device/control -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","command":"set_fan","params":{"mode":"manual"}}'

curl -s -X POST http://127.0.0.1:5000/api/device/control -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","command":"set_pump","params":{"mode":"manual","speed":150}}'
```

预期：第一条 `success`；第二条 400（缺少 `speed`）；第三条 400（越界）。

- [ ] **Step 4: 验证离线拒绝**

停止发送上传后等待 25 秒，再执行上面的第一条请求。预期 409「设备离线，无法下发指令」。

- [ ] **Step 5: 提交**

```bash
git add backend/utils/commands.py backend/blueprints/control.py
git commit -m "feat: 指令通道支持补光/风扇/水泵模式与转速"
```

---

### Task 8: 固件联网骨架、数据上报与阈值同步

**Files:**
- Modify: `hardware/bangbangargo/platformio.ini`
- Modify: `hardware/bangbangargo/src/main.cpp`

**Interfaces:**
- Consumes: Task 2/4 的接口结构。
- Produces: `ensureWiFi()`、`uploadReading()`、`pollCommands()`（本任务为空实现）、`applyThresholdJson(JsonObjectConst)`、`ldrPercent()`、`soilPercent()`、`handleNetTick()`；全局 `wifiReady`、`lastNetTime`、`ledModeName()`、`actuatorModeName()`。

- [ ] **Step 1: 增加 ArduinoJson 依赖**

`platformio.ini` 的 `lib_deps` 追加：

```ini
    bblanchon/ArduinoJson@^6.21.5
```

- [ ] **Step 2: 增加头文件与网络配置常量**

在 `main.cpp` 顶部 include 区增加 `#include <WiFi.h>`、`#include <HTTPClient.h>`、`#include <ArduinoJson.h>`。

在引脚定义之前增加：

```cpp
const char* WIFI_SSID       = "替换为WiFi名称";
const char* WIFI_PASSWORD   = "替换为WiFi密码";
const char* BACKEND_HOST    = "10.191.39.225";
const int   BACKEND_PORT    = 5000;
const char* DEVICE_ID       = "Agri_IoT_002";
#define NET_INTERVAL_MS   5000
#define HTTP_TIMEOUT_MS   2000
#define WIFI_RETRY_MS     10000
```

- [ ] **Step 3: 把本地阈值变量改成百分比语义**

替换第 85–105 行的阈值定义，保留 CO₂、温度、浇水安全参数：

```cpp
int brightnessMinPercent = 15;
int brightnessMaxPercent = 80;
int co2LowThreshold      = 600;
int co2HighThreshold     = 1500;
float tempLowThreshold   = 28.0f;
float tempHighThreshold  = 35.0f;
int soilMinPercent       = 30;
int soilMaxPercent       = 70;
int pumpMaxRunSeconds    = 30;
int pumpCooldownSeconds  = 600;
```

把 `#define PUMP_MAX_RUN_MS` / `#define WATER_COOLDOWN_MS` 删除，改为上述秒数乘以 1000UL 使用。

- [ ] **Step 4: 增加换算与命名辅助函数**

```cpp
int rawToPercentInverted(int raw) {
  long clamped = constrain(raw, 0, ADC_MAX);
  return constrain((int)(100 - clamped * 100L / ADC_MAX), 0, 100);
}
int ldrPercent()  { return rawToPercentInverted((int)smoothLdr); }
int soilPercent() { return rawToPercentInverted((int)smoothSoil); }

const char* ledModeName() {
  switch (ledMode) {
    case LED_AUTO: return "auto"; case LED_MANUAL: return "manual";
    case LED_OFF: return "off";   case LED_BREATHE: return "breathe";
    default: return "blink";
  }
}
const char* actuatorModeName(int mode, int autoMode, int manualMode) {
  if (mode == autoMode) return "auto";
  if (mode == manualMode) return "manual";
  return "off";
}
```

- [ ] **Step 5: 增加命令回执队列与 `ensureWiFi`**

```cpp
struct CommandAck { int id; bool ok; String message; };
const int MAX_COMMAND_ACKS = 8;
CommandAck commandAcks[MAX_COMMAND_ACKS];
int commandAckCount = 0;

bool wifiReady = false;
unsigned long lastNetTime = 0;
unsigned long lastWifiRetry = 0;

void ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) { wifiReady = true; return; }
  wifiReady = false;
  if (millis() - lastWifiRetry < WIFI_RETRY_MS) return;
  lastWifiRetry = millis();
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}
```

在 `setup()` 末尾调用一次 `ensureWiFi()`。

- [ ] **Step 6: 实现 `applyThresholdJson` 与 `uploadReading`**

`applyThresholdJson(JsonObjectConst t)` 依次覆盖：`brightness_min`→`brightnessMinPercent`、`brightness_max`→`brightnessMaxPercent`、`co2_min/co2_max`、`env_temp_min/env_temp_max`→温度阈值、`soil_humidity_min/soil_humidity_max`、`pump_max_run_seconds`、`pump_cooldown_seconds`；字段缺失时保持原值。

`uploadReading()`：

1. `if (!dhtOnline) { Serial.println("DHT11 无效，跳过上传"); return; }`
2. `StaticJsonDocument<1024> doc;` 写入 `device_id`、`soil_humidity`（`soilPercent()`）、`env_temperature`、`env_humidity`、`brightness`（`ldrPercent()`）、`timestamp`（`millis()`）、`co2_ppm`（`jw01WarmedUp && jw01Online` 时写 `co2ppm`，否则 `doc["co2_ppm"] = nullptr`）。
3. 写入 `led_mode`、`led_brightness`（`ledBrightness*100/PWM_MAX`）、`fan_mode`（`actuatorModeName(fanMode, FAN_AUTO, FAN_MANUAL)`）、`fan_speed`（`fanSpeed*100/PWM_MAX`）、`pump_mode`（`actuatorModeName(pumpMode, PUMP_AUTO, PUMP_MANUAL)`）、`pump_speed`（`pumpSpeed*100/PWM_MAX`）。
4. 把 `commandAcks` 序列化为 `command_acks` 数组。
5. `HTTPClient http; http.setTimeout(HTTP_TIMEOUT_MS); http.begin(url); http.addHeader("Content-Type","application/json");`
6. 状态码 200 时解析响应，`resDoc["current_threshold"]` 非空则 `applyThresholdJson`，并 `commandAckCount = 0`。
7. 任何失败只 `Serial.printf` 打印，不修改本地状态。

URL 为 `String("http://") + BACKEND_HOST + ":" + BACKEND_PORT + "/api/esp32/upload"`。

- [ ] **Step 7: 增加空的 `pollCommands()` 与 `handleNetTick()`**

```cpp
void pollCommands() { /* Task 9 实现 */ }

void handleNetTick() {
  ensureWiFi();
  if (!wifiReady) return;
  if (millis() - lastNetTime < NET_INTERVAL_MS) return;
  lastNetTime = millis();
  uploadReading();
  pollCommands();
}
```

- [ ] **Step 8: 在 `loop()` 中调用**

`loop()` 末尾、50ms 节流判断之前调用 `handleNetTick();`，保证安全相关逻辑（水泵超时）在网络请求之前执行。

- [ ] **Step 9: 编译固件**

```bash
pio run -d hardware/bangbangargo
```

若本机未安装 PlatformIO CLI，用 VS Code 的 PlatformIO「Build」按钮。预期：编译成功，无 `ledcAttach` / `ArduinoJson` 相关错误。

- [ ] **Step 10: 联调验证**

烧录后打开串口，同时重启后端。预期：

- 串口每 5 秒打印上传请求（可加一行 `Serial.println("上传完成")`）。
- `curl -s "http://127.0.0.1:5000/api/device/status?device_id=Agri_IoT_002"` 显示 `online: true`，`latest_data` 的土壤/光照为 0–100 的百分比。
- 在网页临时用 `POST /api/threshold/update` 改 `brightness_max` 为 50，串口下一轮上报后 `STATUS` 显示新值（Task 11 完成后可完整验证自动补光）。

- [ ] **Step 11: 提交**

```bash
git add hardware/bangbangargo/platformio.ini hardware/bangbangargo/src/main.cpp
git commit -m "feat: 新固件接入 WiFi 上报与阈值同步"
```

---

### Task 9: 固件指令轮询与三路执行器控制

**Files:**
- Modify: `hardware/bangbangargo/src/main.cpp`

**Interfaces:**
- Consumes: Task 8 的 `pollCommands()` 占位、`commandAcks`、`applyThresholdJson`、`wifiReady`。
- Produces: `pollCommands()` 解析 `set_led` / `set_fan` / `set_pump` 并执行；`startPumpManual()` 与 `stopPump()` 辅助函数（Task 10 复用）；`queueAck(int id, bool ok, const char* message)`。

- [ ] **Step 1: 增加 `queueAck` 与水泵启停辅助**

```cpp
void queueAck(int id, bool ok, const char* message) {
  if (commandAckCount >= MAX_COMMAND_ACKS) return;
  commandAcks[commandAckCount++] = {id, ok, String(message)};
}

void startPumpManual(int target = PWM_MAX) {
  pumpMode = PUMP_MANUAL;
  pumpTarget = target;
  pumpRunning = true;
  pumpStartTime = millis();
}

void stopPump() {
  pumpRunning = false;
  pumpTarget = 0;
  pumpSpeed = 0;
  setPump(0);
}
```

- [ ] **Step 2: 实现 `pollCommands()`**

请求 `String("http://") + BACKEND_HOST + ":" + BACKEND_PORT + "/api/esp32/commands?device_id=" + DEVICE_ID`，`StaticJsonDocument<2048>` 解析，遍历 `doc["data"]["commands"]`：

- `set_led`：`mode` 为 `auto` → `ledMode = LED_AUTO`；`manual` → `ledMode = LED_MANUAL` 且 `ledTarget = map(brightness, 0, 100, 0, PWM_MAX)`；`off` → `ledMode = LED_OFF`、`ledBrightness = 0`、`setLED(0)`。
- `set_fan`：同理映射到 `fanMode` / `fanTarget`；`off` 时 `fanSpeed = 0` 并 `setFan(0)`。
- `set_pump`：`auto` → `pumpMode = PUMP_AUTO`；`manual` → `startPumpManual(map(speed, 0, 100, 0, PWM_MAX))`；`off` → `pumpMode = PUMP_OFF` 并 `stopPump()`。
- 其他指令：`queueAck(id, false, "unknown command")`。

每条成功执行的指令 `queueAck(id, true, "")`。HTTP 失败或解析失败时直接返回，不写回执。

- [ ] **Step 3: 让语音与串口的水泵开启复用 `startPumpManual()`**

`dispatchVoice` 的 `VA_PUMP_ON` 与串口 `PUMP ON` 改为调用 `startPumpManual()`；`VA_PUMP_OFF` 与 `PUMP OFF` 改为调用 `stopPump()`。语音/串口关闭水泵时把 `lastWaterTime = millis()` 记在 Task 10 的统一函数里。

- [ ] **Step 4: 编译**

```bash
pio run -d hardware/bangbangargo
```

预期：编译成功。

- [ ] **Step 5: 联调验证**

```bash
curl -s -X POST http://127.0.0.1:5000/api/device/control -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","command":"set_fan","params":{"mode":"manual","speed":60}}'
sleep 6
curl -s "http://127.0.0.1:5000/api/device/status?device_id=Agri_IoT_002"
```

预期：串口打印执行 `set_fan`；`latest_command.status` 变为 `executed`；`device.fan_mode` 为 `manual`、`fan_speed` 约 60。

再对 `set_led`、`set_pump` 各验证一次。

- [ ] **Step 6: 提交**

```bash
git add hardware/bangbangargo/src/main.cpp
git commit -m "feat: 新固件支持补光/风扇/水泵远程控制"
```

---

### Task 10: 本地判断改为百分比与水泵安全统一

**Files:**
- Modify: `hardware/bangbangargo/src/main.cpp`

**Interfaces:**
- Consumes: Task 8 的百分比变量与换算函数；Task 9 的 `startPumpManual()` / `stopPump()`。
- Produces: `enforcePumpSafety()`（每轮循环调用）；自动补光、自动浇灌、自动排风全部按百分比判断。

- [ ] **Step 1: 增加 `enforcePumpSafety()`**

```cpp
void enforcePumpSafety() {
  if (!pumpRunning) return;
  if (millis() - pumpStartTime < (unsigned long)pumpMaxRunSeconds * 1000UL) return;
  stopPump();
  lastWaterTime = millis();
  if (pumpMode == PUMP_MANUAL) pumpMode = PUMP_OFF;
  Serial.println("⚠️ 水泵: 安全超时，强制停止！");
}
```

在 `loop()` 里 50ms 节流判断之前、`handleNetTick()` 之前调用。

- [ ] **Step 2: 删除 `handlePUMPAuto` 内原有超时分支**

把第 517–525 行的超时判断整段删除（已由 `enforcePumpSafety` 统一处理）。

- [ ] **Step 3: 自动浇灌改用百分比**

`handlePUMPAuto()` 中：

- `int soil = soilPercent();`
- 冷却判断：`if (now - lastWaterTime < (unsigned long)pumpCooldownSeconds * 1000UL) return;`（`pumpCooldownSeconds == 0` 时不等待）。
- 启动条件：`if (soil <= soilMinPercent) { pumpTarget = PWM_MAX; pumpRunning = true; pumpStartTime = now; ... }`
- 停止条件：`if (soil >= soilMaxPercent) { lastWaterTime = now; stopPump(); ... }`

- [ ] **Step 4: 自动补光改用百分比**

`handleLEDAuto()` 中：

```cpp
int b = ldrPercent();
if (b <= brightnessMinPercent) ledTarget = PWM_MAX;
else if (b >= brightnessMaxPercent) ledTarget = 0;
else ledTarget = constrain(map(b, brightnessMinPercent, brightnessMaxPercent, PWM_MAX, 0), 0, PWM_MAX);
```

- [ ] **Step 5: 风扇在 JW01 预热/离线时只按温度调速**

`handleFANAuto()` 中两处 `fanByCO2 = PWM_MAX/2;` 改为 `fanByCO2 = 0;`：预热期与离线/超时都视为「没有 CO₂ 依据」，由温度分支决定风速。`jw01Online = false` 的置位保留。

- [ ] **Step 6: 手动/语音/串口停止水泵时记录冷却起点**

在 `stopPump()` 之后由调用方补 `lastWaterTime = millis();`：串口 `PUMP OFF`、语音 `VA_PUMP_OFF`、远端 `set_pump` 的 `off` 分支各加一行。

- [ ] **Step 7: 编译并验证自动控制仍按预期工作**

```bash
pio run -d hardware/bangbangargo
```

烧录后串口执行 `PUMP ON`，等待超过 `pumpMaxRunSeconds`（先用 `SET` 无法改，可把默认改为 10 秒临时验证），预期自动打印安全超时并停止；随后 `PUMP AUTO` 在冷却期内不启动。

- [ ] **Step 8: 验证远端手动启动也受超时约束**

```bash
curl -s -X POST http://127.0.0.1:5000/api/device/control -H "Content-Type: application/json" \
  -d '{"device_id":"Agri_IoT_002","command":"set_pump","params":{"mode":"manual","speed":100}}'
```

预期：串口启动水泵，超过 `pumpMaxRunSeconds` 后自动停止，网页下一轮显示 `pump_mode=off`、`pump_speed=0`。

- [ ] **Step 9: 提交**

```bash
git add hardware/bangbangargo/src/main.cpp
git commit -m "refactor: 本地阈值改用百分比并统一水泵安全超时"
```

---

### Task 11: 串口命令与 STATUS/HELP 百分比化

**Files:**
- Modify: `hardware/bangbangargo/src/main.cpp:575-840`

**Interfaces:**
- Consumes: Task 8 的百分比变量。
- Produces: `SET DARK/BRIGHT/DRY/WET` 接受 0–100；`HELP`、`STATUS`、`printStatus()`、`autoReportTick()` 显示百分比。

- [ ] **Step 1: 改造四个阈值命令**

- `SET DARK <0-100>` → `brightnessMinPercent`，要求 `< brightnessMaxPercent`。
- `SET BRIGHT <0-100>` → `brightnessMaxPercent`，要求 `> brightnessMinPercent`。
- `SET DRY <0-100>` → `soilMinPercent`（越干越接近 0 不应触发浇水；语义为「低于此值开始浇水」）。
- `SET WET <0-100>` → `soilMaxPercent`，要求 `> soilMinPercent`。

错误提示同步改为百分数文案。

- [ ] **Step 2: 新增浇水安全参数串口命令**

```cpp
else if (cu.startsWith("SET PUMPRUN ")) { /* 5~3600 秒 → pumpMaxRunSeconds */ }
else if (cu.startsWith("SET PUMPCD "))  { /* 0~86400 秒 → pumpCooldownSeconds */ }
```

- [ ] **Step 3: 更新 `printStatus()`**

把 `ldr`、`soil` 改为 `ldrPercent()` / `soilPercent()`；把阈值展示改为百分比；水泵冷却剩余时间用 `pumpCooldownSeconds`。

- [ ] **Step 4: 更新 `autoReportTick()`**

`autoReportTick()` 中 `readLDR()` / `readSoil()` 改为 `ldrPercent()` / `soilPercent()`；事件比较的阈值保持原样。

- [ ] **Step 5: 更新 `printHelp()`**

阈值区改为：`SET DARK/BRIGHT <0-100>`、`SET DRY/WET <0-100>`、`SET PUMPRUN <秒>`、`SET PUMPCD <秒>`。

- [ ] **Step 6: 编译与串口验证**

```bash
pio run -d hardware/bangbangargo
```

串口依次输入 `SET DARK 10`、`SET DARK 90`（应被拒绝，因为 > BRIGHT）、`STATUS`、`HELP`。预期：合法值接受并打印百分比，非法值打印「须小于…」，`STATUS` 全部为百分比。

- [ ] **Step 7: 提交**

```bash
git add hardware/bangbangargo/src/main.cpp
git commit -m "refactor: 串口阈值命令与状态输出改为百分比"
```

---

### Task 12: 前端增加 CO₂ 指标

**Files:**
- Modify: `frontend/js/main.js:14-26`
- Modify: `frontend/index.html`（指标卡容器外的概览统计区、版本号）
- Modify: `frontend/css/style.css`（CO₂ 色调变量）

**Interfaces:**
- Consumes: Task 4 的 `latest_data.co2_ppm`；Task 6 的 `series.co2_ppm`、`metrics.co2_ppm`、`trend.co2_ppm`。
- Produces: `METRICS` / `REPORT_METRICS` 含 `co2_ppm`；图表第三条 Y 轴（`axis: 2`）。

- [ ] **Step 1: 扩展 `METRICS` 与 `REPORT_METRICS`**

```js
{ key: "co2_ppm", label: "CO₂ 浓度", color: "#a58bff", unit: "ppm", decimals: 0, axis: 2, gaugeMax: 3000 },
```

`REPORT_METRICS` 追加 `{ key: "co2_ppm", label: "CO₂ 浓度", unit: "ppm" }`。

- [ ] **Step 2: 图表增加第三条 Y 轴**

`renderChart()` 的 `yAxis` 数组追加：

```js
{
    type: "value",
    name: "ppm",
    nameTextStyle: { color: "#5c6f60" },
    scale: true,
    position: "right",
    axisLabel: { color: "#5c6f60", fontSize: 11, fontFamily: "JetBrains Mono, monospace" },
    splitLine: { show: false },
},
```

空数据分支的 `yAxis` 补第三个 `{ show: false }`；`grid.right` 调整为 `"7%"`。环境温度轴保持默认位置，CO₂ 轴使用右侧 `position: "right"`。

- [ ] **Step 3: 阈值/告警展示兼容 CO₂**

`applyThreshold` 中追加 `co2_ppm` 的阈值文案：

```js
document.getElementById("thr-desc-co2_ppm").textContent =
    `阈值: ${threshold.co2_min} ~ ${threshold.co2_max} ppm`;
```

`renderThresholdBars` 的 `ranges` 增加：

```js
co2_ppm: state.threshold ? [state.threshold.co2_min, state.threshold.co2_max] : null,
```

`thresholdLines` 增加：

```js
case "co2_ppm":
    return [mk(t.co2_min, "CO₂下限"), mk(t.co2_max, "CO₂上限")];
```

- [ ] **Step 4: 概览统计增加 CO₂ 卡片**

在 `index.html` 的 `insight-grid` 第四张卡片之后增加：

```html
<article class="insight-card">
    <span class="insight-label co2">CO₂ 浓度</span>
    <strong id="summary-co2" class="insight-value">--</strong>
    <small id="summary-co2-detail">等待统计数据</small>
</article>
```

`applySummary` 中增加：

```js
setInsight("summary-co2", metrics.co2_ppm, "ppm", summary.trend?.co2_ppm);
```

- [ ] **Step 5: 所有取值为 `null` 的展示点显示 `--`**

注意 `Number(null) === 0`，现有写法会把空 CO₂ 显示成 0。需要显式改：

- `applyRealtime`：先判断 `const raw = data[metric.key]; const value = raw == null ? NaN : Number(raw);`，再沿用 `Number.isFinite`。
- `renderSparklines`：`.filter((row) => row[metric.key] != null)` 后再 `Number`。
- `renderThresholdBars`：`const raw = data ? data[metric.key] : null; const value = raw == null ? NaN : Number(raw);`。
- `setInsight`：把 `if (!metric)` 改为 `if (!metric || metric.avg == null)`。

- [ ] **Step 6: 概览统计卡片样式**

在 `frontend/css/style.css` 为 `.insight-label.co2` 指定颜色（与 `METRICS` 中一致的 `#a58bff`）。

- [ ] **Step 7: 浏览器验证**

```bash
cd frontend && python -m http.server 8000
```

打开 http://127.0.0.1:8000，选择 `Agri_IoT_002`。预期：出现 CO₂ 指标卡；趋势图第三条轴为 ppm；概览统计出现 CO₂；分析列表出现 CO₂ 条目；CO₂ 为 `null` 的时段显示 `--`。

- [ ] **Step 7: 提交**

```bash
git add frontend/js/main.js frontend/index.html frontend/css/style.css
git commit -m "feat: 前端新增 CO2 指标卡与趋势轴"
```

---

### Task 13: 阈值表单与历史展示新字段

**Files:**
- Modify: `frontend/index.html:259-264`（补光阈值组）
- Modify: `frontend/js/main.js:612-632`（`applyThreshold`）、`1028-1043`（阈值历史）、`1067-1108`（`updateThreshold`）

**Interfaces:**
- Consumes: Task 2/3 的阈值序列化字段。
- Produces: 表单控件 `#brightness-max`、`#co2-min`、`#co2-max`、`#pump-run`、`#pump-cooldown`；`updateThreshold` 提交五个新字段。

- [ ] **Step 1: 补光阈值改为上下限一对**

把 `index.html` 中 `single` 输入框替换为：

```html
<div class="input-pair">
    <input type="number" step="1" min="0" max="100" id="brightness-min" placeholder="暗下限">
    <span>~</span>
    <input type="number" step="1" min="0" max="100" id="brightness-max" placeholder="亮上限">
</div>
```

- [ ] **Step 2: 增加 CO₂ 与浇水安全参数表单组**

在补光组之后增加 CO₂ 上下限（`type="number" step="10" min="0" max="10000"`，id `co2-min` / `co2-max`），以及：

```html
<div class="form-group">
    <label><i class="tag-dot"></i>浇水安全（秒）</label>
    <div class="input-pair">
        <input type="number" step="1" min="5" max="3600" id="pump-run" placeholder="单次最长">
        <span>~</span>
        <input type="number" step="1" min="0" max="86400" id="pump-cooldown" placeholder="冷却间隔">
    </div>
</div>
```

- [ ] **Step 3: `applyThreshold` 回填与文案**

```js
document.getElementById("brightness-max").value = threshold.brightness_max;
document.getElementById("co2-min").value = threshold.co2_min;
document.getElementById("co2-max").value = threshold.co2_max;
document.getElementById("pump-run").value = threshold.pump_max_run_seconds;
document.getElementById("pump-cooldown").value = threshold.pump_cooldown_seconds;
document.getElementById("thr-desc-brightness").textContent =
    `补光: ${threshold.brightness_min}% ~ ${threshold.brightness_max}%`;
```

- [ ] **Step 4: `updateThreshold` 收集与校验**

payload 增加 `brightness_max`、`co2_min`、`co2_max`、`pump_max_run_seconds`、`pump_cooldown_seconds`，校验：

```js
if (payload.co2_min >= payload.co2_max) { showToast("CO₂ 最小值必须小于最大值", "error"); return; }
if (payload.brightness_min >= payload.brightness_max) { showToast("补光下限必须小于上限", "error"); return; }
if (!(payload.pump_max_run_seconds >= 5 && payload.pump_max_run_seconds <= 3600)) {
    showToast("单次最长浇水时间必须在 5 到 3600 秒之间", "error"); return;
}
if (!(payload.pump_cooldown_seconds >= 0 && payload.pump_cooldown_seconds <= 86400)) {
    showToast("冷却间隔必须在 0 到 86400 秒之间", "error"); return;
}
```

- [ ] **Step 5: 阈值历史展示新字段**

`renderThresholdHistory` 的卡片增加：

```html
<div class="row"><span>CO₂ 浓度</span><span>${item.co2_min} ~ ${item.co2_max} ppm</span></div>
<div class="row"><span>补光范围</span><span>${item.brightness_min}% ~ ${item.brightness_max}%</span></div>
<div class="row"><span>浇水安全</span><span>${item.pump_max_run_seconds}s / 冷却 ${item.pump_cooldown_seconds}s</span></div>
```

- [ ] **Step 6: 浏览器验证**

在网页修改 CO₂ 上限与浇水参数并保存。预期：保存成功、历史多一条、刷新后数值保持；把 CO₂ 下限设为大于上限时被前端拦截。

- [ ] **Step 7: 提交**

```bash
git add frontend/index.html frontend/js/main.js
git commit -m "feat: 阈值面板支持 CO2 与浇水安全参数"
```

---

### Task 14: 三路执行器控制面板

**Files:**
- Modify: `frontend/index.html:311-329`
- Modify: `frontend/js/main.js:440-513`（`applyWriteAvailability` / `renderControl`）、`165-191`（`bindEvents`）
- Modify: `frontend/css/style.css`（执行器行样式）

**Interfaces:**
- Consumes: Task 2 的 `serialize_device` 新字段；Task 7 的 `set_led` / `set_fan` / `set_pump`。
- Produces: `#actuator-new` 面板（三行），`#actuator-legacy` 保留旧控件；`renderActuators(device)`。

- [ ] **Step 1: 拆分 HTML 为新旧两套**

把现有 `.control-box` 包进 `id="actuator-legacy"`，并在它之前新增：

```html
<div class="control-box" id="actuator-new" hidden>
    <div class="actuator-row" data-actuator="led">
        <span class="actuator-name">💡 补光</span>
        <div class="chip-row" data-mode-group="led">
            <button type="button" class="chip" data-mode="auto">自动</button>
            <button type="button" class="chip" data-mode="manual">手动</button>
            <button type="button" class="chip" data-mode="off">关闭</button>
        </div>
        <input type="range" min="0" max="100" step="1" data-speed="led">
        <span class="actuator-read" data-read="led">--</span>
    </div>
    <div class="actuator-row" data-actuator="fan">
        <span class="actuator-name">🌬 风扇</span>
        <div class="chip-row" data-mode-group="fan">
            <button type="button" class="chip" data-mode="auto">自动</button>
            <button type="button" class="chip" data-mode="manual">手动</button>
            <button type="button" class="chip" data-mode="off">关闭</button>
        </div>
        <input type="range" min="0" max="100" step="1" data-speed="fan">
        <span class="actuator-read" data-read="fan">--</span>
    </div>
    <div class="actuator-row" data-actuator="pump">
        <span class="actuator-name">💧 水泵</span>
        <div class="chip-row" data-mode-group="pump">
            <button type="button" class="chip" data-mode="auto">自动</button>
            <button type="button" class="chip" data-mode="manual">手动</button>
            <button type="button" class="chip" data-mode="off">关闭</button>
        </div>
        <input type="range" min="0" max="100" step="1" data-speed="pump">
        <span class="actuator-read" data-read="pump">--</span>
    </div>
    <div class="control-meta" id="actuator-meta">最近指令：--</div>
</div>
```

- [ ] **Step 2: 绑定事件**

`bindEvents` 中增加：

```js
document.querySelectorAll("#actuator-new [data-mode-group]").forEach((group) => {
    const name = group.dataset.modeGroup;
    group.querySelectorAll(".chip").forEach((chip) => {
        chip.addEventListener("click", () => {
            if (name === "led") sendCommand("set_led", { mode: chip.dataset.mode });
            else if (name === "fan") sendCommand("set_fan", { mode: chip.dataset.mode });
            else sendCommand("set_pump", { mode: chip.dataset.mode });
        });
    });
});

document.querySelectorAll("#actuator-new [data-speed]").forEach((slider) => {
    const name = slider.dataset.speed;
    slider.addEventListener("change", () => {
        const value = Number.parseInt(slider.value, 10);
        if (name === "led") sendCommand("set_led", { mode: "manual", brightness: value });
        else if (name === "fan") sendCommand("set_fan", { mode: "manual", speed: value });
        else sendCommand("set_pump", { mode: "manual", speed: value });
    });
});
```

- [ ] **Step 3: 渲染时切换新旧面板**

`renderControl` 开头：

```js
const isNewDevice = Boolean(device && (device.led_mode || device.fan_mode || device.pump_mode));
document.getElementById("actuator-new").hidden = !isNewDevice;
document.getElementById("actuator-legacy").hidden = isNewDevice;
if (isNewDevice) { renderActuators(data); return; }
```

`renderActuators(data)`：从 `device` 读取 `led_mode` / `led_brightness` / `fan_mode` / `fan_speed` / `pump_mode` / `pump_speed`：

- 每个 `[data-mode-group]` 把 `dataset.mode === mode` 的 chip 设为 `is-active`，离线时全部 `disabled`。
- 对应 `[data-speed]` 的 `value` 设为该执行器转速；`disabled` 为离线或模式不是 `manual`。
- `[data-read]` 文案：`${modeLabel} · ${speed}%`；LED 为 `breathe` 时文案为「呼吸灯」，`blink` 时为「闪烁」，且无 chip 高亮、slider 禁用。
- `#actuator-meta` 显示最近指令状态，复用 `commandStatusLabel`。

- [ ] **Step 4: `applyWriteAvailability` 覆盖新面板**

```js
document.querySelectorAll("#actuator-new .chip, #actuator-new input[type=range]").forEach((el) => {
    if (state.connection !== "online") el.disabled = true;
});
```

（具体的手动模式启用逻辑由 `renderActuators` 负责。）

- [ ] **Step 5: 样式**

`.actuator-row` 使用 grid 三列（名称 / chips / slider + 读数），窄屏改为两行；滑块沿用现有表单风格。

- [ ] **Step 6: 浏览器验证**

设备在线时：

1. 点击风扇「手动」，滑块拖到 40% 并松手 → 提示「指令已下发」，约 5 秒后界面显示 `手动 · 40%`。
2. 点击水泵「关闭」→ 水泵停止，界面为「关闭 · 0%」。
3. 把串口切到 `LED BREATHE`，界面补光行显示「呼吸灯」，无 chip 高亮。
4. 断网或拔 WiFi → 三个执行器的按钮与滑块全部禁用。

- [ ] **Step 7: 提交**

```bash
git add frontend/index.html frontend/js/main.js frontend/css/style.css
git commit -m "feat: 前端新增三路执行器控制面板"
```

---

### Task 15: 报表、CSV 与缓存版本收尾

**Files:**
- Modify: `frontend/js/main.js:1135-1158`（历史 CSV）、`1218-1287`（报表与报表 CSV）
- Modify: `frontend/index.html:11` 与 `384`（版本号）
- Modify: `AGENTS.md`（架构说明补一条新设备与 CO₂）

**Interfaces:**
- Consumes: Task 6 的 `co2_ppm`；Task 12 的 `REPORT_METRICS`。
- Produces: 历史 CSV 含 `co2_ppm` 列；报表表格与 CSV 含 CO₂ 三列。

- [ ] **Step 1: 历史 CSV 增加 CO₂ 列**

`headers` 中在 `brightness` 之后插入 `"co2_ppm"`；行映射改为 `row[key] ?? ""`，避免空 CO₂ 导出成字符串 `null`。

- [ ] **Step 2: 报表表格与 CSV 增加 CO₂**

`applyReport` 与 `exportReportCsv` 均基于 `REPORT_METRICS` 循环，追加条目后自动生效；确认 `value` 为 `null` 时输出 `--` / 空字符串（现有逻辑已覆盖）。报表空行的 `colspan` 计算 `2 + REPORT_METRICS.length * 3 + 1` 保持不变。

- [ ] **Step 3: 提升静态资源版本号**

`index.html` 中 `style.css?v=8` 改为 `?v=9`，`main.js?v=8` 改为 `?v=9`。

- [ ] **Step 4: 更新 `AGENTS.md`**

在后端架构与关键机制两节补充：新设备 `Agri_IoT_002` 使用 `set_led` / `set_fan` / `set_pump`，执行器最新状态存在 `devices`；`sensor_data.co2_ppm` 可为空；阈值新增 CO₂ 与浇水安全参数；迁移脚本 `v1.0.2.sql`。

- [ ] **Step 5: 浏览器验证**

打开报表区：日报表格出现 CO₂ 三列；导出 CSV 用 Excel 打开中文与数值正常；历史 CSV 含 `co2_ppm` 列。

- [ ] **Step 6: 提交**

```bash
git add frontend/js/main.js frontend/index.html AGENTS.md
git commit -m "feat: 报表与 CSV 纳入 CO2 指标"
```

---

## 完成后整体验证

1. 执行 `database/migrations/v1.0.2.sql`，重启后端，烧录新固件。
2. 网页选择 `Agri_IoT_002`，确认四项基础指标 + CO₂ 正常，设备在线。
3. 网页改阈值 → 5 秒内串口 `STATUS` 显示新值，自动补光/排风/浇水按新阈值动作。
4. 网页分别设置三路执行器的自动/手动/关闭与转速 → 设备执行并回执 `executed`。
5. 拔 WiFi 30 秒 → 网页离线、写操作禁用；恢复后自动重连。
6. 水泵远端手动启动超过单次最长运行 → 自动停止，冷却期内不再启动。
7. 旧设备 `Agri_IoT_001` 数据仍可在设备列表查看。
