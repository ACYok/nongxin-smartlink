# AGENTS.md

This file provides guidance to all AI assistants when working with code in this repository.

## 项目概览

「农芯智联」（Nongxin SmartLink）是一套农业物联网监测系统，端到端由三部分组成：

- **硬件** `hardware/bangbangargo/`（当前设备 `Agri_IoT_002`，PlatformIO 工程：补光 / 风扇 / 水泵 + CO₂）与 `hardware/nzxl/nzxl.ino`（旧设备 `Agri_IoT_001`，Arduino IDE 工程，仅补光灯，保留兼容） — ESP32（Arduino）终端，采集土壤湿度/温湿度/光照/CO₂，WiFi 上报并轮询指令
- **后端** `backend/` — Flask 应用（应用工厂 + 蓝图分层），持久化到 MySQL 并生成告警
- **前端** `frontend/` — 纯 HTML/CSS/原生 JS + ECharts 5 的控制台（无构建系统）

数据链路：ESP32 `POST /api/esp32/upload` → Flask 校验并入库 `sensor_data` → 依据 `thresholds` 生成/解除 `alert_events` → 前端通过 REST API 拉取并渲染。

## 常用命令

```bash
# 数据库（MySQL）
mysql -u root -p -e "CREATE DATABASE agri_iot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
mysql -u root -p agri_iot < database/agri_iot.sql

# 后端
cd backend
pip install -r requirements.txt
cp .env.example .env    # 填写 MYSQL_USER / MYSQL_PASSWORD / MYSQL_HOST / MYSQL_PORT
python app.py           # 监听 0.0.0.0:5000，首次启动自动 db.create_all() 补齐缺失表

# 前端（静态服务器托管 frontend 目录）
cd frontend
python -m http.server 8000   # 访问 http://127.0.0.1:8000
```

硬件固件分两套：新设备 `hardware/bangbangargo/` 是 PlatformIO 工程，用 `pio run -d hardware/bangbangargo` 编译、`pio run -d hardware/bangbangargo -t upload` 烧录，依赖已写在 `platformio.ini`；烧录前在 `src/main.cpp` 顶部修改 `WIFI_SSID`/`WIFI_PASSWORD`、`BACKEND_HOST`/`BACKEND_PORT`、`DEVICE_ID`。旧设备用 Arduino IDE 打开 `hardware/nzxl/nzxl.ino` 编译烧录（依赖 DHT sensor library、Adafruit GFX/SSD1306、ArduinoJson），修改顶部的 WiFi 配置与 `deviceId`。

**没有测试套件、linter 或 CI 配置**（无 package.json / pyproject.toml / pytest）。改动后靠手动启动后端 + 打开前端验证。

## Git 提交规范

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 约定，与仓库既有历史（`feat:` / `refactor:`）保持一致。格式：

```text
<type>: <简述>

[可选正文：为什么做、怎么做，而非复述做了什么]

[可选脚注：如 `BREAKING CHANGE: <说明>` 或 `Fixes #<issue>`]
```

- **首行** = `type` + 英文冒号 + 一个空格 + 中文简述；动词开头、不加句号、不超过 72 字符。
- **正文/脚注** 可省略；写正文时与首行空一行，讲「为什么/如何」，而非罗列 diff。
- **一次提交只做一件事**，不混入无关改动。

### type 取值

| type | 用途 |
| --- | --- |
| `feat` | 新增功能 |
| `fix` | 修复缺陷（bug） |
| `refactor` | 重构：既不改行为也不修 bug |
| `perf` | 性能优化 |
| `style` | 纯样式/格式（不影响逻辑） |
| `docs` | 仅文档改动 |
| `test` | 新增或修改测试 |
| `build` | 构建/依赖/工具链（如 requirements.txt、固件库依赖） |
| `chore` | 其他杂项（目录整理、配置、示例数据） |
| `revert` | 回滚某次提交，首行写 `revert: <被回滚提交的首行>` |

### 示例

```text
feat: 新增阈值变更历史接口
fix: 修复设备状态 20 秒超时误判离线
refactor: 后端重构为应用工厂 + 蓝图分层
docs: 补充 Git 提交规范
```

破坏性变更在简述后加 `!`（如 `feat!: ...`），或在正文脚注写 `BREAKING CHANGE:`。

### 提交模板

仓库根目录提供 [.gitmessage](.gitmessage) 模板，执行 `git config commit.template .gitmessage` 后 `git commit` 会自动载入。

## 后端架构

采用 Flask **应用工厂**模式，入口 [backend/app.py](backend/app.py) 的 `create_app()` 完成：加载配置 → `CORS` → `db.init_app` → `register_blueprints` → `db.create_all()`。注意 `app.py` 在模块级就执行了 `app = create_app()`，并在 `create_app` 内 `db.create_all()`，因此**导入 `app` 模块即会建表**；模型需在 `models/__init__.py` 中导出（`app.py` 顶部 `# noqa: F401` 导入即为此）。

分层结构：

- **`config.py`** — 用 `python-dotenv` 读取 `.env`，拼出 `SQLALCHEMY_DATABASE_URI`（mysql+pymysql）。同时暴露 `ADMIN_TOKEN`、`ADMIN_USERNAMES`、`DEVICE_API_KEY`、`CORS_ORIGINS`、`SECRET_KEY`、`FLASK_PORT`、`DEBUG`。
- **`extensions.py`** — 唯一的 `db = SQLAlchemy()` 实例，避免循环导入。
- **`models/`** — 6 张表：`SensorData`、`Threshold`、`Device`、`AlertEvent`、`User`、`DeviceCommand`。均在 `__init__.py` 导出；`Device.owner_id` 表示设备归属账号（空为未绑定），`Threshold.device_id` 表示设备专属阈值（空为遗留全局默认）。
- **`blueprints/`** — 每个资源一个蓝图，`url_prefix="/api"`，在 `blueprints/__init__.py` 的 `register_blueprints` 中统一注册：`upload` / `threshold` / `device` / `alert` / `data` / `auth` / `control` / `esp32` / `report`。
- **`utils/`** — 纯函数层：`alerts`（阈值判定 + 告警同步）、`queries`（查询构造与聚合）、`serializers`（模型→dict，统一做百分数 clamp 与 `format_dt`）、`validators`（数值校验与 clamp）、`security`（登录 token、管理员与设备密钥鉴权）、`time_utils`（`format_dt`/`parse_dt`）、`commands`（指令入队/领取/回执/惰性过期）、`reports`（日/月分桶聚合）。

蓝图只做路由编排（取参 → 调 utils → 序列化返回），业务逻辑都下沉到 `utils/`。所有接口统一返回 `{"status": "success"|"error", "msg"|"data": ...}` 结构。

`sensor_data.co2_ppm` 允许为 `NULL`（JW01 预热或离线时无有效读数），聚合、告警与序列化都必须容忍空值。`thresholds` 在原有五项之外新增 `co2_min` / `co2_max` / `brightness_max` / `pump_max_run_seconds` / `pump_cooldown_seconds`。

## 关键机制（跨文件才能看全）

### 阈值是「追加式」且按设备独立

`POST /api/threshold/update` 每次**新增**一条 `Threshold` 记录（不更新旧行），并按 `device_id` 区分设备；`utils/queries.py` 的 `get_latest_threshold(device_id)` 按「设备专属最新 → 遗留全局最新（`device_id IS NULL`）→ 无」解析当前生效阈值。前端「阈值变更历史」面板读 `/api/threshold/history?device_id=`；写阈值要求 `min < max` 且百分数字段在 0–100 内，并要求请求体带 `device_id` 且当前用户是设备所属账号或管理员。

### 设备归属与数据隔离

- `devices.owner_id` 为唯一归属；普通用户只能看到/操作 `owner_id == 当前用户` 的设备，管理员（`ADMIN_USERNAMES` 或有效 `X-Admin-Token` 的已登录请求）可见全部设备（含未绑定）。`utils/security.py` 的 `can_access_device` / `require_device_access` / `accessible_device_ids` 是统一判定入口。
- 绑定走 `POST /api/devices/bind {device_id}`（设备必须已存在且未绑定，否则 404/409）；解绑走 `POST /api/devices/<device_id>/unbind`（所属账号或管理员，未绑定 409），只清空 `owner_id`，历史数据保留。普通用户写操作（控制/档案/阈值）按归属放行，不再要求管理员。
- 列表类接口（data/alert/report/status 等）未传 `device_id` 时用 `accessible_device_ids()` 限定范围；设备列表只来自 `devices` 表，不拼接仅在 `sensor_data` 中出现的孤儿 `device_id`。
- `database/migrations/v1.0.3.sql` 增加 `devices.owner_id` 与 `thresholds.device_id` 及索引；旧固件 `nzxl.ino` 的启动阈值 URL 已带 `?device_id=`。

### 告警的生成与「解除」都在上传路径内完成

`utils/alerts.py` 的两个函数配合：

- `build_alerts(sensor_row, threshold)` — 纯计算，返回当前采样点违反阈值的告警字典列表（土壤湿度/温度/湿度的上下限，光敏值 `<= brightness_min`）。
- `sync_alert_events(device_id, active_alerts, observed_at)` — 与 `alert_events` 表中该设备所有 `status="active"` 的记录按 `metric` 对账：仍在告警则更新 `current_value`/`last_seen_at`；新告警则插入 active 记录；已消失的告警置为 `resolved` 并写 `resolved_at`。

告警持久化只发生在 ESP32 上报时（`upload.py` 内 `db.session.commit()` 之前）；`/api/data/realtime`、`/api/device/status` 等只读接口里的 `build_alerts` 是即时计算、**不落库**。

### 两套 token 与全局鉴权

| 用途 | 存储 key（localStorage） | 请求头 | 来源 | 保护范围 |
| --- | --- | --- | --- | --- |
| 登录鉴权 | `agri_iot_auth_token`（`auth.js` 的 `AUTH_TOKEN_KEY`） | `X-Auth-Token` | `POST /api/auth/login|register` 返回 | 除 `/api/auth/login`、`/api/auth/register` 与设备接口外的全部 `/api/*` |
| 设备写操作与管理员 | `agri_iot_admin_token`（`frontend/js/config.js` 的 `TOKEN_STORAGE_KEY`） | `X-Admin-Token` | 后端 `.env` 的 `ADMIN_TOKEN` 或 `ADMIN_USERNAMES` 中的用户名 | 普通用户按设备归属可改自己的设备；管理员（用户名或令牌）可操作全部设备的控制、设备档案、阈值、解绑 |

登录 token 用 `itsdangerous.URLSafeTimedSerializer`（`SECRET_KEY` 签名、7 天有效期、salt `"agri-iot-auth"`）签发，校验逻辑集中在 `utils/security.py`。`app.py` 的 `before_request`（`enforce_api_auth`）对 `/api/*` 统一校验：`OPTIONS` 预检直接放行；`/api/esp32/upload`、`/api/esp32/commands`、`/api/threshold/get` 走设备密钥（配置 `DEVICE_API_KEY` 后要求 `X-Device-Key`，未配置则不强制；`threshold/get` 同时接受登录 token）。其余接口缺少/过期/无效 token 均返回 401。设备写接口（阈值更新、设备控制、设备档案更新、解绑）调用 `require_device_access()`：登录用户名在 `ADMIN_USERNAMES` 中、或 `X-Admin-Token` 与 `ADMIN_TOKEN` 常量时间匹配的管理员可操作全部设备，普通用户仅能操作自己 `owner_id` 对应的设备；越权 403，设备不存在 404。`ADMIN_USERNAMES` 中的用户名在 `users` 非空时禁止公开注册。

前端 `frontend/js/api.js` 对所有请求附带 `X-Auth-Token`，只有 `apiSend` 附带 `X-Admin-Token`；收到 401 时清理本地会话并跳转 `login.html`（5xx/网络错误不清理）。`shell.js` 的 `verifySession()` 在控制台启动时调用 `/api/auth/me` 校验会话。CORS 仅放行 `CORS_ORIGINS` 中的来源（默认 `http://127.0.0.1:8000,http://localhost:8000`）。

### 远程控制、设备心跳与报表

- 下行指令走独立轮询 `GET /api/esp32/commands`，指令存 `device_commands`，60 秒未领取/未回执由读接口惰性置为 `expired`。
- 执行器状态（`light_state` / `control_mode`）只存 `devices` 最新值，由上传带回；`/api/device/status` 的 `online` 用 `devices.last_heard_at`（上传或指令轮询任一）≤ 20 秒判定。
- 新设备 `Agri_IoT_002` 使用 `set_led` / `set_fan` / `set_pump`（`auto` / `manual` / `off`，手动时带 0–100 的 `brightness` / `speed`）；三路执行器最新状态存 `devices` 的 `led_mode` / `led_brightness` / `fan_mode` / `fan_speed` / `pump_mode` / `pump_speed` / `actuator_updated_at`，只做实时展示、不入历史。
- `POST /api/device/control` 是设备所属账号或管理员写操作；`set_light` 的手动模式前置校验只对没有 `led_mode` 的旧设备保留；离线时返回 409。
- 报表走 `GET /api/report/summary`，按服务器本地自然日/自然月分桶；CSV 由前端生成（UTF-8 BOM）。
- 页内告警提醒纯前端：10 秒轮询 `/api/alerts?status=active`，已读 id 存 `localStorage` 的 `agri_iot_seen_alert_ids`。

## 前端要点

- 纯静态，无构建/打包，脚本全部为原生 ES Module（需通过 HTTP 静态服务器访问，不能 `file://` 直接打开）。登录页 `frontend/pages/login.html`（`js/auth.js`）；控制台页面 `frontend/pages/{main,box,park,trend,report,alert,config}.html` 只保留 `<head>` 与各自的 `.view-section`。公共外壳（背景/顶栏/侧栏/横幅/设置弹窗/toast）由 `js/shell.js` 的 `renderShell()` 在模块加载时注入；点击侧栏做局部切换（抓取目标页 `.view-section` 替换，顶栏与侧栏不重载）。
- `js/app.js` 是控制台入口（注入外壳、绑定事件、局部导航 `navigateTo`、启动与 `visibilitychange` 处理）；`js/config.js` 集中 `API_BASE`、localStorage key、轮询常量与指标元数据；`js/state.js` 为共享状态（含 `state.page`）；`js/api.js` 请求层；`js/ui.js` 通用工具；页面逻辑按职责拆为 `dashboard.js`（主区域/控制/阈值与设备档案/自动刷新）、`trend.js`（ECharts 趋势图与范围/精度控件）、`alerts.js`、`report.js`、`config-page.js`、`box.js`（种植箱三维场景、HUD 与指标卡、点击执行器控制面板）；`js/three-loader.js` 负责 Three.js 0.137 / OrbitControls 的 CDN 懒加载，供园区页与种植箱页共用。依赖方向单向：`config → state/ui/api → trend/alerts/report/config-page → dashboard → box/shell → app`。`box.js` 不自己轮询，复用 `dashboard.js` 的全局刷新循环，通过 `state.realtime` / `state.alerts` / `state.latestCommand` 与 `agri:dashboard-updated` 事件同步，指令下发复用 `dashboard.js` 的 `sendCommand()`。
- 后端地址只定义在 `frontend/js/config.js` 的 `API_BASE`（默认 `http://127.0.0.1:5000/api`，可用 `window.AGRI_API_BASE` 在页面加载模块前覆盖），`app.js` 与 `auth.js` 共用。
- `config.js` 的 `METRICS` 数组定义了五项指标（四项原指标 + CO₂）的元数据（label/颜色/单位/小数位/坐标轴/表盘上限），与后端 `SensorData` 字段一一对应；新增指标需前后端同步。
- 设备绑定：`main.html` 的 `#bind-device-panel` 在无设备时显示；`config.html` 设备档案页的 `#device-bind-id` / `#device-bind-btn` / `#device-unbind-btn` 提供绑定/解绑与所属账号展示（`dashboard.js` 的 `bindDevice()` / `unbindDevice()`）。阈值读写与园区页阈值请求都携带当前选中设备的 `device_id`。
- 登录门控：`shell.js` 的 `requireSession()` 检查 `localStorage` 的 `agri_iot_session` + `agri_iot_auth_token`，缺失则重定向回 `login.html`。
- 轮询（5 秒仪表盘刷新、10 秒告警轮询、5 秒指令轮询）在 `document.hidden` 时跳过，切回前台立即补一次刷新。

## 其他

- `database/agri_iot.sql` 是建表 + 示例数据的完整快照（约 270KB）；后端 `db.create_all()` 可自建表，但历史/示例数据需靠该 SQL 导入，已有数据库升级需执行 `database/migrations/v1.0.3.sql`（在 v1.0.1/v1.0.2 之后）。
- `backend/static/` 与 `backend/templates/` 目前为空目录（早期结构残留，未使用）。
- 设备「在线」判定在 `device.py` 的 `/api/device/status`：`devices.last_heard_at`（上传或指令轮询）距今 ≤ 20 秒视为在线，与硬件 5 秒上报周期对应。
- 时间字段双轨制：`sensor_data.timestamp` 是设备上报的 Unix 时间戳，`server_time` 是后端接收时间；查询/过滤/聚合一律用 `server_time`。
