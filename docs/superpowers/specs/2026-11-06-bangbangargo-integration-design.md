# 新设备 bangbangargo 接入农芯智联 设计文档

> 日期：2026-11-06
> 状态：待评审
> 来源：2026-11-06 讨论确认 + 新固件 `hardware/bangbangargo/src/main.cpp`

## 1. 背景与目标

现场设备已更换。新设备固件（bangbangargo v3.0）是一套完整的本地闭环控制器：补光、CO₂/温度排风、土壤自动浇灌、JW01 CO₂ 与 DHT11 采集、语音模块、串口命令行，但完全没有 WiFi 与后端通信。

本次把新设备接入现有农芯智联系统，继续复用现有 Flask 后端与前端控制台，不新建系统。

目标：

1. 新设备每 5 秒上报四项原指标（土壤湿度、环境温度、环境湿度、光照）加 CO₂，数据入库、进趋势图与报表、参与告警。
2. 网页是阈值的唯一修改入口；设备定时从后端拉取最新阈值，板载自动控制继续作为兜底。
3. 补光、风扇、水泵三个执行器都能在网页上手动控制，包括开关、模式（自动/手动/关闭）与 0–100% 转速。
4. 执行器运行状态只做实时展示，不进入历史曲线与 CSV。
5. 浇水的两个安全参数（单次最长运行、冷却间隔）同样可在网页修改。

## 2. 范围

### 2.1 目标

- 新固件接入 `/api/esp32/upload` 与 `/api/esp32/commands`，数据与指令闭环。
- CO₂ 成为后端正式指标：入库、实时卡片、趋势图、报表、CSV、告警。
- 三个执行器的模式与转速可在网页设置，设备 5 秒内执行并回执。
- 阈值面板覆盖新设备全部控制参数，设备每次上传后应用最新阈值。

### 2.2 非目标

- 不改旧固件 `hardware/nzxl/nzxl.ino`；旧设备数据继续保留、仍可查看。
- 不做执行器状态历史曲线、审计页面。
- 不做 OTA、配网页面、设备端 Web 页面。
- 不改语音模块与串口命令行的本地功能。
- 不引入前端构建系统、WebSocket/MQTT。

### 2.3 反目标（做了也算失败）

- 网页显示的执行器状态与设备真实状态长期不一致。
- 设备离线时仍能下发指令而不报错。
- 板载自动控制因为联网阻塞而失效或明显迟滞（尤其水泵安全超时）。
- 网页改完阈值后，设备下一轮仍用旧值判断。
- CO₂ 缺失（JW01 预热/离线）时上传失败或告警误报。

## 3. 已确认的决定

| 决定 | 内容 |
| --- | --- |
| 接入方式 | 接入现有后端与前端，不新建系统 |
| 控制分工 | 板载自动控制保留作兜底；网页是阈值唯一来源 |
| 阈值同步 | 复用上传响应里的 `current_threshold`，设备每次上传后应用 |
| 远端控制范围 | 补光、风扇、水泵三个执行器全部支持，含 0–100% 转速 |
| 执行器状态 | 仅实时展示，不入 `sensor_data` 历史 |
| 安全参数 | `单次最长运行`、`冷却间隔` 可在网页修改 |
| 设备编号 | 使用新编号 `Agri_IoT_002`，与旧设备数据分开 |

## 4. 现状与差距

现有链路按旧设备设计：

- `nzxl.ino` 每 5 秒上报四项指标（均为 0–100 百分比），并轮询 `set_light` / `set_mode` 指令。
- `sensor_data` 只有四列；`thresholds` 只有四项阈值的上下限（光敏只有 `brightness_min`）。
- 告警只按四项指标生成。
- `devices` 只记录 `light_state`、`control_mode`。
- 指令白名单只有 `set_light`、`set_mode`。
- 前端 METRICS 固定四项，控制面板只有补光灯开关与自动/手动切换。

新固件多出：CO₂（ppm）、风扇、水泵、三执行器的模式与 PWM 转速、本地阈值与浇水安全参数，且使用原始 ADC 值（0–4095）判断，而非百分比。

## 5. 数据模型变更

### 5.1 `sensor_data`

新增：

- `co2_ppm` `INT NULL` — JW01 读数；预热或离线时为 `NULL`。

保留原四列不变。旧设备不上报 CO₂，该列为空，不影响旧数据与旧固件。

### 5.2 `thresholds`

新增：

- `co2_min` `INT`，默认 600
- `co2_max` `INT`，默认 1500
- `brightness_max` `INT`，默认 80
- `pump_max_run_seconds` `INT`，默认 30
- `pump_cooldown_seconds` `INT`，默认 600

既有 `brightness_min` 继续存在，含义变为「暗到需要满功率补光的光照百分比」。

阈值仍是全局最新一行为准（追加式），不区分设备。旧设备已停用，可按新设备语义解释。

### 5.3 `devices`

新增最新状态列：

- `led_mode` `VARCHAR(8)` — `auto` / `manual` / `off` / `breathe` / `blink`
- `led_brightness` `INT` — 0–100
- `fan_mode` `VARCHAR(8)` — `auto` / `manual` / `off`
- `fan_speed` `INT` — 0–100
- `pump_mode` `VARCHAR(8)` — `auto` / `manual` / `off`
- `pump_speed` `INT` — 0–100
- `actuator_updated_at` `DATETIME`

上传时 `led_mode` 接受全部五种值；`breathe` / `blink` 只能由本地串口触发，网页只读展示，`set_led` 仍只允许 `auto` / `manual` / `off`。

保留旧字段 `light_state` / `control_mode` / `state_updated_at`，供旧设备继续使用。

### 5.4 迁移

新增 `database/migrations/v1.0.2.sql`，对已有库执行 `ALTER TABLE` 添加上述列。`db.create_all()` 不会给已有表加列，必须执行迁移。

同时更新 `database/agri_iot.sql` 中 `sensor_data`、`thresholds`、`devices` 三处 `CREATE TABLE` 定义，让按现有文档「导入快照」安装的新环境也带新列；示例数据不需要重新生成。

## 6. 设备上传协议

现有字段保持兼容，新增字段均为可选，旧固件继续可用。

```json
{
  "device_id": "Agri_IoT_002",
  "soil_humidity": 42.5,
  "env_temperature": 26.3,
  "env_humidity": 61.0,
  "brightness": 18,
  "co2_ppm": 780,
  "timestamp": 123456789,
  "led_mode": "auto",
  "led_brightness": 100,
  "fan_mode": "auto",
  "fan_speed": 35,
  "pump_mode": "auto",
  "pump_speed": 0,
  "command_acks": [
    { "id": 12, "status": "executed" }
  ]
}
```

约定：

- `soil_humidity`、`env_humidity`、`brightness`、各 `*_speed`、`led_brightness` 都是 0–100。
- `brightness` 越大越亮；`soil_humidity` 越大越湿（与旧设备一致）。
- `co2_ppm` 为 `null` 时代表本次无有效读数，不参与告警。
- 执行器字段缺省时表示该设备不上报执行器状态（旧设备）。
- `timestamp` 沿用 `millis()`；查询与展示一律用后端 `server_time`。
- DHT11 读数无效时，固件跳过本次上传（与旧固件一致），但仍继续轮询指令，因此设备不会被判离线；读数恢复后自动继续上报，避免 0°C 假数据与误告警。

上传响应保持现有结构，`current_threshold` 扩展新增字段。设备每次上传后用响应刷新本地阈值。

## 7. 下行指令

指令白名单新增三条，保留旧两条：

| 指令 | 参数 | 说明 |
| --- | --- | --- |
| `set_led` | `mode`: `auto`/`manual`/`off`；`brightness`: 0–100，`manual` 时必填 | 补光 |
| `set_fan` | `mode`: `auto`/`manual`/`off`；`speed`: 0–100，`manual` 时必填 | 风扇 |
| `set_pump` | `mode`: `auto`/`manual`/`off`；`speed`: 0–100，`manual` 时必填 | 水泵 |
| `set_light` | `state`: `on`/`off` | 旧设备保留 |
| `set_mode` | `mode`: `auto`/`manual` | 旧设备保留 |

规则：

- 新指令本身就是切换模式，不再要求设备预先是手动模式；`set_light` 的手动模式前置校验只对旧设备保留。
- 下发前仍校验设备在线（最近一次请求 ≤ 20 秒），离线返回 409。
- 设备执行后通过上传带 `command_acks` 回执；未知指令或参数错误回 `failed` 并带 `message`。
- 水泵远端 `manual` 启动不受冷却期限制（用户显式操作），但仍受「单次最长运行」约束。
- 「单次最长运行」对自动、网页手动、语音、串口四种启动方式一律生效。超时后水泵停止并记录冷却起点：当时是手动模式则模式置为 `off`，自动模式保持 `auto` 并进入冷却。
- 手动、语音、串口停止水泵时同样记录冷却起点，避免自动逻辑立刻重启。
- 参数范围：`pump_max_run_seconds` 为 5–3600；`pump_cooldown_seconds` 为 0–86400，`0` 表示不设冷却等待（不表示关闭超时保护）。
- 设备离线、模式不合法、转速越界均返回明确的 4xx 错误。

## 8. 固件改造

### 8.1 连接与配置

- 引入 `WiFi.h`、`HTTPClient.h`、`ArduinoJson`；`platformio.ini` 增加 ArduinoJson 依赖。
- 顶部集中配置：WiFi `ssid`/`password`、`BACKEND_IP`/`BACKEND_PORT`、`deviceId = "Agri_IoT_002"`。
- WiFi 断线时继续本地自动控制，并周期性重连。

### 8.2 上传与指令轮询

- 每 5 秒执行一次上传 + 指令轮询，与后端 20 秒在线判定匹配。
- 上传带全部传感器数据与执行器状态；成功后用响应里的 `current_threshold` 覆盖本地阈值。
- 指令轮询返回后按第 7 节执行，并缓存回执到下一次上传。
- 保持单 `loop()` 架构，不引入 RTOS 任务；每次 HTTP 超时 2 秒，上传与轮询串行执行。
- 每轮先执行水泵超时、冷却等安全判断，再发网络请求。最坏情况下网络阻塞约 4 秒，水泵安全超时最多迟 4 秒触发，可接受。
- 网络失败只打印日志，继续本地控制；WiFi 断线时跳过网络阶段。

### 8.3 本地阈值改为百分比

板子当前用原始 ADC 值比较。为与网页阈值一致：

- 光照百分比：`brightness = 100 - raw / 4095 * 100`（越大越亮）。
- 土壤湿度百分比：`soil = 100 - raw / 4095 * 100`（越大越湿）。
- 补光：`brightness <= brightness_min` 满功率，`brightness >= brightness_max` 关闭，中间线性映射。
- 风扇：CO₂ 在 `co2_min`–`co2_max` 间线性调速；温度在 `env_temp_min`–`env_temp_max` 间线性调速；取两者较大值。
- 浇水：`soil <= soil_humidity_min` 启动，`soil >= soil_humidity_max` 停止，保留滞回；启动前检查 `pump_cooldown_seconds`；运行中超过 `pump_max_run_seconds` 强制停止。
- JW01 预热/离线时不产生 CO₂ 相关判断，风扇只按温度调速。

### 8.4 保留的本地功能

语音指令、串口命令行、呼吸灯/闪烁、事件打印全部保留。

串口 `SET DARK/BRIGHT/CO2LOW/CO2HIGH/TEMPLOW/TEMPHIGH/DRY/WET` 改为接受百分比（0–100），`HELP` 与 `STATUS` 文案同步改为百分比；这些临时修改会在下一次上传后被后端阈值覆盖。

## 9. 后端改造

### 9.1 上传接口

`upload.py`：

- 校验新增百分比字段范围（0–100）。
- 校验 `co2_ppm`（若提供）为 0–10000 的整数。
- 校验执行器模式枚举与转速范围；`led_mode` 接受 `auto` / `manual` / `off` / `breathe` / `blink`。
- 写入 `sensor_data.co2_ppm`。
- 更新 `devices` 上三执行器状态与 `actuator_updated_at`。
- 告警计算接受 `co2_ppm` 为 `NULL`。

### 9.2 告警

`alerts.py`：

- 新增 `co2_ppm` 告警：仅高于 `co2_max` 时告警（CO₂ 偏低不是问题）。
- `co2_ppm` 为 `NULL` 时跳过。
- 其余四项逻辑不变。

### 9.3 序列化与查询

- `serialize_threshold` 增加第 5 节新字段。
- `serialize_sensor_row` 增加 `co2_ppm`（可为 `null`）。
- `serialize_device` 增加三执行器状态字段与 `actuator_updated_at`。
- `data/history` 的 `series` 增加 `co2_ppm`。
- `data/summary` 与 `reports.py` 增加 CO₂ 均值/最小/最大；summary 同时输出 CO₂ 的 `latest` 与 `trend`。
- 聚合时忽略 `NULL`；`latest` 取最近一条非空 CO₂；整段无有效 CO₂ 时该指标为 `null`、trend 省略，前端显示 `--`，不得因 `NULL` 抛错。
- `/api/device/status` 通过 `serialize_device` 自动带出新状态。

### 9.4 阈值接口

`threshold.py`：

- `/threshold/update` 接收并校验新字段；CO₂ 最小/最大、光照亮/暗、安全参数的范围与大小关系。
- `/threshold/get`、`/threshold/history`、上传响应的 `current_threshold` 都输出新字段。
- 追加式语义不变。

## 10. 前端改造

- METRICS 增加 CO₂（单位 ppm、整数、独立第三 Y 轴，表盘上限建议 3000）。指标卡、趋势图、告警面板、报表随之支持。
- 实时执行器面板：补光、风扇、水泵各一行，显示当前模式与转速，提供「自动 / 手动 / 关闭」与 0–100% 滑块，手动时提交转速。设备离线时全部禁用。
- 补光处于 `breathe` / `blink` 时，面板只读显示对应模式，不提供这两个选项。
- 旧设备兼容：设备记录里没有执行器新字段时，回退到现有补光灯开关与模式按钮。
- 阈值表单增加 CO₂ 上下限、光照上限、单次最长运行、冷却间隔字段；阈值历史同步展示。
- 报表表格与 CSV 增加 CO₂ 列；CSV 继续由前端生成（UTF-8 BOM）。
- 设备「在线」判定沿用 `last_heard_at` ≤ 20 秒，不做改动。

## 11. 验证方式

无测试套件，手动验证：

1. 执行迁移，启动后端；烧录新固件。
2. 确认设备每 5 秒出现新数据，CO₂ 入库；JW01 预热期间 CO₂ 为空且无告警。
3. 网页实时卡片、趋势图、报表出现 CO₂，数值与串口输出一致。
4. 在网页改阈值，5 秒内设备应用；串口 `STATUS` 显示新值。
5. 网页分别手控补光、风扇、水泵的模式与转速，设备串口与网页状态一致，指令回执为 `executed`。
6. 拔掉 WiFi：设备仍在本地自动运行，网页显示离线且写操作被拒；恢复后自动重连。
7. 水泵安全：手动启动后超过最长运行时间自动停；自动模式受冷却间隔约束。
8. 旧设备数据仍可在设备列表中查看，旧固件协议不报错（可选回归）。

## 12. 风险与注意

- 阈值表是全局的，不按设备区分；旧设备数据仍存在，但只按新设备语义解释。
- 板子上的网络请求是阻塞式，需把单次超时压到 2 秒内，并保证水泵安全超时不依赖网络返回。
- 土壤/光照从原始值改为百分比判断后，新设备的默认阈值需按新语义设置（建议光照暗 15、亮 80，土壤 30–70）。
- 新增字段较多，旧库必须执行迁移脚本，否则上传会因缺列失败。
- DHT11 故障期间数据缺口是预期行为；设备在线状态由指令轮询维持。

## 13. 留给实现者的决定

- ArduinoJson 使用 v6 还是 v7（建议与旧固件一致的 v6 静态文档，缓冲区按需调大）。
- 网络失败时的日志格式与重连退避节奏。
- 前端执行器面板的具体布局与控件样式。
- 阈值迁移后是否顺手插入一条新设备推荐值，还是让用户在网页上手动设置。
- CO₂ 表盘上限、趋势图配色与轴位置的具体取值。
