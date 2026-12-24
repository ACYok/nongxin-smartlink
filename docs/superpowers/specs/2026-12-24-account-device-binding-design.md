# 账号-设备绑定设计（方案 A：设备归属 + 每设备独立阈值）

> 日期：2026-12-24
> 状态：待评审
> 范围：设备归属与绑定/解绑、接口按账号隔离、管理员跨账号管理、阈值改为按设备独立

## 1. 背景与目标

当前 `users` 与 `devices` 之间没有关联，任何已登录账号都能查看和操作全部设备；`thresholds` 也是全局唯一一套。本次改造目标：

- 一个账号可绑定多台设备；一台设备最多只能绑定一个账号。
- 用户在控制台输入设备 ID 即可绑定；已绑定其他账号的设备拒绝绑定。
- 普通用户只能看到和操作自己绑定的设备（实时数据、历史趋势、告警、报表、控制、设备档案、阈值）。
- 普通用户可解绑自己的设备，解绑后设备回到未绑定状态，其他账号可再次绑定。
- 管理员（`ADMIN_USERNAMES` 或携带有效 `X-Admin-Token` 的请求）可查看全部设备（含未绑定），并对其执行查看、控制、修改档案、修改阈值和解绑。
- 阈值（含变更历史）改为按设备独立，避免一个用户修改阈值影响其他账号设备。
- 登录/注册流程本身不变：仍为注册后登录，登录后能看到的设备范围由账号归属决定。

## 2. 非目标

- 不做设备共享（多账号同时访问同一设备）、绑定历史审计表（方案 C）。
- 不做二维码扫码配对、独立配对码校验或“设备未上线前预绑定”。
- 不做解绑后的数据清理或换绑后的数据归属拆分；历史数据继续按 `device_id` 保留。
- 不实现 `devices.enabled` 的实际拦截语义、设备删除、用户删除/管理界面。
- 不改登录页交互、token 机制、CORS 与设备密钥规则。

## 3. 关键决策

1. **绑定方式**：已登录用户在页面输入 `device_id`；设备必须已存在于 `devices` 表（至少上报过一次），否则返回 404，避免输错 ID 产生无主占位设备。
2. **解绑数据**：解绑只清空 `devices.owner_id`，不删除设备、指令、告警、传感器历史；之后绑定该设备的账号能看到该设备已有历史数据（包括之前绑定账号期间产生的）。
3. **普通用户写权限**：此前写操作（设备控制、设备档案、阈值更新）仅管理员可做；改为“设备所属账号或管理员”均可操作。绑定接口对所有已登录用户开放。
4. **管理员判定**：复用 `utils/security.py` 的 `is_admin_request()`（登录用户名在 `ADMIN_USERNAMES`，或 `X-Admin-Token` 匹配 `ADMIN_TOKEN`）。前端 GET 请求不附带管理员令牌，因此控制台“查看全部设备”以 `ADMIN_USERNAMES` 用户名为准；仅靠管理员令牌的请求能跨设备操作接口。
5. **并发绑定**：绑定使用事务内行锁（`with_for_update()`）重新检查 `owner_id` 为空后再写入，避免两个账号同时绑定成功。
6. **未绑定设备**：仍允许照常上报与轮询指令（便于先通电再绑定）；数据入库，但普通用户不可见，管理员可见。管理员也可控制未绑定设备；对未绑定设备调用解绑返回 409。
7. **管理员令牌不能单独认证**：所有业务接口仍必须携带有效登录 token（`X-Auth-Token`）；`X-Admin-Token` 只对已登录用户做权限提升，全局守卫与 token 机制不变。
8. **设备列表只来自 `devices` 表**：不再拼接“只在 `sensor_data` 中出现、无 `devices` 记录”的历史孤儿 `device_id`（正常上传会自动建档）；访问类接口要求 `Device` 记录存在，不存在返回 404。

## 4. 数据模型与迁移

### 4.1 表结构

- `devices` 增加 `owner_id INT NULL`，索引 `ix_devices_owner_id`。为空表示未绑定；值为 `users.id`。
- `thresholds` 增加 `device_id VARCHAR(50) NULL`，索引 `ix_thresholds_device_id`。为空表示历史遗留的全局阈值行。
- 不新增表、不改动现有列。

### 4.2 迁移与模型

- 新增 `database/migrations/v1.0.3.sql`：

```sql
ALTER TABLE `devices` ADD COLUMN `owner_id` INT NULL DEFAULT NULL;
ALTER TABLE `thresholds` ADD COLUMN `device_id` VARCHAR(50) NULL DEFAULT NULL;
CREATE INDEX `ix_devices_owner_id` ON `devices` (`owner_id`);
CREATE INDEX `ix_thresholds_device_id` ON `thresholds` (`device_id`);
```

- `backend/models/device.py` 增加 `owner_id = db.Column(db.Integer, nullable=True, index=True)`。
- `backend/models/threshold.py` 增加 `device_id = db.Column(db.String(50), nullable=True, index=True)`。
- `database/agri_iot.sql` 快照不改（`thresholds` 示例插入未写列名，直接加列会破坏导入）；README 数据库准备步骤补充“导入快照后执行 migrations/v1.0.3.sql”。
- 已有阈值行迁移后 `device_id` 为 `NULL`，作为遗留全局默认阈值使用（见 5.4）。

## 5. 后端设计

### 5.1 权限辅助（`backend/utils/security.py`）

新增：

- `can_access_device(device) -> bool`：`is_admin_request()` 为真，或 `current_user()` 存在且 `device.owner_id == current_user().id`。
- `require_device_access(device) -> tuple | None`：无当前用户返回 401；设备不存在（`device is None`）返回 404 `设备不存在`；`can_access_device` 为假返回 403 `{"status":"error","msg":"无权访问该设备"}`；通过返回 `None`。
- `accessible_device_ids() -> list[str] | None`：管理员返回 `None`（表示不过滤）；普通用户返回 `[d.device_id for d in Device.query.filter_by(owner_id=user.id)]`，可能为空列表。

所有设备相关接口在拿到 `device` 后调用 `require_device_access`；未指定 `device_id` 的列表类查询用 `accessible_device_ids()` 限定范围（空列表时返回空结果/404）。

### 5.2 新增接口

**`POST /api/devices/bind`**（需登录）

- 请求体：`{"device_id": "Agri_IoT_002"}`。
- 校验：JSON、`device_id` 非空，否则 400 `缺少 device_id`。
- 流程：在事务中用 `Device.query.with_for_update().filter_by(device_id=...).first()` 取设备：
  - 不存在 → 404 `设备不存在，请先让设备通电联网并上报数据`；
  - `owner_id` 非空且等于当前用户 → 409 `该设备已绑定到当前账号`；
  - `owner_id` 非空且是其他账号 → 409 `该设备已被其他账号绑定`；
  - 为空 → 设置 `owner_id = current_user().id`、`updated_at = now`，提交。
- 成功：200 `{"status":"success","msg":"设备绑定成功","data": <serialize_device>}`（含 `owner_id`、`owner_username`，`sample_count` 与 `last_upload_time` 按该设备统计）。

**`POST /api/devices/<device_id>/unbind`**（需登录）

- 不存在设备 → 404 `设备不存在`；`require_device_access` 不通过 → 403。
- `owner_id` 为空 → 409 `设备当前未绑定`。
- 否则清空 `owner_id`、更新 `updated_at`，提交；成功 200 `{"status":"success","msg":"设备已解绑","data": <serialize_device>}`。

### 5.3 现有接口调整

| 接口 | 调整 |
| --- | --- |
| `GET /api/devices` | 普通用户只返回 `owner_id == 当前用户` 的设备；管理员返回全部（含未绑定）。只从 `devices` 表取数，移除原先把仅在 `sensor_data` 中出现的 `device_id` 拼接为虚拟设备的兜底逻辑。返回项增加 `owner_id`、`owner_username`。 |
| `PUT /api/devices/<device_id>` | 不再管理员专属：设备必须存在（404），调用 `require_device_access`（所属用户或管理员可改档案）；不再对未知设备 `get_or_create_device`。 |
| `GET /api/device/status` | `device_id` 缺省时在可访问设备中选最新样本；指定时校验存在与权限。阈值取该设备的有效阈值；返回设备含 `owner_id`/`owner_username`。 |
| `GET /api/data/realtime` | 指定 `device_id` 时校验存在与权限；缺省时只在可访问设备中取最新样本。报警即时计算使用该设备的有效阈值。 |
| `GET /api/data/history`、`/api/data/summary` | 同上作用域；`utils/queries.py` 的 `build_sensor_query` / `build_history_rows` / `get_sensor_summary` 增加可选 `device_ids` 参数用于 `IN` 过滤。 |
| `GET /api/alerts` | 指定 `device_id` 时校验权限；缺省时普通用户只查可访问设备的告警，管理员查全部。前端全局告警轮询无需改请求参数即可自动按账号隔离。 |
| `GET /api/report/summary` | 指定 `device_id` 时校验权限；缺省时普通用户限定可访问设备。`build_report` 增加可选 `device_ids` 参数，同时过滤传感器与告警查询。 |
| `POST /api/device/control` | 由 `require_admin()` 改为“已登录 + 设备存在 + `require_device_access`”，普通用户可控制自己的在线设备；其余校验（指令白名单、离线 409、旧设备手动模式）不变。 |
| `GET /api/threshold/get` | 接受可选 `device_id`：指定时取该设备有效阈值（登录用户需通过权限校验；无登录上下文但通过设备密钥/设备接口的调用视为设备自身读取，直接返回该设备阈值）；未指定时返回遗留全局阈值（`device_id IS NULL`）。 |
| `GET /api/threshold/history` | 接受可选 `device_id`：指定时校验权限并只返回该设备的阈值历史；未指定时返回遗留全局阈值历史。 |
| `POST /api/threshold/update` | 必填字段增加 `device_id`；校验设备存在且 `require_device_access`（所属用户或管理员可改）；新增记录写入 `device_id`；其余字段校验不变。 |
| `POST /api/esp32/upload` | 阈值同步改为 `get_latest_threshold(device_id)`；返回的 `current_threshold`、告警生成均基于该设备阈值。未绑定设备照常入库与生成告警。 |
| `GET /api/esp32/commands` | 不变（设备接口，按 `device_id` 领取指令）。 |

### 5.4 阈值解析规则（`utils/queries.py`）

`get_latest_threshold(device_id=None)`：

- 传入 `device_id`：优先取 `Threshold.device_id == device_id` 中 `id` 最大的一行；没有则回退到遗留全局行（`Threshold.device_id IS NULL` 中 `id` 最大的一行）；仍没有返回 `None`。
- 未传 `device_id`：只取遗留全局行（`device_id IS NULL` 的最新一条）。
- `serialize_threshold` 增加 `"device_id": threshold.device_id`。

设备上传、设备状态、实时接口告警、阈值读取全部使用上述解析结果。

## 6. 前端设计

- **登录/注册页不变**：注册成功或登录成功后进入 `main.html`。
- **绑定入口**：
  - `frontend/pages/main.html` 增加绑定面板 `#bind-device-panel`（输入 `#bind-device-id`、按钮 `#bind-device-btn`），在 `state.devices` 为空时显示；绑定成功后刷新设备列表并自动选中新绑定设备。
  - `frontend/pages/config.html` 设备档案页增加“设备绑定”区：显示当前所属账号（`serialize_device.owner_username` 或“未绑定”）、输入设备 ID 的 `#device-bind-id` + `#device-bind-btn`，以及解绑按钮 `#device-unbind-btn`（仅选中设备已绑定时可用；管理员可解绑任意已绑定设备）。
  - `dashboard.js` 导出 `bindDevice(deviceId)`、`unbindDevice()`，调用 `POST /api/devices/bind`、`POST /api/devices/<id>/unbind`，成功后 `loadDevices()` 并刷新；`app.js` 的 `bindContentEvents()` 绑定三个按钮；`renderDeviceProfile()` 展示所属账号并同步解绑按钮状态。
- **设备下拉框**：只展示后端返回的可访问设备（普通用户自己的设备，管理员全部设备）。
- **阈值按设备**：
  - `dashboard.js` 的 `refreshDashboard()` 请求 `/threshold/get`、`/threshold/history` 时带 `device_id: state.selectedDeviceId`。
  - `updateThreshold()` 提交内容增加 `device_id: state.selectedDeviceId`；未选中设备时提示“请先绑定并选择设备”。
  - 切换顶栏设备时沿用现有 `refreshDashboard()`，阈值表单与阈值历史随选中设备刷新。
  - `park.js` 调用 `/threshold/get` 时带上所选 `deviceId`。
- **告警/报表/趋势/三维页**：无需新增请求参数；已有 `device_id` 参数按现有方式传递，权限由后端校验；全局告警轮询由后端按账号过滤。
- **空状态**：普通用户无绑定设备时设备下拉框显示“暂无设备”，主区域显示绑定面板，各查询接口返回空/404 时沿用现有空状态与提示。

## 7. 兼容性与部署

- 已有设备升级后均为未绑定，管理员可见；普通用户输入设备 ID 绑定后生效。
- 已有阈值记录保持 `device_id = NULL`，作为所有未单独设置阈值设备的默认值；任一设备首次保存阈值后生成该设备专属记录。
- 旧设备固件 `hardware/nzxl/nzxl.ino` 的启动阈值同步 URL 增加 `?device_id=<deviceId>`（仅此一处小改，不强制重新烧录：设备每次上传响应仍会同步其阈值）。
- 全新部署：`db.create_all()` 会直接创建含新列的模型；历史快照用户需在导入 `database/agri_iot.sql` 后执行 `database/migrations/v1.0.3.sql`。
- 普通用户此前无法调用写接口，现按归属放行；管理员令牌接口保持兼容。

## 8. 验证计划

- 迁移：在本地 MySQL 执行 `v1.0.3.sql` 后，现有设备与阈值数据完整可读；重复执行会因列已存在报错（沿用现有迁移约定）。
- 归属与权限矩阵（双账号 + 管理员）：
  - A 绑定设备成功；B 的设备列表看不到该设备；B 调用状态/实时/历史/汇总/告警/报表/控制/阈值更新/档案修改/解绑 → 403。
  - B 绑定已被 A 绑定的设备 → 409；绑定不存在设备 → 404；A 重复绑定 → 409。
  - A 解绑成功，之后 B 可绑定；管理员可查看所有设备列表、控制/修改任意设备、解绑任意设备；未绑定设备管理员可见但解绑返回 409。
  - 普通用户未指定 `device_id` 调用实时/历史/汇总/告警/报表时，只包含自己设备的记录。
- 阈值隔离：A 为设备 1 设置阈值后，设备 2 仍读取遗留全局阈值；设备 1 上传响应与告警使用新阈值；阈值历史按设备区分。
- 前端：无设备时显示绑定面板；输入设备 ID 绑定后出现设备并可查看/控制；解绑后设备消失；阈值保存携带 `device_id`；管理员的设备下拉包含全部设备。
- 文档：README / AGENTS 同步归属规则、新接口、迁移步骤。
