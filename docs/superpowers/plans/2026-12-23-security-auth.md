# 安全鉴权加固 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为全部业务接口加登录鉴权、为写操作加管理员权限、为 ESP32 接口加可选设备密钥、收紧 CORS，并让前端在启动和收到 401 时正确处理会话。

**Architecture:** 后端新增 `utils/security.py` 集中 token 校验、管理员判定与设备密钥校验，`app.py` 用全局 `before_request` 对 `/api/*` 统一把关；前端在请求层统一附加 `X-Auth-Token` 并处理 401，启动时调用 `/auth/me` 校验会话；两套固件增加可选的 `X-Device-Key` 请求头。

**Tech Stack:** Flask 3 / Flask-SQLAlchemy / itsdangerous / Flask-CORS；原生 ES Module 前端；ESP32 Arduino C++。

**Spec:** `docs/superpowers/specs/2026-12-23-security-auth-design.md`

## Global Constraints

- 不修改数据库表结构，不新增迁移 SQL。
- 登录 token 沿用现有 `URLSafeTimedSerializer(SECRET_KEY, salt="agri-iot-auth")` 与 7 天有效期，旧 token 必须继续有效。
- `ADMIN_USERNAMES`、`DEVICE_API_KEY`、`CORS_ORIGINS` 为空时的默认行为与设计文档一致：管理员写操作 fail closed；`DEVICE_API_KEY` 为空不强制设备密钥；`CORS_ORIGINS` 默认为 `http://127.0.0.1:8000,http://localhost:8000`。
- 所有接口响应保持现有格式：`{"status": "success"|"error", "msg"|"data": ...}`。
- 中文提示文案、注释保持项目风格；前端无构建系统，不引入新依赖；后端不新增第三方依赖。
- 仓库目前没有测试框架；每个任务用语法检查 + 端到端 curl/浏览器验证。
- 除用户明确要求外，不执行 `git commit`。

## Review Focus

1. **CORS 预检被守卫拦截**：浏览器发出的 `OPTIONS /api/*` 不带 token，`before_request` 必须直接放行，否则前端所有跨域写请求都会失败（Task 1 实现、Task 7 验证）。
2. **旧固件阈值同步**：`GET /api/threshold/get` 需同时接受登录 token 和（未配置设备密钥时的）设备访问，不能把旧设备启动同步打断（Task 1 实现、Task 7 验证）。
3. **过期 token 与登录页循环**：`apiGet/apiSend` 收到 401 后清理并跳转登录页，但登录页本身不能触发再次跳转；网络中断或 5xx 不得清空本地会话（Task 3、Task 4 实现并检查）。
4. **管理员账号抢注**：`users` 非空时注册 `ADMIN_USERNAMES` 中的用户名返回 409；`users` 为空时允许首次注册管理员用户名（Task 2 实现、Task 7 验证 409 分支）。
5. **管理员令牌泄露面**：`X-Admin-Token` 只允许在写请求（`apiSend`）中出现，`apiGet` 必须不再附带（Task 3 实现，Task 7 通过浏览器 Network 或代码检查确认）。
6. **设备密钥未配置时的兼容性**：`DEVICE_API_KEY` 为空时，上传/取指令/阈值读取接口行为与改动前一致（Task 1 实现、Task 7 验证）。

---

### Task 1: 后端鉴权核心与全局守卫

**Files:**
- Create: `backend/utils/security.py`
- Modify: `backend/config.py`
- Modify: `backend/app.py`
- Modify: `backend/utils/validators.py`（删除 `require_admin_token` 及其不再使用的 import）

**Interfaces:**
- `utils/security.py` 产出（Task 2 使用）：
  - `issue_token(username: str) -> str`
  - `resolve_user_from_token(token: str) -> tuple[User | None, str | None, int]`（返回 `(user, error_msg, http_status)`：过期 401、无效 401、用户不存在 404）
  - `current_user() -> User | None`
  - `is_admin_user(user: User | None) -> bool`（仅按 `ADMIN_USERNAMES` 判定）
  - `has_valid_admin_token() -> bool`（`X-Admin-Token` 与 `ADMIN_TOKEN` 常量时间比较）
  - `is_admin_request() -> bool`（`is_admin_user(current_user()) or has_valid_admin_token()`）
  - `require_admin() -> tuple | None`（未登录 401，非管理员 403 `需要管理员权限`）
  - `verify_device_key() -> tuple | None`（`DEVICE_API_KEY` 为空返回 `None`；否则校验 `X-Device-Key`，失败 401 `设备密钥无效或缺失`）
  - `enforce_api_auth() -> tuple | None`
  - `register_auth_guard(app: Flask) -> None`
- `config.py` 产出（Task 2、Task 7 使用）：`ADMIN_USERNAMES: set[str]`、`DEVICE_API_KEY: str`、`CORS_ORIGINS: list[str]`。

- [ ] **Step 1: 在 `backend/config.py` 增加配置项**

在 `ADMIN_TOKEN` / `SECRET_KEY` 附近新增：

```python
ADMIN_USERNAMES = {
    name.strip() for name in os.getenv("ADMIN_USERNAMES", "").split(",") if name.strip()
}
DEVICE_API_KEY = os.getenv("DEVICE_API_KEY", "").strip()
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS", "http://127.0.0.1:8000,http://localhost:8000"
    ).split(",")
    if origin.strip()
]
```

- [ ] **Step 2: 新建 `backend/utils/security.py`**

实现 `Interfaces` 中列出的全部函数。约束：
- `_serializer = URLSafeTimedSerializer(SECRET_KEY, salt="agri-iot-auth")`，`TOKEN_MAX_AGE = 7 * 24 * 3600`。
- `resolve_user_from_token` 的错误文案：`SignatureExpired` → `登录已过期，请重新登录`（401）；`BadSignature` → `登录令牌无效`（401）；查不到用户 → `用户不存在`（404）。
- 路径常量：`PUBLIC_PATHS = {"/api/auth/login", "/api/auth/register"}`、`DEVICE_PATHS = {"/api/esp32/upload", "/api/esp32/commands"}`、`DEVICE_THRESHOLD_PATH = "/api/threshold/get"`。
- `enforce_api_auth()` 规则：
  1. `request.method == "OPTIONS"` 或请求路径不以 `/api/` 开头 → `None`；
  2. 路径在 `PUBLIC_PATHS` → `None`；
  3. 路径在 `DEVICE_PATHS` → 返回 `verify_device_key()`；
  4. 路径等于 `DEVICE_THRESHOLD_PATH`：若带 `X-Auth-Token` 且能解析出用户，写入 `g.current_user` 并返回 `None`；否则返回 `verify_device_key()`；
  5. 其余路径：缺少 `X-Auth-Token` → 401 `缺少登录令牌`；解析失败 → 用 `resolve_user_from_token` 的文案但状态统一为 401；成功则写入 `g.current_user` 并返回 `None`。
- `require_admin()`：先取 `current_user()`，为空返回 401 `缺少登录令牌`；`is_admin_request()` 为假返回 403 `需要管理员权限`。
- `has_valid_admin_token()` 必须使用 `hmac.compare_digest(provided, ADMIN_TOKEN)`，且 `ADMIN_TOKEN` 为空时返回 `False`。
- `register_auth_guard(app)` 调用 `app.before_request(enforce_api_auth)`。

- [ ] **Step 3: 修改 `backend/app.py`**

- 从 `config` 导入 `CORS_ORIGINS`，从 `utils.security` 导入 `register_auth_guard`。
- 将 `CORS(app)` 替换为：

```python
origins = "*" if "*" in CORS_ORIGINS else CORS_ORIGINS
CORS(
    app,
    resources={r"/api/*": {"origins": origins}},
    allow_headers=["Content-Type", "X-Auth-Token", "X-Admin-Token", "X-Device-Key"],
)
```

- 在 `register_blueprints(app)` 之后调用 `register_auth_guard(app)`。

- [ ] **Step 4: 清理 `backend/utils/validators.py`**

删除 `require_admin_token()` 及不再使用的 `from flask import ...`、`from config import ADMIN_TOKEN`，保留 `is_percent_value`、`clamp_percent_float`、`clamp_percent_int`。

- [ ] **Step 5: 语法与导入检查**

运行：

```bash
cd backend && python -m py_compile config.py app.py utils/security.py utils/validators.py
```

Expected: 退出码 0，无输出。此步暂不启动服务（蓝图的 `require_admin_token` 引用将在 Task 2 迁移）。

---

### Task 2: 认证蓝图与写接口权限迁移

**Files:**
- Modify: `backend/blueprints/auth.py`
- Modify: `backend/blueprints/threshold.py`
- Modify: `backend/blueprints/control.py`
- Modify: `backend/blueprints/device.py`
- Modify: `backend/.env.example`

**Interfaces:**
- Consumes: Task 1 的 `issue_token`、`resolve_user_from_token`、`is_admin_user`、`require_admin`；`config.ADMIN_USERNAMES`。
- Produces: `/api/auth/me` 响应 `data` 增加 `is_admin: bool`；`/api/auth/register` 对保留管理员用户名返回 409；三个写接口改用 `require_admin`。

- [ ] **Step 1: 修改 `backend/blueprints/auth.py`**

- 删除本地的 `URLSafeTimedSerializer` 引入、`TOKEN_MAX_AGE`、`_serializer`、`issue_token`；改为从 `utils.security` 导入 `issue_token`、`is_admin_user`、`resolve_user_from_token`；从 `config` 导入 `ADMIN_USERNAMES`（与 `SECRET_KEY` 一起）。
- `register()` 在 `validate_credentials` 通过后、重名检查之前增加：

```python
if username in ADMIN_USERNAMES and User.query.count() > 0:
    return jsonify({"status": "error", "msg": "该用户名为系统保留"}), 409
```

- `get_current_user()` 改为：缺少 token 返回 401 `缺少登录令牌`；否则调用 `resolve_user_from_token(token)`，`user` 为空时返回对应 `msg` 与 `status`；成功响应 `data` 增加 `"is_admin": is_admin_user(user)`。

- [ ] **Step 2: 迁移三个写接口**

- `backend/blueprints/threshold.py`：`require_admin_token` 改为从 `utils.security` 导入的 `require_admin`，调用处同步改名。
- `backend/blueprints/control.py`：同上。
- `backend/blueprints/device.py`：同上。
- 确认全局搜索已无 `require_admin_token` 引用：

```bash
grep -rn "require_admin_token" backend --include="*.py"
```

Expected: 无输出。

- [ ] **Step 3: 更新 `backend/.env.example`**

在 Flask 配置段补充并更新注释：

```dotenv
ADMIN_TOKEN=
# 兼容的管理员令牌，写操作携带 X-Admin-Token 时可越过用户名名单；留空表示不使用
ADMIN_USERNAMES=
# 管理员用户名列表，逗号分隔（如 farmer01,admin）；写操作要求登录用户在此名单或携带有效 ADMIN_TOKEN
DEVICE_API_KEY=
# ESP32 设备共享密钥；留空不校验（兼容旧固件），配置后固件需设置相同 DEVICE_KEY 并发送 X-Device-Key
CORS_ORIGINS=http://127.0.0.1:8000,http://localhost:8000
# 允许访问后端的前端来源，逗号分隔；设为 * 放行所有来源
```

- [ ] **Step 4: 语法检查**

运行：

```bash
cd backend && python -m py_compile app.py blueprints/auth.py blueprints/threshold.py blueprints/control.py blueprints/device.py utils/security.py
```

Expected: 退出码 0，无输出。

---

### Task 3: 前端请求层与会话清理

**Files:**
- Modify: `frontend/js/state.js`
- Modify: `frontend/js/api.js`

**Interfaces:**
- Consumes: `config.js` 已有的 `API_BASE`、`SESSION_KEY`、`AUTH_TOKEN_KEY`。
- Produces: `state.authToken: string`；`authHeaders(extra = {}, { admin = false } = {})`；`apiGet` / `apiSend` 收到 401 时清理本地会话并跳转 `login.html`；`apiGet` 不附带 `X-Admin-Token`，`apiSend` 附带。

- [ ] **Step 1: 修改 `frontend/js/state.js`**

- 从 `./config.js` 同时导入 `AUTH_TOKEN_KEY`。
- 在 `state` 对象中增加 `authToken: localStorage.getItem(AUTH_TOKEN_KEY) || "",`。

- [ ] **Step 2: 修改 `frontend/js/api.js`**

- 导入 `SESSION_KEY`、`AUTH_TOKEN_KEY`（与 `API_BASE` 一起）。
- 新增模块级变量 `let redirectingToLogin = false;` 与函数：

```js
function clearSessionAndRedirect() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(AUTH_TOKEN_KEY);
    state.authToken = "";
    if (redirectingToLogin) return;
    redirectingToLogin = true;
    if (window.location.pathname.split("/").pop() !== "login.html") {
        window.location.replace("login.html");
    }
}
```

- `authHeaders(extra = {}, { admin = false } = {})`：先复制 `extra`；若 `state.authToken || localStorage.getItem(AUTH_TOKEN_KEY)` 存在则设置 `X-Auth-Token`；仅当 `admin === true` 且 `state.adminToken` 存在时设置 `X-Admin-Token`。
- `apiGet`：使用 `authHeaders()`；解析 `payload` 后若 `response.status === 401`，调用 `clearSessionAndRedirect()` 并返回 `{ ok: false, status: 401, msg: payload.msg || "登录已过期，请重新登录" }`。
- `apiSend`：使用 `authHeaders({ "Content-Type": "application/json" }, { admin: true })`；若 `response.status === 401`，调用 `clearSessionAndRedirect()`，然后抛出 `new Error(payload.msg || "登录已过期，请重新登录")`。
- 网络错误（`fetch` 抛异常）与 5xx 行为保持不变，不清理会话。

- [ ] **Step 3: 语法检查**

运行（若本机有 Node）：

```bash
node --input-type=module --check < frontend/js/api.js
node --input-type=module --check < frontend/js/state.js
```

Expected: 退出码 0；若本机无 Node，可跳过，由 Task 7 浏览器验证覆盖。

---

### Task 4: 前端启动会话校验

**Files:**
- Modify: `frontend/js/shell.js`
- Modify: `frontend/js/app.js`
- Modify: `frontend/js/auth.js`

**Interfaces:**
- Consumes: Task 3 的 `state.authToken`（非必需，本处直接读 `localStorage`）。
- Produces: `shell.js` 导出 `verifySession(): Promise<boolean>`；`app.js` 在加载数据前调用；`auth.js` 登录页已登录跳转前先校验。

- [ ] **Step 1: 修改 `frontend/js/shell.js`**

- 从 `./config.js` 额外导入 `API_BASE`。
- 抽出 `function clearSession()` 移除 `SESSION_KEY` 与 `AUTH_TOKEN_KEY`；`logout()` 改为调用它后跳转。
- 新增导出函数：

```js
export async function verifySession() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
    if (!token) {
        clearSession();
        window.location.replace("login.html");
        return false;
    }
    try {
        const response = await fetch(`${API_BASE}/auth/me`, { headers: { "X-Auth-Token": token } });
        if (response.status === 401 || response.status === 404) {
            clearSession();
            window.location.replace("login.html");
            return false;
        }
        if (response.ok) {
            const payload = await response.json().catch(() => ({}));
            if (payload.data?.username) {
                document.getElementById("user-name").textContent = payload.data.username;
            }
        }
        return true;
    } catch {
        return true;
    }
}
```

- [ ] **Step 2: 修改 `frontend/js/app.js`**

- 从 `./shell.js` 额外导入 `verifySession`。
- `boot()` 改为：

```js
async function boot() {
    renderShell();
    if (!requireSession()) return;
    if (!(await verifySession())) return;

    bindEvents();
    ...
}
```

其余启动流程顺序不变。

- [ ] **Step 3: 修改 `frontend/js/auth.js`**

将顶部「已登录则直达控制台」的同步跳转改为异步校验：

```js
async function redirectIfAlreadyLoggedIn() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!localStorage.getItem(SESSION_KEY) || !token) return;
    try {
        const response = await fetch(`${API_BASE}/auth/me`, { headers: { "X-Auth-Token": token } });
        if (response.ok) {
            window.location.replace("main.html");
            return;
        }
        if (response.status === 401 || response.status === 404) {
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(AUTH_TOKEN_KEY);
        }
    } catch {
        /* 网络异常时留在登录页，由用户手动重试 */
    }
}

redirectIfAlreadyLoggedIn();
```

- [ ] **Step 4: 语法检查**

运行（若本机有 Node）：

```bash
node --input-type=module --check < frontend/js/shell.js
node --input-type=module --check < frontend/js/app.js
node --input-type=module --check < frontend/js/auth.js
```

Expected: 退出码 0；若本机无 Node，可跳过，由 Task 7 浏览器验证覆盖。

---

### Task 5: 固件设备密钥请求头

**Files:**
- Modify: `hardware/bangbangargo/src/main.cpp`
- Modify: `hardware/nzxl/nzxl.ino`

**Interfaces:**
- Consumes: 后端配置 `DEVICE_API_KEY` 对应的请求头 `X-Device-Key`。
- Produces: 两套固件顶部常量 `DEVICE_KEY`（默认空字符串）；非空时所有访问后端的请求都附带 `X-Device-Key` 请求头。

- [ ] **Step 1: 修改新固件 `hardware/bangbangargo/src/main.cpp`**

- 在 `DEVICE_ID` 附近新增：

```cpp
const char* DEVICE_KEY = "";   // 与后端 DEVICE_API_KEY 一致；留空表示不校验
```

- `uploadReading()` 中 `http.addHeader("Content-Type", "application/json");` 之后增加：

```cpp
if (strlen(DEVICE_KEY) > 0) http.addHeader("X-Device-Key", DEVICE_KEY);
```

- `pollCommands()` 中 `http.begin(url);` 之后、`http.GET()` 之前增加同一行请求头设置。

- [ ] **Step 2: 修改旧固件 `hardware/nzxl/nzxl.ino`**

- 在 `deviceId` 附近新增 `const char* DEVICE_KEY = "";`（同样注释）。
- 在三个网络请求函数中 `http.begin(...)` 之后、`http.GET()/http.POST(...)` 之前增加同一行请求头设置：
  - `fetchThresholdFromBackend()`（`http.begin(THRESHOLD_URL);` 之后）
  - `uploadDataToBackend()`（`http.addHeader("Content-Type", "application/json");` 附近）
  - `fetchCommandsFromBackend()`（`http.begin(url);` 之后）

- [ ] **Step 3: 检查改动位置与编译条件**

运行：

```bash
grep -n "DEVICE_KEY\|X-Device-Key" hardware/bangbangargo/src/main.cpp hardware/nzxl/nzxl.ino
```

Expected: 两个文件都出现 `DEVICE_KEY` 定义与 `X-Device-Key` 请求头设置。若本机有 PlatformIO 可额外运行 `pio run -d hardware/bangbangargo`；本机当前未安装 `pio`，不强制。

---

### Task 6: 文档同步

**Files:**
- Modify: `README.md`
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: Task 1–5 的实际行为。
- Produces: 文档与实际鉴权规则一致。

- [ ] **Step 1: 更新 `README.md`**

- 「七、登录与注册」补充：
  - 登录 token 保护范围：除登录/注册与设备接口外的全部 `/api/*` 接口，请求头 `X-Auth-Token`；
  - 写操作（阈值更新、设备控制、设备档案更新）需管理员：`ADMIN_USERNAMES` 中的用户名，或请求头 `X-Admin-Token` 匹配 `ADMIN_TOKEN`；两者都未配置时写操作返回 403；
  - 管理员用户名保留规则（`users` 非空时禁止注册，空库首注例外）；
  - `.env` 新增 `ADMIN_USERNAMES`、`DEVICE_API_KEY`、`CORS_ORIGINS` 的说明，以及前端非本地 8000 端口访问时需要配置 `CORS_ORIGINS`；
  - 设备接口：配置 `DEVICE_API_KEY` 后两套固件需设置相同 `DEVICE_KEY` 并重新烧录，未配置保持兼容。

- [ ] **Step 2: 更新 `AGENTS.md`**

- 更新「两套独立的 token」小节：
  - 登录 token 现在保护除登录、注册与设备接口外的所有 `/api/*`；
  - 管理员写操作新增 `ADMIN_USERNAMES` 用户名判定，`X-Admin-Token` 改为按需（仅写请求）附带、常量时间比对，且两者未配置时 fail closed；
  - 说明 `DEVICE_API_KEY` / `X-Device-Key` 与 `CORS_ORIGINS`。
- 「常用命令」或后端架构部分如需补充 `.env` 新配置项，保持简洁。

- [ ] **Step 3: 检查文档中残留旧描述**

运行：

```bash
grep -n "X-Admin-Token\|留空表示不校验\|附带到\*\*所有\*\*请求头" README.md AGENTS.md backend/.env.example frontend/js/api.js
```

Expected: 不再把 `X-Admin-Token` 描述为附带在所有请求头或留空即不校验（`.env.example` 中新的 `DEVICE_API_KEY` 留空说明除外）。

---

### Task 7: 启动服务验证鉴权矩阵

**Files:**
- 无新增文件（验证任务）。

**Interfaces:**
- Consumes: Task 1–6 的全部产出。

- [ ] **Step 1: 读取现有测试账号并生成测试 token**

运行（在 `backend` 目录，不改数据库）：

```bash
cd backend && python -c "from app import app; from extensions import db; from models import User; from utils.security import issue_token; ctx = app.app_context(); ctx.push(); u = User.query.order_by(User.id.asc()).first(); print(u.username if u else 'NO_USER'); print(issue_token(u.username) if u else '')"
```

Expected: 输出一个已有用户名和 token。若 `NO_USER`，先通过注册接口创建一个测试用户（记录用户名与密码用于后续登录测试）。

- [ ] **Step 2: 以测试配置启动后端**

在单独终端设置环境变量启动（环境变量优先于 `.env`）：

```bash
cd backend
ADMIN_USERNAMES=<管理员用户名> DEVICE_API_KEY=test-device-key CORS_ORIGINS=http://127.0.0.1:8000 python app.py
```

记录 `ADMIN_USERNAMES` 使用 Step 1 的已有用户名，另用另一个用户或登录接口验证普通用户分支。

- [ ] **Step 3: 验证未登录/登录接口**

```bash
BASE=http://127.0.0.1:5000/api
TOKEN=<Step 1 的 token>

# 无 token → 401
curl -s -o /dev/null -w "%{http_code}\n" $BASE/devices
# 带 token → 200
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Auth-Token: $TOKEN" $BASE/devices
# 伪造 token → 401
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Auth-Token: bogus" $BASE/data/realtime
# /auth/me 含 is_admin
curl -s -H "X-Auth-Token: $TOKEN" $BASE/auth/me
```

Expected: `401`、`200`、`401`，`/auth/me` 返回 `is_admin: true`（当 TOKEN 对应用户在 `ADMIN_USERNAMES` 中）。

- [ ] **Step 4: 验证管理员写权限**

```bash
# 只有登录 token、无管理员身份（用非管理员用户名 token 或去掉 ADMIN_USERNAMES 重启验证）→ 403
# 管理员用户名 token → 进入业务校验（如阈值字段缺失返回 400，而非 403）
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Content-Type: application/json" -H "X-Auth-Token: $TOKEN" -d '{}' $BASE/threshold/update
# 非管理员 token + 正确 X-Admin-Token → 非 403
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Content-Type: application/json" -H "X-Auth-Token: <普通用户token>" -H "X-Admin-Token: <测试 ADMIN_TOKEN>" -d '{}' $BASE/threshold/update
```

Expected: 管理员用户名路径返回 `400`；普通用户仅带登录 token 返回 `403`；带有效管理员令牌返回 `400`。

- [ ] **Step 5: 验证保留用户名注册与设备密钥**

```bash
# 保留管理员用户名注册 → 409（users 非空时）
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Content-Type: application/json" -d '{"username":"<管理员用户名>","password":"secret123"}' $BASE/auth/register

# 设备接口：配置 DEVICE_API_KEY 后缺密钥 → 401
curl -s -o /dev/null -w "%{http_code}\n" "$BASE/esp32/commands?device_id=Agri_IoT_002"
# 正确密钥 → 200
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Device-Key: test-device-key" "$BASE/esp32/commands?device_id=Agri_IoT_002"
# /threshold/get：正确密钥 200；带登录 token 200
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Device-Key: test-device-key" $BASE/threshold/get
curl -s -o /dev/null -w "%{http_code}\n" -H "X-Auth-Token: $TOKEN" $BASE/threshold/get
```

Expected: `409`、`401`、`200`、`200`、`200`。随后重启后端并去掉 `DEVICE_API_KEY` 环境变量，确认无密钥访问设备接口仍为 `200`（向后兼容）。

- [ ] **Step 6: 验证 CORS 与前端**

```bash
# 允许来源预检包含该来源
curl -s -i -X OPTIONS -H "Origin: http://127.0.0.1:8000" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: X-Auth-Token" $BASE/devices | grep -i "access-control-allow-origin"
# 不允许来源不带放行头
curl -s -i -X OPTIONS -H "Origin: http://evil.example" -H "Access-Control-Request-Method: GET" $BASE/devices | grep -i "access-control-allow-origin" || true
```

Expected: 第一条输出 `Access-Control-Allow-Origin: http://127.0.0.1:8000`；第二条无输出。

浏览器手动验证（启动 `python -m http.server 8000` 于 `frontend` 目录）：
1. 清空 localStorage 或篡改 `agri_iot_auth_token` 后打开 `pages/main.html` → 被重定向到 `login.html`；
2. 正常登录后控制台可加载数据；在 DevTools 把 token 改坏并等待一次刷新 → 收到 401 后自动清理并跳回登录页；
3. 打开 Network 面板：GET 请求头不含 `X-Admin-Token`，写请求（保存阈值/控制）才出现；
4. 在设置弹窗填入管理员令牌后，普通登录用户保存阈值成功。
