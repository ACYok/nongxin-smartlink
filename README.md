# 农芯智联 · 农业物联网监测系统

一套面向农业温室/大棚场景的端到端物联网监测系统，由 **ESP32 硬件终端**、**Flask 后端服务** 与 **Web 可视化控制台** 三部分组成，实现环境数据的采集、上报、存储、告警与可视化分析。

> 项目名「农芯智联」（Nongxin SmartLink）—— 以「芯片 + 互联」为核心，连接田间传感器与云端数据看板。

---

## 一、项目简介

系统以 ESP32 作为数据采集终端，实时采集 **土壤湿度、环境温度、环境湿度、光照强度、CO₂ 浓度** 五项指标，通过 WiFi 定时上报到 Flask 后端；后端将数据持久化到 MySQL，并依据阈值配置自动生成/解除告警事件；前端控制台以图表形式展示实时数据、历史趋势、统计汇总与告警记录，并支持阈值配置、设备档案管理，以及补光 / 风扇 / 水泵三路执行器的远程控制。

目前接入两代设备：旧设备 `Agri_IoT_001`（固件 `hardware/nzxl`，仅补光灯）与新设备 `Agri_IoT_002`（固件 `hardware/bangbangargo`，补光 + 风扇 + 水泵 + CO₂）。两套设备共用同一套后端与前端，数据按 `device_id` 区分。

控制台包含独立的「种植箱区域」三维视图，展示敞口种植箱与小型植株，支持点击场景内的补光灯 / 风扇 / 水泵进行远程控制；园区立体沙盘保留为后续规划内容。

| 指标 | 采集来源 | 单位 | 说明 |
| --- | --- | --- | --- |
| 土壤湿度 | 土壤湿度传感器（ADC） | % | 数值越大越湿润 |
| 环境温度 | DHT11 | ℃ | 温湿度一体传感器 |
| 环境湿度 | DHT11 | % | — |
| 光照强度 | 光敏传感器（ADC） | % | 数值越大越亮，用于补光判断 |
| CO₂ 浓度 | JW01（UART） | ppm | 仅新设备上报；预热或离线时为 `null` |

---

## 二、系统架构（暂时）

```
┌──────────────────────────────┐      HTTP（每 5 秒）      ┌────────────────────────────┐
│ ESP32 终端                    │ ───────────────────────▶ │ Flask 后端服务              │
│  Agri_IoT_001（旧，nzxl）     │   POST /api/esp32/upload │  校验 / 入库 / 阈值判断      │
│  Agri_IoT_002（新，bangbangargo）│ ◀─────────────────────── │  告警事件 / 指令队列         │
│  本地自动控制兜底              │  GET /api/esp32/commands │  统计与报表                  │
└──────────────────────────────┘      HTTP（每 5 秒）      └──────────────┬─────────────┘
                                                                         │ SQLAlchemy
                                                                         ▼
                                                           ┌────────────────────────────┐
                                                           │   MySQL (agri_iot)          │
                                                           │   sensor_data / thresholds  │
                                                           │   devices / device_commands │
                                                           └──────────────┬─────────────┘
                                                                          │ REST API
                                                                          ▼
                                                           ┌────────────────────────────┐
                                                           │  Web 可视化控制台            │
                                                           │  (HTML + ECharts)           │
                                                           └────────────────────────────┘
```

数据上行与指令下行都复用 5 秒周期：设备上传时顺带回传执行器状态与指令回执，并从上传响应的 `current_threshold` 同步最新阈值；指令通过独立的 `GET /api/esp32/commands` 拉取。设备离线时仍可依靠板载自动控制运行，恢复后自动重连。

---

## 三、目录结构（暂时）

```
nongxin-smartlink/
├── backend/                  # 后端服务（Flask 应用工厂 + 蓝图分层）
│   ├── app.py                #   应用入口（create_app 工厂 + 启动）
│   ├── config.py             #   配置类（读取 .env）
│   ├── models/               #   数据模型：sensor_data / threshold / device / alert_event / user / device_command
│   ├── blueprints/           #   蓝图：upload / threshold / device / alert / data / auth / control / esp32 / report
│   ├── utils/                #   工具：alerts / queries / serializers / validators / commands / reports / time_utils
│   └── .env.example          #   环境变量示例
├── frontend/                 # 前端（无构建系统，原生 ES Module）
│   ├── index.html            #   跳转到控制台入口页
│   ├── pages/                #   login.html 登录注册；main / box / park / trend / report / alert / config 页（仅内容区）
│   ├── css/                  #   style.css / auth.css
│   └── js/                   #   app.js 入口 / shell.js 公共外壳 / config.js 配置 / dashboard.js / box.js / three-loader.js / trend.js / alerts.js / report.js / config-page.js / auth.js / state.js / ui.js / api.js
├── hardware/
│   ├── nzxl/nzxl.ino         #   旧设备固件（Arduino IDE 工程，保留兼容）
│   └── bangbangargo/         #   新设备固件（PlatformIO 工程）
├── database/
│   └── agri_iot.sql          #   建表语句 + 示例数据快照
└── docs/                     # 需求、设计与实施文档
```

---

## 四、快速开始

### 1. 准备数据库

```bash
# 创建数据库
mysql -u root -p -e "CREATE DATABASE agri_iot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"

# 导入表结构与示例数据
mysql -u root -p agri_iot < database/agri_iot.sql

# 升级已有数据库（新增设备归属与按设备阈值字段）
mysql -u root -p agri_iot < database/migrations/v1.0.3.sql
```

### 2. 启动后端

```bash
cd backend
pip install -r requirements.txt

# 复制并修改环境变量
cp .env.example .env   # 填入 MySQL 用户名 / 密码 / 主机 / 端口

python app.py
```

后端默认监听 `0.0.0.0:5000`，首次启动会自动通过 `db.create_all()` 补齐缺失的表（含 `users`）。

### 3. 打开前端

通过任意静态服务器托管 `frontend` 目录：

```bash
cd frontend
python -m http.server 8000   # 访问 http://127.0.0.1:8000
```

浏览器打开 `http://127.0.0.1:8000` 会进入登录页，首次使用请先点「注 册」创建账号，注册成功后自动进入控制台。

> 前端默认请求 `http://127.0.0.1:5000/api`，如后端部署在其他地址，请修改 `frontend/js/config.js` 中的 `API_BASE`（或在页面加载模块前设置 `window.AGRI_API_BASE` 覆盖）。

### 4. 烧录硬件固件

#### 新设备 `Agri_IoT_002`（推荐，PlatformIO）

```bash
# 编译
pio run -d hardware/bangbangargo
# 烧录（按实际串口调整）
pio run -d hardware/bangbangargo -t upload
```

依赖由 `hardware/bangbangargo/platformio.ini` 自动安装：`DHT sensor library`、`Adafruit Unified Sensor`、`ArduinoJson@^6.21.5`。烧录前需修改 `hardware/bangbangargo/src/main.cpp` 顶部：

| 配置项 | 说明 |
| --- | --- |
| `WIFI_SSID` / `WIFI_PASSWORD` | 目标 WiFi 名称与密码 |
| `BACKEND_HOST` / `BACKEND_PORT` | 后端服务所在电脑的局域网 IP 与端口 |
| `DEVICE_ID` | 设备唯一 ID，默认 `Agri_IoT_002` |
| `DEVICE_KEY` | 可选，与后端 `.env` 的 `DEVICE_API_KEY` 一致；后端未配置时留空即可 |

#### 旧设备 `Agri_IoT_001`（Arduino IDE，保留兼容）

用 Arduino IDE 打开 `hardware/nzxl/nzxl.ino`，安装所需库后编译烧录：

- `DHT sensor library`（DHT11）
- `Adafruit GFX Library` / `Adafruit SSD1306`（OLED）
- `ArduinoJson`

烧录前修改顶部 WiFi `ssid` / `password`、`BACKEND_IP` / `BACKEND_PORT`、`deviceId`（默认 `Agri_IoT_001`）与可选的 `DEVICE_KEY`（与后端 `DEVICE_API_KEY` 一致）。

---

## 五、硬件接线与工作逻辑

### 新设备 `Agri_IoT_002`（bangbangargo）

| 模块 | 引脚 | 说明 |
| --- | --- | --- |
| LED 补光灯 | GPIO `5`（PWM） | 补光执行器 |
| 光敏传感器 AO | GPIO `34`（ADC） | 光照百分比，用于自动补光 |
| 风扇 | GPIO `21`（PWM） | 反相驱动，PWM 越大转速越高 |
| DHT11 温湿度 | GPIO `19` | 温湿度采集 |
| JW01 CO₂ | UART2：RX `16` / TX `17` | CO₂ 浓度（ppm），约 2 分钟预热 |
| 水泵（L9110S） | INA `25`（PWM）/ INB `26` | INB 固定低电平表示正转 |
| 土壤湿度 AO | GPIO `33`（ADC） | 土壤百分比，越大越湿 |
| 语音模块 YB-MAB01 | UART1：RX `13` / TX `14` | 本地语音指令 |

工作逻辑：

- 每 **5 秒**上传一次数据（`POST /api/esp32/upload`），同时上报三路执行器状态与指令回执；
- 每次上传成功后，用响应中的 `current_threshold` 覆盖本地阈值；
- 每 **5 秒**轮询一次指令（`GET /api/esp32/commands`），执行后在下一次上传回执；
- 板载自动控制继续兜底：光照越暗补光越强、CO₂/温度越高风扇越快、土壤越干越可能启动水泵；
- 水泵安全：无论自动、网页手动、语音还是串口启动，单次运行超过 `pump_max_run_seconds` 都会强制停止，并进入 `pump_cooldown_seconds` 冷却；
- 网络请求超时 2 秒，安全判断（水泵超时/冷却）在发请求之前执行；断网时继续本地控制并每 10 秒重连；
- DHT11 读数无效时跳过本次上传，但仍轮询指令，因此设备不会被判离线。

### 旧设备 `Agri_IoT_001`（nzxl，保留兼容）

| 模块 | 引脚 | 说明 |
| --- | --- | --- |
| OLED SSD1306（128×64） | I2C（地址 `0x3C`） | 本地数据展示 |
| DHT11 温湿度 | GPIO `D4` | 温湿度采集 |
| 土壤湿度传感器 AO | ADC `GPIO34` | 土壤湿度模拟量 |
| 光照传感器 AO | ADC `GPIO35` | 光敏值模拟量 |
| LED 补光灯 | GPIO `D5` | 补光执行器 |
| 有源蜂鸣器 | GPIO `D18` | 报警执行器 |

旧固件每 2 秒采样、每 5 秒上传，仅支持补光灯远程控制（`set_light` / `set_mode`），不上报 CO₂ 与三路执行器状态。前端会根据设备记录自动切换到旧版控制面板。

---

## 六、数据库设计

| 表名 | 说明 | 关键字段 |
| --- | --- | --- |
| `sensor_data` | 传感器历史数据 | `device_id`、`soil_humidity`、`env_temperature`、`env_humidity`、`brightness`、`co2_ppm`（可空）、`timestamp`、`server_time` |
| `thresholds` | 阈值配置（追加式、按设备独立，历史可追溯） | `device_id`（为空表示遗留全局默认）、土壤/温度/湿度上下限、`brightness_min`、`brightness_max`、`co2_min`、`co2_max`、`pump_max_run_seconds`、`pump_cooldown_seconds`、`updated_time` |
| `devices` | 设备档案与最新状态 | `device_id`、`owner_id`（所属账号，空为未绑定）、档案字段、`light_state`/`control_mode`（旧设备）、`led_mode`/`led_brightness`/`fan_mode`/`fan_speed`/`pump_mode`/`pump_speed`/`actuator_updated_at`、`last_heard_at` |
| `device_commands` | 下行指令队列 | `device_id`、`command`、`params`、`status`、`created_at`/`delivered_at`/`executed_at`、`expires_at`、`result` |
| `alert_events` | 告警事件 | `metric`、`direction`、`message`、`current_value`、`threshold_value`、`status`、`started_at`/`resolved_at` |
| `users` | 登录账号 | `username`（唯一）、`password_hash`、`created_at`、`last_login_at` |

告警判定规则（后端 `build_alerts`）：

- 土壤湿度低于下限 / 高于上限；
- 环境温度低于下限 / 高于上限；
- 环境湿度低于下限 / 高于上限；
- 光照强度 ≤ `brightness_min`（补光下限）；
- CO₂ 浓度 > `co2_max`（仅上限告警；`co2_ppm` 为 `null` 时跳过，并解除已有 CO₂ 告警）。

阈值每次更新都新增一条记录（而非覆盖），并按设备区分：优先取该设备最新的专属阈值，没有则回退到遗留全局阈值（`device_id` 为空的最新一条）；因此每台设备可单独设置阈值并保留各自的变更历史。序列化层对新增列 `null` 值兜底。

### 下行指令

| 指令 | 参数 | 适用设备 |
| --- | --- | --- |
| `set_led` | `mode`: `auto`/`manual`/`off`；`manual` 时必填 `brightness`（0–100） | 新设备 |
| `set_fan` | `mode`: `auto`/`manual`/`off`；`manual` 时必填 `speed`（0–100） | 新设备 |
| `set_pump` | `mode`: `auto`/`manual`/`off`；`manual` 时必填 `speed`（0–100） | 新设备 |
| `set_light` | `state`: `on`/`off` | 旧设备 |
| `set_mode` | `mode`: `auto`/`manual` | 旧设备 |

指令下发前会校验设备在线（`last_heard_at` ≤ 20 秒），离线返回 409；设备执行后通过上传中的 `command_acks` 回执 `executed` / `failed`。新设备上传的 `led_mode` 还允许本地串口触发的 `breathe` / `blink`，前端只读展示。

---

## 七、登录与注册

前端入口为 `frontend/login.html`，采用左右分屏布局：左侧为品牌与系统介绍，右侧卡片内通过「登 录 / 注 册」两个按钮切换表单内容。未登录访问 `index.html` 会被自动重定向回登录页。

账号数据存储于 MySQL `users` 表，密码使用 Werkzeug `generate_password_hash` 哈希后保存，登录成功后由后端签发有效期 7 天的签名 token。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/auth/register` | POST | 注册，body `{username, password}`，用户名 3~20 位字母/数字/下划线，密码 ≥ 6 位；`users` 非空时禁止注册 `ADMIN_USERNAMES` 中的保留用户名 |
| `/api/auth/login` | POST | 登录，body `{username, password}` |
| `/api/auth/me` | GET | 校验 token，需请求头 `X-Auth-Token`；返回含 `is_admin` |

### 鉴权规则

- 除 `/api/auth/login`、`/api/auth/register` 与设备接口（`/api/esp32/*`、`/api/threshold/get`）外，所有 `/api/*` 接口都需要请求头 `X-Auth-Token`；缺失、过期或无效返回 401。
- 设备相关写操作（阈值更新、设备控制、设备档案更新、解绑）需要设备所属账号或管理员身份；管理员身份由登录用户名在 `ADMIN_USERNAMES` 中，或请求头 `X-Admin-Token` 与 `ADMIN_TOKEN` 一致判定。普通用户此前不能调用写接口，现在仅按设备归属放行。
- 前端启动时会调用 `/api/auth/me` 校验 token；任意接口返回 401 会自动清理本地会话并跳回登录页。`X-Admin-Token` 只在写请求中发送。
- 配置 `DEVICE_API_KEY` 后，ESP32 上传 / 取指令 / 读取阈值必须携带 `X-Device-Key`；未配置时保持兼容（两套固件需设置相同的 `DEVICE_KEY` 并重新烧录）。
- `CORS_ORIGINS` 控制允许访问后端的前端来源，默认仅 `http://127.0.0.1:8000,http://localhost:8000`；通过局域网 IP 或其他端口访问前端时需在 `backend/.env` 中追加来源（或设为 `*`）。

### 设备绑定与数据隔离

- 一个账号可绑定多台设备，一台设备只能绑定一个账号；绑定后首页、趋势、报表、告警、控制、阈值只针对自己名下的设备。
- 普通用户在控制台输入设备 ID 绑定（设备需已通电并至少上报过一次）；解绑后设备回到未绑定状态，历史数据仍按设备保留。
- 管理员（`ADMIN_USERNAMES` 或有效 `X-Admin-Token` 的已登录请求）可查看全部设备（含未绑定），并可控制、修改档案/阈值、解绑任意设备。
- 仅靠 `X-Admin-Token` 且没有登录会话的请求仍返回 401；`X-Admin-Token` 只对已登录用户提升权限。
- 列表类接口未传 `device_id` 时，普通用户只查询自己名下的设备；管理员查询全部。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/devices/bind` | POST | 绑定设备，body `{device_id}`；设备不存在 404，已绑定当前账号/其他账号 409 |
| `/api/devices/<device_id>/unbind` | POST | 解绑设备，需设备所属账号或管理员；未绑定设备 409 |
| `/api/threshold/get`、`/api/threshold/history` | GET | 可选 `?device_id=`，按设备读取有效阈值与阈值历史；不传时返回遗留全局阈值 |
| `/api/threshold/update` | POST | 阈值更新需带 `device_id`，设备所属账号或管理员可操作 |

注册/登录取值成功的返回结构：

```json
{
  "status": "success",
  "msg": "登录成功",
  "data": { "username": "farmer01", "token": "xxxxx.yyyyy.zzzzz" }
}
```

前端将 `data.token` 存入 `localStorage` 的 `agri_iot_auth_token`，用户名存入 `agri_iot_session`；点击顶栏退出按钮会同时清除两者并返回登录页。

> `SECRET_KEY` 用于 token 签名，可在 `backend/.env` 中配置；留空时使用内置开发密钥，正式部署建议改为随机长字符串。
>
> 新增配置项：`ADMIN_USERNAMES`（管理员用户名，逗号分隔）、`ADMIN_TOKEN`（兼容的管理员令牌，可选）、`DEVICE_API_KEY`（ESP32 设备密钥，留空不校验）、`CORS_ORIGINS`（允许的前端来源）。

---

## 八、技术栈（暂时）

| 层 | 技术 |
| --- | --- |
| 硬件 | ESP32（Arduino core 3.x / PlatformIO）、DHT11、JW01 CO₂、光敏/土壤 ADC、L298N/L9110S 水泵驱动 |
| 后端 | Python、Flask、Flask-SQLAlchemy、PyMySQL、Flask-CORS、Werkzeug（密码哈希）、itsdangerous（登录 token） |
| 数据库 | MySQL 8.x |
| 前端 | HTML5、CSS3、原生 JavaScript、Apache ECharts 5 |

---

## 九、Git 提交规范

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 约定：

```text
<type>: <简述>

[可选正文：为什么做、怎么做，而非复述做了什么]

[可选脚注：如 `BREAKING CHANGE: <说明>` 或 `Fixes #<issue>`]
```

- 首行 = `type` + 英文冒号 + 一个空格 + 中文简述，动词开头、不加句号、不超过 72 字符。
- 一次提交只做一件事，不混入无关改动。

| type | 用途 |
| --- | --- |
| `feat` | 新增功能 |
| `fix` | 修复缺陷（bug） |
| `refactor` | 重构（不改行为、不修 bug） |
| `perf` | 性能优化 |
| `style` | 纯样式/格式（不影响逻辑） |
| `docs` | 仅文档改动 |
| `test` | 新增或修改测试 |
| `build` | 构建/依赖/工具链 |
| `chore` | 杂项（目录整理、配置、示例数据） |
| `revert` | 回滚某次提交 |

示例：

```text
feat: 新增阈值变更历史接口
fix: 修复设备状态 20 秒超时误判离线
refactor: 后端重构为应用工厂 + 蓝图分层
docs: 补充 Git 提交规范
```

仓库根目录提供 `.gitmessage` 模板，执行 `git config commit.template .gitmessage` 后 `git commit` 会自动载入；完整约定见 [AGENTS.md](AGENTS.md)。
