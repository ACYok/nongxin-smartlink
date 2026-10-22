# 农芯智联 · 农业物联网监测系统

一套面向农业温室/大棚场景的端到端物联网监测系统，由 **ESP32 硬件终端**、**Flask 后端服务** 与 **Web 可视化控制台** 三部分组成，实现环境数据的采集、上报、存储、告警与可视化分析。

> 项目名「农芯智联」（Nongxin SmartLink）—— 以「芯片 + 互联」为核心，连接田间传感器与云端数据看板。

---

## 一、项目简介

系统以 ESP32 作为数据采集终端，实时采集 **土壤湿度、环境温度、环境湿度、光照强度** 四项指标，通过 WiFi 定时上报到 Flask 后端；后端将数据持久化到 MySQL，并依据阈值配置自动生成/解除告警事件；前端控制台以图表形式展示实时数据、历史趋势、统计汇总与告警记录，并支持阈值配置、设备档案管理等操作。

| 指标 | 采集来源 | 单位 | 说明 |
| --- | --- | --- | --- |
| 土壤湿度 | 土壤湿度传感器（ADC） | % | 数值越大越湿润 |
| 环境温度 | DHT11 | ℃ | 温湿度一体传感器 |
| 环境湿度 | DHT11 | % | — |
| 光敏值 | 光照传感器（ADC） | % | 数值越大越亮，用于补光判断 |

---

## 二、系统架构（暂时）

```
┌─────────────────┐        WiFi / HTTP        ┌─────────────────────┐
│   ESP32 终端     │ ───────────────────────▶ │   Flask 后端服务     │
│  (传感器 + OLED   │    POST /api/esp32/upload │  (Flask 分层)       │
│   + LED + 蜂鸣器) │                          │  数据校验 / 阈值判断  │
│                  │ ◀─────────────────────── │  告警事件管理        │
│  内置 Web 页面     │      GET /api/threshold  │                     │
│  (端口 80)        │                          └──────────┬──────────┘
└─────────────────┘                                     │ SQLAlchemy
                                                        ▼
                                              ┌─────────────────────┐
                                              │   MySQL (agri_iot)  │
                                              │  4 张业务数据表       │
                                              └──────────┬──────────┘
                                                         │ REST API
                                                        ▼
                                              ┌─────────────────────┐
                                              │  Web 可视化控制台     │
                                              │  (HTML + ECharts)    │
                                              └─────────────────────┘
```

---

## 三、目录结构（暂时）

```
nongxin-smartlink/
├── backend/                  # 后端服务（Flask 应用工厂 + 蓝图分层）
│   ├── app.py                #   应用入口（create_app 工厂 + 启动）
│   ├── config.py             #   配置类（读取 .env）
│   ├── extensions.py         #   Flask-SQLAlchemy 扩展实例
│   ├── models/               #   数据模型：sensor_data / threshold / device / alert_event / user
│   ├── blueprints/           #   路由蓝图：upload / threshold / device / alert / data / auth
│   ├── utils/                #   工具函数：time_utils / validators / serializers / queries / alerts
│   └── .env.example          #   环境变量示例（MySQL / Flask / 登录密钥配置）
├── frontend/                 # 前端
│   ├── login.html            #   登录 / 注册页（左侧品牌区 + 右侧表单切换）
│   ├── index.html            #   单页控制台结构
│   ├── css/
│   │   ├── style.css         #   控制台样式表
│   │   └── auth.css          #   登录页样式表
│   └── js/
│       ├── main.js           #   控制台数据请求与渲染逻辑
│       └── auth.js           #   登录 / 注册请求与登录门控
├── hardware/                 # 硬件端
│   └── nzxl/
│       └── nzxl.ino          #   ESP32 固件（Arduino 工程）
├── database/
│   └── agri_iot.sql          #   建表语句 + 示例数据
└── readme.md
```

---

## 四、快速开始

### 1. 准备数据库

```bash
# 创建数据库（如已通过 SQL 文件导入可跳过）
mysql -u root -p -e "CREATE DATABASE agri_iot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"

# 导入表结构与示例数据
mysql -u root -p agri_iot < database/agri_iot.sql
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

> 前端默认请求 `http://127.0.0.1:5000/api`，如后端部署在其他地址，请修改 `frontend/js/main.js` 中的 `BASE_URL` 与 `frontend/js/auth.js` 中的 `AUTH_API_BASE`。

### 4. 烧录硬件固件

用 Arduino IDE 打开 `hardware/nzxl/nzxl.ino`，安装所需库后编译烧录：

- `DHT sensor library`（DHT11）
- `Adafruit GFX Library` / `Adafruit SSD1306`（OLED）
- `ArduinoJson`

烧录前需在代码中修改：

| 配置项 | 位置 | 说明 |
| --- | --- | --- |
| `ssid` / `password` | `nzxl.ino` 顶部 | 目标 WiFi 名称与密码 |
| `BACKEND_IP` / `BACKEND_PORT` | `nzxl.ino` 顶部 | 后端服务所在电脑的局域网 IP 与端口 |
| `deviceId` | 变量定义处 | 设备唯一 ID，默认 `Agri_IoT_001` |

---

## 五、硬件接线

| 模块 | 引脚 | 说明 |
| --- | --- | --- |
| OLED SSD1306（128×64） | I2C（SCL/SDA，地址 `0x3C`） | 本地数据展示 |
| DHT11 温湿度 | GPIO `D4` | 温湿度采集 |
| 土壤湿度传感器 AO | ADC `GPIO34` | 土壤湿度模拟量 |
| 光照传感器 AO | ADC `GPIO35` | 光敏值模拟量 |
| LED 补光灯 | GPIO `D5`（串 1kΩ 限流电阻） | 补光执行器 |
| 有源蜂鸣器 | GPIO `D18` | 报警执行器 |
| 按键（阈值调节） | `D14` / `D15` / `D16` / `D17` | 温度 / 湿度 / 补光 / 土壤阈值 |

硬件工作逻辑：

- 每 **2 秒**读取一次传感器数据；
- 每 **5 秒**向上报一次数据（`POST /api/esp32/upload`）；
- 连接 WiFi 后立即从后端同步最新阈值（`GET /api/threshold/get`）；
- 光敏值 ≤ 补光阈值时自动开启 LED，报警条件触发时蜂鸣器鸣响 1 秒；
- 内置 Web 服务器（端口 `80`）可访问 ESP32 IP 查看实时数据，页面 5 秒自动刷新。

---

## 六、数据库设计

| 表名 | 说明 | 关键字段 |
| --- | --- | --- |
| `sensor_data` | 传感器历史数据 | `device_id`、`soil_humidity`、`env_temperature`、`env_humidity`、`brightness`、`timestamp`、`server_time` |
| `thresholds` | 阈值配置（历史版本可追溯） | 土壤湿度/温度/湿度上下限、`brightness_min`、`updated_time` |
| `devices` | 设备档案 | `device_id`、`display_name`、`location`、`note`、`enabled` |
| `alert_events` | 告警事件 | `metric`、`direction`、`message`、`current_value`、`threshold_value`、`status`、`started_at`/`resolved_at` |
| `users` | 登录账号 | `username`（唯一）、`password_hash`、`created_at`、`last_login_at` |

告警判定规则（后端 `build_alerts`）：

- 土壤湿度低于下限 / 高于上限；
- 环境温度低于下限 / 高于上限；
- 环境湿度低于下限 / 高于上限；
- 光敏值 ≤ 补光阈值。

阈值每次更新都新增一条记录（而非覆盖），保留完整变更历史供前端「阈值变更历史」面板展示。

---

## 七、登录与注册

前端入口为 `frontend/login.html`，采用左右分屏布局：左侧为品牌与系统介绍，右侧卡片内通过「登 录 / 注 册」两个按钮切换表单内容。未登录访问 `index.html` 会被自动重定向回登录页。

账号数据存储于 MySQL `users` 表，密码使用 Werkzeug `generate_password_hash` 哈希后保存，登录成功后由后端签发有效期 7 天的签名 token。

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/api/auth/register` | POST | 注册，body `{username, password}`，用户名 3~20 位字母/数字/下划线，密码 ≥ 6 位 |
| `/api/auth/login` | POST | 登录，body `{username, password}` |
| `/api/auth/me` | GET | 校验 token，需请求头 `X-Auth-Token` |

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

---

## 八、技术栈（暂时）

| 层 | 技术 |
| --- | --- |
| 硬件 | ESP32（Arduino）、DHT11、OLED SSD1306、土壤/光照传感器 |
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
