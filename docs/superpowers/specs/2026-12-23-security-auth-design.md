# 安全鉴权加固设计（方案 A：全局守卫 + 配置驱动）

> 日期：2026-12-23
> 状态：待评审
> 范围：后端全局鉴权、管理员写权限、ESP32 设备密钥、CORS 收紧、前端会话校验与 401 处理、两套固件同步

## 1. 背景与目标

当前系统只有 `/api/auth/me` 校验登录 token，其余业务接口均可匿名访问；管理员令牌为明文比对且 `ADMIN_TOKEN` 留空即完全不校验；ESP32 上报与取指令接口无身份校验；`CORS(app)` 放行任意来源；前端只检查 `localStorage` 中是否存在 token，不校验有效期。

本次目标：

- 所有业务接口必须携带有效登录 token；未登录/过期/无效统一返回 401。
- 写操作（阈值更新、设备控制、设备档案更新）在登录基础上再要求管理员身份。
- ESP32 设备接口支持共享设备密钥校验，未配置时保持向后兼容。
- CORS 来源可配置，默认仅放行本地前端地址。
- 前端启动时校验会话有效性，任意接口返回 401 时清理本地会话并跳回登录页；管理员令牌只在写请求中附带。

## 2. 非目标

- 不引入数据库角色表、用户管理界面、多角色权限（后续可演进到方案 B）。
- 不做刷新 token、服务端登出黑名单、找回密码、登录限流或验证码。
- 不做每设备独立密钥、HTTPS/TLS、前端 token 存储方式改造（仍用 `localStorage`）。
- 不改数据库表结构，不需要迁移 SQL。

## 3. 约束与现状

- 登录 token 由 `itsdangerous.URLSafeTimedSerializer` 签发（`SECRET_KEY` 签名、salt `agri-iot-auth`、有效期 7 天），见 `backend/blueprints/auth.py`。
- 管理员写操作目前由 `utils/validators.py` 的 `require_admin_token()` 校验 `X-Admin-Token`，`ADMIN_TOKEN` 为空即放行。使用位置：`threshold.py`（`POST /api/threshold/update`）、`control.py`（`POST /api/device/control`）、`device.py`（`PUT /api/devices/<device_id>`）。
- 前端 `api.js` 的 `authHeaders()` 目前只附加 `X-Admin-Token`，从未发送 `X-Auth-Token`；`shell.js` 的 `requireSession()` 只检查本地存储。
- 旧设备固件 `hardware/nzxl/nzxl.ino` 除上传与取指令外，还在启动时请求 `GET /api/threshold/get`；新设备固件 `hardware/bangbangargo/src/main.cpp` 只访问 `/api/esp32/upload` 与 `/api/esp32/commands`。
- 前端静态页通过 `python -m http.server 8000` 托管，默认来源为 `http://127.0.0.1:8000` 或 `http://localhost:8000`。

## 4. 方案选择

| 方案 | 做法 | 取舍 |
| --- | --- | --- |
| A（已选） | `app.py` 全局 `before_request` 守卫 + 配置驱动的管理员/设备密钥；不改表结构 | 策略集中、难漏接口、零迁移；管理员以 `.env` 用户名单配置 |
| B | 逐路由装饰器 + `users.role` 字段与迁移 | 更细粒度，但需改表、逐路由维护，工作量大 |
| C | 引入 Flask-Login / JWT | 新依赖与刷新机制，现有签名 token 已够用 |

## 5. 详细设计

### 5.1 新增 `backend/utils/security.py`

集中鉴权逻辑，供 `app.py`、`auth.py` 与写接口复用：

- `issue_token(username)`：签发登录 token（从 `auth.py` 迁入，保持同一 serializer 配置与盐值，旧 token 仍有效）。
- `load_user_from_token(token)`：校验签名与 7 天有效期，返回 `User` 或抛出/返回明确失败原因（缺失 / 过期 / 无效 / 用户不存在）。
- `current_user()`：读取 `g.current_user`（由全局守卫写入）。
- `is_admin(user)`：用户名在 `ADMIN_USERNAMES` 列表中，或请求头 `X-Admin-Token` 与已配置的 `ADMIN_TOKEN` 常量时间匹配（`hmac.compare_digest`）。
- `require_admin()`：未登录返回 401，非管理员返回 403 JSON；替换旧的 `require_admin_token()`。
- `verify_device_key()`：`DEVICE_API_KEY` 为空时直接通过；否则校验请求头 `X-Device-Key`，失败返回 401。

### 5.2 全局守卫（`backend/app.py`）

在 `create_app()` 中注册 `before_request`，仅作用于 `/api/` 前缀：

- 放行：`OPTIONS` 预检请求、`/api/auth/login`、`/api/auth/register`。
- 设备接口：`/api/esp32/upload`、`/api/esp32/commands`、`/api/threshold/get` 不走登录校验，改走 `verify_device_key()`。其中 `/api/threshold/get` 同时接受登录 token（前端也会调用），即：带有效登录 token 直接放行，否则按设备密钥规则处理。
- 其余 `/api/*`：必须带 `X-Auth-Token`，校验通过后把用户写入 `g.current_user`；缺失/过期/无效/用户不存在均返回 `401 {"status":"error","msg":"..."}`。
- 错误信息沿用现有中文风格：缺少登录令牌 / 登录已过期，请重新登录 / 登录令牌无效 / 用户不存在。

### 5.3 管理员写权限

- 三个写接口改为调用 `require_admin()`（全局守卫已保证登录）。
- 判定规则：
  1. 当前登录用户名在 `ADMIN_USERNAMES`（逗号分隔，去除空白）中 → 通过；
  2. 或请求头 `X-Admin-Token` 等于非空的 `ADMIN_TOKEN`（常量时间比对）→ 通过；
  3. 否则 403「需要管理员权限」。
- 两者都未配置时写操作一律 403（fail closed），`.env.example` 与 README 说明需配置 `ADMIN_USERNAMES` 或 `ADMIN_TOKEN`。
- 管理员账号的开通与防抢注：
  - `POST /api/auth/register` 拒绝注册已配置在 `ADMIN_USERNAMES` 中的用户名，返回 409「该用户名为系统保留」；
  - 仅当 `users` 表为空（全新部署）时允许用管理员用户名注册，保证首次部署可初始化管理员账号；
  - 已有账号直接在 `.env` 的 `ADMIN_USERNAMES` 中列出即可生效，无需改库。
- `/api/auth/me` 返回中增加 `is_admin` 布尔值，**只按用户名是否在 `ADMIN_USERNAMES` 中判定**（不依赖 `X-Admin-Token`，因为前端不会在 GET 请求中携带管理员令牌）；不影响现有字段。

### 5.4 设备密钥

- 配置项 `DEVICE_API_KEY`（默认空）。
- 为空：设备接口保持开放，兼容未重新烧录的旧固件与现有部署。
- 非空：设备请求必须携带 `X-Device-Key`，否则 401「设备密钥无效或缺失」。
- 两套固件顶部新增 `DEVICE_KEY` 常量（默认空字符串）；非空时在上传 POST、指令轮询 GET（以及旧固件阈值 GET）前添加 `X-Device-Key` 请求头。两块板子需单独编译烧录，旧设备保持兼容。

### 5.5 CORS

- 配置项 `CORS_ORIGINS`，逗号分隔；默认 `http://127.0.0.1:8000,http://localhost:8000`；值为 `*` 时放行所有来源。
- `CORS(app, resources={r"/api/*": {"origins": origins}}, allow_headers=["Content-Type", "X-Auth-Token", "X-Admin-Token", "X-Device-Key"])`。
- 若前端通过局域网 IP 或其他端口访问，需在 `.env` 中显式加入来源，文档注明。

### 5.6 配置项（`backend/config.py`、`backend/.env.example`）

新增：

- `ADMIN_USERNAMES`：逗号分隔的管理员用户名列表，默认空。
- `DEVICE_API_KEY`：ESP32 共享密钥，默认空（不强制）。
- `CORS_ORIGINS`：允许的前端来源，默认本地 8000 端口。

保留 `ADMIN_TOKEN`、`SECRET_KEY` 不变，更新注释说明新语义。

### 5.7 前端

- `state.js`：增加 `authToken`（从 `localStorage` 的 `agri_iot_auth_token` 读取）。
- `api.js`：
  - `authHeaders(extra, { admin = false })`：始终附带 `X-Auth-Token`（存在时）；仅 `admin=true` 时附带 `X-Admin-Token`。
  - `apiGet` 不附带管理员令牌；`apiSend` 附带。
  - `apiGet` / `apiSend` 仅在收到 HTTP **401** 时调用统一处理：清除 `agri_iot_session`、`agri_iot_auth_token`，除非当前已在 `login.html`，否则 `location.replace("login.html")`，并返回/抛出「登录已过期，请重新登录」。网络错误与 5xx 不清除会话，维持现有错误提示逻辑。避免多个并发请求重复跳转（加一次性标志）。
- `shell.js`：新增 `verifySession()`，请求 `/api/auth/me` 校验 token：
  - 返回 401 时清理本地会话并跳转登录页；
  - 网络错误或 5xx 时保留本地会话，返回 `{ ok: true, degraded: true }`，由现有「服务连接中断」状态提示，不强制重新登录。
- `app.js`：`boot()` 中在 `requireSession()` 之后 `await verifySession()`，被重定向则直接返回，不再加载数据。
- `auth.js`：已登录判定改为先调用 `/auth/me` 校验，有效才跳转 `main.html`，否则清理本地存储并停留在登录页。
- 管理员令牌设置弹窗保持不变（仍写入 `agri_iot_admin_token`，仅在写请求中发送）。

### 5.8 文档

- 更新 `backend/.env.example`、`README.md`（登录与注册、安全配置说明）、`AGENTS.md` 中关于两套 token 的说明（登录 token 保护范围扩大为全部业务接口；管理员写操作新增 `ADMIN_USERNAMES` 方式；`X-Admin-Token` 不再附带在所有请求上）。

## 6. 兼容性与部署注意

- 已有登录 token 继续有效（salt 与 `SECRET_KEY` 不变）。
- 未配置 `ADMIN_USERNAMES` / `ADMIN_TOKEN` 的环境，写操作会返回 403；升级时需在 `.env` 配置至少一个管理员用户名。
- 未配置 `DEVICE_API_KEY` 时设备接口行为不变；配置后两套固件都必须设置相同 `DEVICE_KEY` 并重新烧录。
- 未配置 `CORS_ORIGINS` 时仅允许本地 8000 端口来源；通过其他地址访问前端需配置。

## 7. 验证计划

- 无 token 访问 `/api/devices`、`/api/data/realtime`、`/api/alerts`、`/api/report/summary` → 401。
- 登录后带 `X-Auth-Token` 访问上述接口 → 200；无效/篡改 token → 401。
- 普通用户调用阈值更新、设备控制、设备档案更新 → 403；管理员用户名（`ADMIN_USERNAMES`）或有效 `X-Admin-Token` → 通过校验进入后续业务逻辑（离线/设备不存在等按原逻辑返回）。
- 配置 `DEVICE_API_KEY` 后：无 `X-Device-Key` 访问上传/命令/threshold/get → 401；带正确密钥 → 按原逻辑处理；未配置时无密钥仍可访问。
- `/api/auth/me` 返回 `is_admin`，与配置一致。
- `users` 非空时注册 `ADMIN_USERNAMES` 中的用户名 → 409；`users` 为空时允许首次注册该用户名。
- 从不在 `CORS_ORIGINS` 中的 Origin 发预检请求 → 响应不含放行该来源的 `Access-Control-Allow-Origin`；本地 8000 来源正常。
- 前端：清除/伪造 token 打开控制台 → 被重定向到 `login.html`；后端返回 401 → 自动清理并跳转；管理员令牌只出现在写请求头中。
- 固件：代码改动人工审查；环境允许时执行 `pio run -d hardware/bangbangargo` 编译检查（旧固件 Arduino IDE 工程不强制编译）。
