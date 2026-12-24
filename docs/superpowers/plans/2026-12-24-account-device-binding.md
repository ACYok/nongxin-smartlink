# 账号-设备绑定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让每台设备归属唯一账号、支持输入设备 ID 绑定/解绑、所有接口按账号隔离并保留管理员全局管理，同时把阈值改为按设备独立。

**Architecture:** `devices.owner_id` 表示唯一归属，`thresholds.device_id` 表示设备专属阈值（`NULL` 为遗留全局默认）。`utils/security.py` 提供设备访问判定与可访问设备列表，各蓝图在查询前统一校验/限定范围；前端在无设备与设备档案页提供绑定/解绑入口，并在阈值请求中携带当前 `device_id`。

**Tech Stack:** Flask 3 / Flask-SQLAlchemy / MySQL、原生 ES Module 前端、ESP32 Arduino。

**Spec:** `docs/superpowers/specs/2026-12-24-account-device-binding-design.md`

## Global Constraints

- 不新增依赖；不引入测试框架（验证脚本放 git-ignored 的 `.superpowers/sdd/2026-12-24-account-device-binding/`）。
- 登录/注册流程、token 机制、全局守卫与 CORS 规则不变；所有业务接口仍需有效 `X-Auth-Token`，`X-Admin-Token` 只对已登录用户提升为管理员。
- 管理员判定统一用 `is_admin_request()`；管理员可访问全部设备（含未绑定），普通用户仅访问 `owner_id == current_user().id` 的设备。
- 设备列表只来自 `devices` 表，不拼接只在 `sensor_data` 出现的孤儿 `device_id`。
- 绑定要求设备已存在；重复/冲突返回 409，未知设备 404，越权 403。
- 解绑只清空 `owner_id`，不删除历史数据。
- 阈值解析优先级：设备专属最新 → 遗留全局最新（`device_id IS NULL`）→ 无。
- 中文提示文案与响应结构沿用现有风格；除用户明确要求外不执行 `git commit`。

## Review Focus

1. 未携带 `X-Auth-Token` 但携带有效 `X-Admin-Token` 的业务请求仍返回 401（令牌不能单独认证）。
2. 普通用户未传 `device_id` 调用实时/历史/汇总/状态/告警/报表时只能得到自己设备的记录；无设备时返回 404 或空结果，不泄漏他人数据。
3. 仅在 `sensor_data` 出现的孤儿 `device_id` 不出现在设备列表，访问其状态/实时/历史等返回 404。
4. 绑定冲突与并发的状态码：设备不存在 404；已绑定当前账号/他人账号 409；解绑未绑定设备 409；越权解绑/控制/改阈值 403。
5. 遗留全局阈值回退：已有 `device_id IS NULL` 阈值对未单独设置的设备生效；设备 A 更新阈值不影响设备 B；设备 A 上传响应与告警使用 A 的阈值。
6. 前端阈值读取/保存与园区页阈值请求都携带当前选中设备的 `device_id`；无选中设备时保存被阻止。

---

### Task 1: 数据模型、迁移与查询/序列化基础

**Files:**
- Create: `database/migrations/v1.0.3.sql`
- Modify: `backend/models/device.py`
- Modify: `backend/models/threshold.py`
- Modify: `backend/utils/queries.py`
- Modify: `backend/utils/reports.py`
- Modify: `backend/utils/serializers.py`

**Interfaces:**
- Produces:
  - `Device.owner_id: int | None`；`Threshold.device_id: str | None`
  - `get_latest_threshold(device_id: str | None = None) -> Threshold | None`（设备专属 → 遗留全局 → None；无 `device_id` 时只查遗留全局）
  - `build_sensor_query(device_id: str | None = None, device_ids: list[str] | None = None)`（`device_ids is None` 不过滤；列表时 `SensorData.device_id.in_(device_ids)`）
  - `build_history_rows(device_id=None, hours=None, start_time=None, end_time=None, granularity="raw", limit=200, device_ids=None)`
  - `get_sensor_summary(device_id=None, hours=None, start_time=None, end_time=None, device_ids=None)`
  - `build_report(device_id=None, granularity="day", start_time=None, end_time=None, device_ids=None)`（`device_id` 优先，否则 `device_ids is not None` 时对 `SensorData` 和 `AlertEvent` 同时 `in_` 过滤）
  - `serialize_device(device, sample_count=0, last_upload_time=None, owner_username=None)` 返回增加 `owner_id`、`owner_username`
  - `serialize_threshold(threshold)` 返回增加 `device_id`

- [ ] **Step 1: 写迁移脚本并更新模型**

`database/migrations/v1.0.3.sql` 内容按设计文档 4.2；`Device` 增加 `owner_id = db.Column(db.Integer, nullable=True, index=True)`，`Threshold` 增加 `device_id = db.Column(db.String(50), nullable=True, index=True)`。

- [ ] **Step 2: 实现查询与序列化接口**

按 Interfaces 修改 `queries.py`、`reports.py`、`serializers.py`。注意 `build_history_rows` 中 auto 粒度的 `bounds` 查询和 bucket 聚合都必须基于带 `device_ids` 过滤后的 `base_query`；`get_sensor_summary` 的所有子查询同样基于过滤后的 `base_query`。

- [ ] **Step 3: 应用本地数据库迁移**

用本地 MySQL 执行 `database/migrations/v1.0.3.sql`（先确认两列/两索引不存在；执行一次即可）。验证 `Device.query.first().owner_id` 与 `Threshold.query.first().device_id` 可读取。

- [ ] **Step 4: 验证**

运行 `python -m py_compile backend/models/device.py backend/models/threshold.py backend/utils/queries.py backend/utils/reports.py backend/utils/serializers.py`，并用临时 Python 脚本断言 `get_latest_threshold(device_id)` 的回退链与 `device_ids` 过滤结果。

---

### Task 2: 权限辅助与设备绑定/列表/状态/档案接口

**Files:**
- Modify: `backend/utils/security.py`
- Modify: `backend/blueprints/device.py`
- Modify: `backend/blueprints/auth.py`（无需改动，除非 `/auth/me` 需要补充字段；当前已有 `is_admin`）

**Interfaces:**
- Consumes: Task 1 的模型、`get_latest_threshold(device_id)`、`serialize_device(..., owner_username=...)`。
- Produces:
  - `can_access_device(device) -> bool`
  - `require_device_access(device) -> tuple | None`（无登录 401；`device is None` 404 `设备不存在`；越权 403 `无权访问该设备`）
  - `accessible_device_ids() -> list[str] | None`（管理员 `None`；普通用户所属设备 ID 列表，可为 `[]`）
  - `POST /api/devices/bind`、`POST /api/devices/<device_id>/unbind`
  - `GET /api/devices` 按账号过滤并返回 `owner_id`/`owner_username`；`PUT /api/devices/<id>` 改为所属或管理员；`GET /api/device/status` 按可访问设备解析并使用该设备阈值。

- [ ] **Step 1: 实现 security 辅助函数**

在 `utils/security.py` 增加 `Device` 导入及上述三个函数；管理员判定用 `is_admin_request()`，普通用户用 `current_user()`。

- [ ] **Step 2: 重写设备蓝图**

按设计文档 5.2/5.3 修改 `device.py`：
- `GET /devices` 只查询 `Device`，普通用户加 `Device.owner_id == current_user().id` 过滤；查询用户映射得到 `owner_username`；保留按最后上传时间排序；删除 sensor-only 兜底拼接逻辑。
- `PUT /devices/<device_id>` 先取设备并 `require_device_access`，不存在 404；不再调用 `get_or_create_device`。
- 新增 `POST /devices/bind` 与 `POST /devices/<device_id>/unbind`（消息与状态码按设计文档 5.2，绑定用 `with_for_update()`）。
- `GET /device/status`：指定 `device_id` 时校验存在与权限；缺省时只在可访问设备中取最新样本（普通用户用 `accessible_device_ids()`，空列表或 admin `None` 处理清晰）；阈值改用 `get_latest_threshold(latest_data.device_id)`；返回设备补 `owner_username`。

- [ ] **Step 3: 验证**

`python -m py_compile`；临时测试脚本断言：普通用户列表不含他人设备、绑定/冲突/未知/解绑状态码、管理员列表含全部、状态接口权限与设备阈值。

---

### Task 3: 数据/告警/报表/控制接口按账号隔离

**Files:**
- Modify: `backend/blueprints/data.py`
- Modify: `backend/blueprints/alert.py`
- Modify: `backend/blueprints/report.py`
- Modify: `backend/blueprints/control.py`

**Interfaces:**
- Consumes: Task 1 的 `device_ids` 参数、`get_latest_threshold(device_id)`；Task 2 的 `require_device_access`、`accessible_device_ids`。
- Produces: 所有列出的接口按访问范围过滤或拒绝；`POST /api/device/control` 改为所属用户或管理员。

- [ ] **Step 1: 修改 `data.py`**

为 `/realtime`、`/history`、`/summary` 抽出统一作用域处理：传 `device_id` → `get_device_record` + `require_device_access`；未传 → 取 `accessible_device_ids()` 传给查询的 `device_ids`（管理员 `None` 不过滤）。`/realtime` 的阈值和 `meta.alerts` 改用 `get_latest_threshold(latest_data.device_id)`。

- [ ] **Step 2: 修改 `alert.py`、`report.py`、`control.py`**

- `alert.py`：指定 `device_id` 时校验权限；未指定时普通用户加 `AlertEvent.device_id.in_(accessible_device_ids() or [])`。
- `report.py`：指定 `device_id` 时校验权限；未指定时传 `device_ids=accessible_device_ids()` 给 `build_report`（注意普通用户空列表应返回空 `rows`，管理员 `None` 不过滤）。
- `control.py`：移除 `require_admin()`，改用设备存在检查 + `require_device_access(device)`，其余指令校验与离线 409 保持不变。

- [ ] **Step 3: 验证**

临时测试脚本断言 A/B 账号与管理员的列表、未指定 `device_id` 的聚合范围、告警隔离、跨账号控制 403、管理员可控制任意设备。`python -m py_compile`。

---

### Task 4: 阈值按设备与上传路径

**Files:**
- Modify: `backend/blueprints/threshold.py`
- Modify: `backend/blueprints/upload.py`

**Interfaces:**
- Consumes: Task 1 的 `get_latest_threshold(device_id)`、`serialize_threshold` 的 `device_id`；Task 2 的 `require_device_access`。
- Produces:
  - `GET /api/threshold/get?device_id=`：设备阈值（登录用户需权限；无登录上下文设备调用直接按其设备读取）；无 `device_id` 返回遗留全局阈值。
  - `GET /api/threshold/history?device_id=`：返回该设备阈值历史；无 `device_id` 返回遗留全局历史。
  - `POST /api/threshold/update`：`device_id` 必填且需访问权限，新增记录带 `device_id`，不再用 `require_admin()`。
  - `POST /api/esp32/upload`：`get_latest_threshold(data["device_id"])` 用于响应 `current_threshold` 与告警。

- [ ] **Step 1: 修改阈值蓝图**

实现 `get_threshold`、`get_threshold_history`、`update_threshold` 的 `device_id` 逻辑与权限校验；`required_fields` 增加 `device_id`；设备不存在 404，越权 403；确认所有比例为 0–100、`min < max` 校验不变。

- [ ] **Step 2: 修改上传蓝图**

`latest_threshold = get_latest_threshold(data["device_id"])`，确保响应序列化与 `build_alerts` 都使用该值。

- [ ] **Step 3: 验证**

临时脚本断言：设备 A 更新阈值后，A 的 `get` 返回新阈值，设备 B 仍返回遗留全局阈值；A 的 upload 响应阈值与告警按 A 阈值；B 修改 A 阈值 403；无 `device_id` 更新 400；旧固件 `threshold/get?device_id=` 无登录但设备密钥通过时可用。

---

### Task 5: 前端绑定/解绑与阈值按设备

**Files:**
- Modify: `frontend/pages/main.html`
- Modify: `frontend/pages/config.html`
- Modify: `frontend/js/dashboard.js`
- Modify: `frontend/js/app.js`
- Modify: `frontend/js/park.js`
- Modify: `frontend/css/style.css`（如需最小绑定面板样式）

**Interfaces:**
- Consumes: 后端 `POST /api/devices/bind`、`POST /api/devices/<id>/unbind`、`GET /api/devices` 的 `owner_username`、阈值接口 `device_id` 参数。
- Produces: 主区域无设备时绑定面板；设备档案页绑定/解绑与所属账号显示；设备下拉限定可访问设备；阈值读写携带 `device_id`；园区页阈值请求带 `device_id`。

- [ ] **Step 1: 页面结构**

`main.html` 增加 `#bind-device-panel`（`#bind-device-id`、`#bind-device-btn`）；`config.html` 设备档案区增加所属账号显示节点、`#device-bind-id`、`#device-bind-btn`、`#device-unbind-btn`。样式复用现有 `.panel`/`.field`/`.btn`，必要时补充最小样式。

- [ ] **Step 2: dashboard.js / app.js 逻辑**

- 导出 `bindDevice(deviceId)`、`unbindDevice()`，调用 `apiSend`；成功后 `await loadDevices()`、选中新设备、`refreshDashboard()`、toast；错误 toast 展示后端消息。
- `app.js` 的 `bindContentEvents()` 为三个按钮绑定事件（输入框为空时提示）；解绑前 `window.confirm` 确认。
- `renderDeviceSelect()` 保留现有逻辑（列表已由后端按账号过滤）；`renderDeviceProfile()` 显示所属账号并更新 `#device-unbind-btn` 的显示/禁用状态（无选中设备或设备未绑定则禁用/隐藏）。
- 无设备时显示 `#bind-device-panel`；有设备时隐藏。
- `refreshDashboard()` 的 `/threshold/get`、`/threshold/history` 参数增加 `device_id: state.selectedDeviceId`；`updateThreshold()` 先检查 `state.selectedDeviceId` 并在 payload 中带 `device_id`。
- `loadDevices()` 后同步绑定面板与解绑按钮状态。

- [ ] **Step 3: park.js**

`fetchData("/threshold/get")` 改为 `fetchData("/threshold/get", { device_id: deviceId })`（在设备 ID 确定后调用）。

- [ ] **Step 4: 验证**

`node --check` 各 JS；临时 Node/静态检查脚本断言 `dashboard.js` 阈值请求包含 `device_id`、`park.js` 带 `device_id`、页面与事件节点存在；启动后端与前端的 HTTP 接口联调确认绑定/解绑/阈值接口返回预期。

---

### Task 6: 旧固件与文档

**Files:**
- Modify: `hardware/nzxl/nzxl.ino`
- Modify: `README.md`
- Modify: `AGENTS.md`

**Interfaces:**
- Consumes: Task 2–4 的接口行为。
- Produces: 旧固件启动阈值同步带 `device_id`；文档说明归属、绑定/解绑、管理员、阈值按设备与迁移步骤。

- [ ] **Step 1: 旧固件阈值 URL**

在 `nzxl.ino` 定义阈值 URL 时拼接 `"?device_id=" + deviceId`（保持上传/指令 URL 不变）。

- [ ] **Step 2: 文档同步**

README：数据库准备步骤补充 `v1.0.3.sql`；登录与注册/鉴权规则补充设备归属、绑定/解绑、管理员全量权限；阈值说明改为按设备；`AGENTS.md` 更新模型字段、权限辅助、接口列表与前端绑定交互要点。

- [ ] **Step 3: 检查**

`grep` 确认文档无旧“全局阈值/所有登录用户可见全部设备”的过时描述；`grep` 确认 nzxl 阈值 URL 含 `device_id`。

---

### Task 7: 端到端验证与独立评审

**Files:** 无新增业务文件（临时验证脚本放 `.superpowers/sdd/2026-12-24-account-device-binding/`）。

- [ ] **Step 1: 后端与 HTTP 验证**

使用 Flask test_client 或真实服务 + 临时账号/设备数据（验证后清理）：覆盖 Review Focus 1–5 的所有断言，以及旧固件 `threshold/get` 兼容、管理员令牌不能单独认证、孤儿设备不可访问。

- [ ] **Step 2: 前端检查**

Node/静态检查覆盖 Review Focus 6 与页面绑定节点、事件绑定；如浏览器工具可用则启动页面手工验证绑定流程，否则在总结中明确说明。

- [ ] **Step 3: 独立评审**

按 `superpowers:requesting-code-review` 派发独立评审者检查整份未提交 diff，对 Critical/Important 做一轮修复与全量回归，记录结果。
