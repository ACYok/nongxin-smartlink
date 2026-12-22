# 智能种植箱三维视图 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 新增独立的「种植箱区域」页面，展示敞口种植箱与小型植株的 Three.js 三维场景，并支持点击补光灯 / 风扇 / 水泵弹出面板下发真实控制指令。

**Architecture:** 新增 `pages/box.html` + `js/box.js`，由 `app.js` 静态导入并在局部导航时初始化/销毁；数据不自己轮询，复用 `dashboard.js` 的全局刷新循环，通过 `state.js` 新增的共享字段和 `agri:dashboard-updated` 事件驱动画面与浮层；Three.js 0.137 懒加载逻辑抽到 `js/three-loader.js` 供园区页和新页面共用。园区页场景内容保持不变。

**Tech Stack:** 原生 HTML / CSS / ES Module、Three.js 0.137.0 + OrbitControls（CDN）、现有 Flask REST API，无构建系统、无测试框架。

**Spec:** `docs/superpowers/specs/2026-12-21-growbox-view-design.md`

## Global Constraints

- 无测试套件、无 linter、无 CI；每个任务的验证用 `node --input-type=module --check < <file>` 做语法检查，并在浏览器手动验证（与设计文档第 7 节一致）。
- 不改 `frontend/pages/park.html`、`frontend/js/park.js` 的场景内容；不改后端、数据库、硬件固件。
- 脚本全部为原生 ES Module；页面通过侧栏局部导航加载，只替换 `.view-section`，因此新页面样式必须写在 `frontend/css/style.css`，脚本由 `app.js` 静态导入。
- 新设备判定沿用主区域逻辑：`Boolean(device && (device.led_mode || device.fan_mode || device.pump_mode))`。
- 越限以服务端告警列表 `state.alerts` 为准，不自行按阈值重算；`co2_ppm` 可为 `null`，空值显示 `--` 且不算越限。
- 离线包括设备离线与后端中断（`state.connection !== "online"`）：场景整体变暗并标注「显示最后上报状态」，补光灯保持最后亮度，风扇与水泵停止动效（冻结），指标卡 `--`，控制面板全部禁用。
- 控制指令复用 `dashboard.js` 导出的 `sendCommand(command, params)`，不新增请求逻辑；不做乐观更新，等待设备回传状态。

## Review Focus

- **离线/后端中断时的陈旧状态**：`state.device` 仍保留最后一次执行器值，场景与面板必须依 `state.connection` 冻结并禁用操作，而不是继续旋转/喷雾或发送请求。
- **Three.js 尚未加载完成就切走页面**：异步 `ensureThree()` 返回时目标容器已不在文档中，不得挂载 canvas、残留 rAF 或重复监听。
- **控制面板打开时切换设备（新 ↔ 旧）**：面板要关闭并重绘场景，旧设备不能显示或点中风扇/水泵，新设备面板与旧设备面板的指令语义不能混用。
- **缺失或空指标**：首次上报前、`co2_ppm = null`、离线时，指标卡显示 `--`，不出现 `NaN`，不把缺值当越限，土壤用中性色。
- **CDN 加载失败**：Three.js 脚本全部加载失败时画布区显示「三维组件加载失败，请检查网络后重试」，不能留空白画布或抛未捕获异常。

---

### Task 1: 抽取 Three.js 懒加载模块

**Files:**
- Create: `frontend/js/three-loader.js`
- Modify: `frontend/js/app.js:102-173`

**Interfaces:**
- Consumes: 现有 `app.js` 中的 CDN 地址与脚本注入逻辑（行为保持不变）。
- Produces: `frontend/js/three-loader.js` 导出 `loadScript(src: string): Promise<void>` 与 `ensureThree(): Promise<void>`。`ensureThree()` 确保 `window.THREE` 与 `window.THREE.OrbitControls` 可用，重复调用共享同一个 Promise，失败后清空缓存以便重试。

- [ ] **Step 1: 新建 `frontend/js/three-loader.js`**

  保留现有两个 CDN 列表原值：
  - Three：`https://cdn.jsdelivr.net/npm/three@0.137.0/build/three.min.js`、`https://unpkg.com/three@0.137.0/build/three.min.js`
  - OrbitControls：`https://cdn.jsdelivr.net/npm/three@0.137.0/examples/js/controls/OrbitControls.js`、`https://unpkg.com/three@0.137.0/examples/js/controls/OrbitControls.js`

  `loadScript(src)` 用 `script[data-src="${src}"]` 去重，onerror 时移除节点并 reject。`ensureThree()` 按顺序加载 `window.THREE` 缺失项与 `window.THREE.OrbitControls` 缺失项；模块级 Promise 失败时在 `.catch` 中重置为 `null` 再抛出。

- [ ] **Step 2: 修改 `app.js` 的 `initParkPage()`**

  删除 `THREE_CDN`、`ORBIT_CDN`、`loadFirstAvailable` 和本地 `loadScript`，改为从 `./three-loader.js` 导入 `ensureThree` 与 `loadScript`。加载段变为 `await ensureThree(); if (!window.ParkScene) await loadScript("../js/park.js?v=1");`，其余逻辑不动。

- [ ] **Step 3: 语法检查**

  Run:
  ```bash
  node --input-type=module --check < frontend/js/three-loader.js
  node --input-type=module --check < frontend/js/app.js
  ```
  Expected: 两条命令均退出码 0，无输出。

- [ ] **Step 4: 浏览器回归园区页**

  打开 `http://127.0.0.1:8000/pages/park.html`，确认三维沙盘正常加载、侧栏切换正常、Console 无报错（需要已启动后端与前端静态服务器）。

- [ ] **Step 5: 提交**

  ```bash
  git add frontend/js/three-loader.js frontend/js/app.js
  git commit -m "refactor: 抽取 Three.js 懒加载模块"
  ```

---

### Task 2: 共享实时数据、告警列表与最近指令

**Files:**
- Modify: `frontend/js/state.js:8-39`
- Modify: `frontend/js/dashboard.js:115-181, 234-261, 390-400, 406-412`

**Interfaces:**
- Consumes: 现有 `applyStatus(data)`、`applyRealtime(data, alerts)`、`refreshDashboard()`、`pollCommandStatus()`。
- Produces: `state.realtime: object | null`、`state.alerts: Array<{metric: string}>`、`state.latestCommand: object | null`；文档自定义事件 `agri:dashboard-updated`（在数据/状态更新后合并派发一次）。

- [ ] **Step 1: 扩展 `state.js`**

  在 `device: null,` 附近增加三个初始字段：
  ```js
  realtime: null,
  alerts: [],
  latestCommand: null,
  ```

- [ ] **Step 2: 在 `dashboard.js` 中写入共享状态并派发事件**

  - 增加模块内合并派发函数：用 `queueMicrotask` 去重，同一轮同步调用只派发一次 `document.dispatchEvent(new CustomEvent("agri:dashboard-updated"))`。
  - `applyStatus(data)`：设置 `state.device = data.device || null;` 后增加 `state.latestCommand = data.latest_command || null;`，并调用派发函数。
  - `applyRealtime(data, alerts)`：在 `if (!has("metrics-grid")) return;` 之前写入 `state.realtime = data || null;`、`state.alerts = alerts || [];`，并调用派发函数。
  - `refreshDashboard()` 的三个返回路径（无选中设备、`backend_down` 提前返回、正常结束）都调用派发函数；`pollCommandStatus()` 内的 `applyStatus()` 自动触发。

- [ ] **Step 3: 语法检查**

  Run:
  ```bash
  node --input-type=module --check < frontend/js/state.js
  node --input-type=module --check < frontend/js/dashboard.js
  ```
  Expected: 退出码 0。

- [ ] **Step 4: 浏览器验证主区域未回归**

  打开 `http://127.0.0.1:8000/pages/main.html`，确认指标卡与设备状态仍正常刷新；在 DevTools Console 执行下面代码后等待一次 5 秒刷新，应打印 `updated` 且每次刷新只打印一次：
  ```js
  document.addEventListener("agri:dashboard-updated", () => console.log("updated"));
  ```
  再打开配置区设备页，确认执行器控制状态仍正常显示。

- [ ] **Step 5: 提交**

  ```bash
  git add frontend/js/state.js frontend/js/dashboard.js
  git commit -m "feat: 共享实时数据、告警与最近指令状态"
  ```

---

### Task 3: 新增种植箱页面骨架与侧栏入口

**Files:**
- Create: `frontend/pages/box.html`
- Create: `frontend/js/box.js`
- Modify: `frontend/js/shell.js:93-102`
- Modify: `frontend/js/app.js`（导入、`initPageModules`、`navigateTo`、`resize` 监听）
- Modify: `frontend/css/style.css`（文件末尾追加种植箱基础布局样式）

**Interfaces:**
- Consumes: `state.page === "box"` 约定。
- Produces:
  - `frontend/js/box.js` 导出 `initBoxPage(): void`、`disposeBoxScene(): void`、`resizeBoxScene(): void`。
  - `box.html` 提供固定 DOM id：`view-box`、`box-canvas-wrap`、`box-3d`、`box-hud`、`box-offline-note`、`box-tip`、`box-panel`、`box-metrics`。

- [ ] **Step 1: 新建 `frontend/pages/box.html`**

  结构与 `park.html` 同模板：`<body data-page="box">`，标题「农芯智联 · 种植箱区域」，`style.css?v=24`、`app.js?v=24`。内容区：
  ```html
  <section class="view-section is-active" id="view-box">
      <section class="box-stage reveal">
          <header class="box-head">
              <div>
                  <p class="section-eyebrow">DIGITAL TWIN · 种植箱三维监控</p>
                  <h2>智能种植箱</h2>
              </div>
              <div class="box-legend">
                  <span><i class="legend-dot is-live"></i>在线运行</span>
                  <span><i class="legend-dot is-idle"></i>设备离线</span>
                  <span><i class="legend-dot is-warn"></i>指标越限</span>
              </div>
          </header>
          <div class="box-canvas-wrap" id="box-canvas-wrap">
              <div id="box-3d" class="box-canvas"></div>
              <div class="box-hud" id="box-hud"><span>正在加载三维场景…</span></div>
              <div class="box-offline-note" id="box-offline-note" hidden></div>
              <div class="box-panel" id="box-panel" hidden></div>
              <div class="box-tip" id="box-tip">左键旋转 · 右键拖动平移 · 滚轮缩放 · 点击补光灯 / 风扇 / 水泵控制</div>
          </div>
          <div class="box-metrics" id="box-metrics"></div>
      </section>
  </section>
  ```

- [ ] **Step 2: 新建 `frontend/js/box.js` 占位实现**

  导出三个函数。`initBoxPage()` 在 `#box-3d` 存在时显示 `<p class="box-fallback">正在加载三维场景…</p>`；`disposeBoxScene()` 与 `resizeBoxScene()` 暂时为空函数。

- [ ] **Step 3: 接入导航与页面生命周期**

  - `shell.js`：在「主区域」与「园区区域」之间插入同结构 `<a class="side-nav-item" href="box.html" title="种植箱区域">`，图标用简洁的箱体 + 植物线性 SVG，文字「种植箱区域」。
  - `app.js`：导入 `initBoxPage`、`disposeBoxScene`、`resizeBoxScene`；`initPageModules()` 增加 `if (state.page === "box") initBoxPage();`；`navigateTo()` 替换 DOM 前调用 `disposeBoxScene()`；`window.resize` 监听中调用 `resizeBoxScene()`。

- [ ] **Step 4: 追加基础样式到 `style.css`**

  新增分区注释「种植箱三维视图」。基础类与园区页对齐：`.box-stage { display: grid; gap: 16px; }`、`.box-head` 弹性两端对齐、`.box-head h2` 字号 24px、`.box-legend` 胶囊样式同 `.park-legend`、`.box-canvas-wrap` 相对定位高度 `clamp(440px, 64vh, 660px)` 圆角边框深色背景、`.box-canvas` 绝对铺满且 canvas 宽高 100%、`.box-fallback` 居中提示；`.box-metrics` 五列网格与 `.box-metric` 卡片样式（后续任务复用）。

- [ ] **Step 5: 语法检查与浏览器验证**

  Run:
  ```bash
  node --input-type=module --check < frontend/js/box.js
  node --input-type=module --check < frontend/js/app.js
  node --input-type=module --check < frontend/js/shell.js
  ```
  Expected: 退出码 0。

  浏览器打开控制台，侧栏出现「种植箱区域」；点击后地址变为 `box.html`，显示页头、图例、画布占位与提示，侧栏高亮「种植箱区域」；再点回主区域/园区区域正常。

- [ ] **Step 6: 提交**

  ```bash
  git add frontend/pages/box.html frontend/js/box.js frontend/js/shell.js frontend/js/app.js frontend/css/style.css
  git commit -m "feat: 新增种植箱区域页面入口"
  ```

---

### Task 4: 构建种植箱三维基础场景与生命周期

**Files:**
- Modify: `frontend/js/box.js`
- Modify: `frontend/css/style.css`

**Interfaces:**
- Consumes: `ensureThree()`（Task 1）、`initBoxPage` / `disposeBoxScene` / `resizeBoxScene` 接口（Task 3）。
- Produces: 模块内场景对象，含 `root`、`soilMat`、`plants`、`lamp`（`barMat`、`light`、`hit`）、`fan`（`group`、`blades`、`bladeMat`、`hit`）、`pump`（`group`、`droplets`、`dropletAttrs`、`hit`）、`statusLight`、`hitTargets`；模块级 `renderer`、`scene`、`camera`、`controls`、`clock`、`rafId`、`resizeObserver`、`mountToken`、`panelOpenActuator`、`panelAnchor`。

- [ ] **Step 1: 实现 `initBoxPage()` 挂载流程与销毁**

  - 维护递增的 `mountToken`；`ensureThree()` 完成后若 token 已变化或 `#box-3d` 不在文档中则直接返回。
  - 加载失败或 `window.THREE` 不可用时，在 `#box-3d` 显示 `<p class="box-fallback">三维组件加载失败，请检查网络后重试</p>`。
  - `disposeBoxScene()`：递增 token、取消 rAF、清除自动环绕定时器、断开 `ResizeObserver`、移除 pointer/keydown/自定义事件监听、遍历释放 geometry/material/texture、调用 `renderer.dispose()` 并移除 canvas、重置模块状态与面板。

- [ ] **Step 2: 创建渲染器、相机、控制器与灯光**

  - `WebGLRenderer({ antialias: true })`，`pixelRatio = Math.min(devicePixelRatio, 2)`，开启阴影 `PCFSoftShadowMap`，`outputEncoding = THREE.sRGBEncoding`，`toneMapping = THREE.ACESFilmicToneMapping`，`toneMappingExposure = 1.1`。
  - 场景背景 `0x070d0a`，可加轻雾；相机 `PerspectiveCamera(42, 1, 0.1, 120)`，初始位置约 `(7.5, 5.5, 8.5)`。
  - `OrbitControls`：`enableDamping = true`、`dampingFactor = 0.08`、`target = (0, 1.1, 0)`、`minDistance = 5`、`maxDistance = 24`、`maxPolarAngle = Math.PI / 2.05`、`enablePan = true`、`screenSpacePanning = true`、`rotateSpeed = 0.55`；`autoRotate = true`、`autoRotateSpeed = 0.55`。`start` 事件暂停自动环绕并清定时器，`end` 事件 7000ms 后恢复。不绑定 WASD。
  - 半球光 + 带阴影主方向光 + 冷色轮廓光；地面为箱体下的一小块暗色承托面/圆环柔光，不建道路、树、池塘。

- [ ] **Step 3: 建模敞口种植箱、植株与三路执行器**

  - **箱体**：底座约 `5.2 × 0.18 × 3.0`；四面箱壁围成约 `4.8 × 2.6 × 1.4` 的敞口箱（壁厚约 0.14），哑光材质；土面为约 `4.55 × 0.12 × 2.35` 的扁平盒体，略低于箱沿，材质保存为 `soilMat`。
  - **植株**：5 株小型植物分两行种在土面上，每株若干片低多边形叶片 + 细茎；每株记录初始相位用于摇曳。
  - **补光灯**：两根细支架从箱后沿升到约 y=2.8，横置灯条约 `3.2 × 0.12 × 0.4`；保存自发光材质 `barMat`，配一盏照向土面的 `PointLight`（或 `SpotLight`），两者都存入 `lamp`。
  - **风扇**：安装在箱内侧壁（约 x=+2.05, y=1.35, z=0）的小型方框风扇，含外框、网罩、叶片组 `blades` 与叶片材质 `bladeMat`。
  - **水泵**：位于箱体前侧下角的小型泵体，细管沿箱壁升到土面上方小喷头；配 `THREE.Points` 水滴粒子，常量 `DROPLET_COUNT = 48`，保存位置数组、下落速度/相位与可见数量控制所需属性。
  - **状态灯**：箱体前沿或底座上的小发光条/LED，保存材质为 `statusLight`。
  - **点击目标**：为补光灯、风扇、水泵各放一个略大于本体的透明 `MeshBasicMaterial`（`transparent: true, opacity: 0, depthWrite: false`）作为命中盒，`userData.actuator` 分别为 `"led"`、`"fan"`、`"pump"`，收集进 `hitTargets`。

- [ ] **Step 4: 相机缩放、指针悬停与尺寸自适应**

  - `resizeBoxScene()` 读取 `#box-3d` 的 `clientWidth/clientHeight`，更新相机宽高比与 renderer 尺寸；挂载后创建 `ResizeObserver` 观察宿主。
  - pointermove 用 `Raycaster` 与 `setFromCamera` 检测 `hitTargets`，命中时 `canvas.style.cursor = "pointer"`，否则 `"grab"`。
  - 记录 pointerdown 坐标，用于后续点击判定拖动阈值（< 5px 才视为点击）。

- [ ] **Step 5: 动画循环（本任务只做渲染与控制器更新）**

  `requestAnimationFrame` 循环：`delta = Math.min(clock.getDelta(), 0.05)`、`time = clock.elapsedTime`（后续任务补充状态联动），调用 `controls.update()` 与 `renderer.render(scene, camera)`。

- [ ] **Step 6: 样式补齐与语法检查**

  `.box-canvas-wrap` 内 canvas `display:block; width:100%; height:100%`，画布背景 `#070d0a`、边框圆角阴影同园区页。

  Run:
  ```bash
  node --input-type=module --check < frontend/js/box.js
  ```
  Expected: 退出码 0。

- [ ] **Step 7: 浏览器验证**

  打开种植箱页面：应看到居中的敞口箱、土壤、5 株小植物、上方补光灯、侧壁风扇、角落水泵与喷头；可左键旋转、右键平移、滚轮缩放，松手约 7 秒后自动环绕；调整窗口大小画布自适应；切到其他页面再切回，场景正常重建，Console 无异常、页面中只有一个 canvas。

- [ ] **Step 8: 提交**

  ```bash
  git add frontend/js/box.js frontend/css/style.css
  git commit -m "feat: 构建种植箱三维基础场景"
  ```

---

### Task 5: 状态驱动画面、HUD 与实时指标卡

**Files:**
- Modify: `frontend/js/box.js`
- Modify: `frontend/css/style.css`

**Interfaces:**
- Consumes: Task 2 的 `state.realtime`、`state.alerts`、`state.latestCommand` 与 `agri:dashboard-updated` 事件；`METRICS`（`frontend/js/config.js`）；Task 4 的场景对象。
- Produces: 模块内 `refreshUi(): void`、`updateScene(delta: number, time: number): void`、`isNewDevice(device): boolean`、`getActiveHitTargets(): THREE.Object3D[]`（新设备返回补光灯/风扇/水泵命中盒，旧设备只返回补光灯命中盒）。

- [ ] **Step 1: 订阅数据更新事件并渲染 HUD / 指标卡**

  挂载时监听 `document.addEventListener("agri:dashboard-updated", refreshUi)`，销毁时移除；`mountScene` 末尾先调用一次 `refreshUi()`。

  - `refreshUi()` 写 `#box-hud`、`#box-offline-note`、`#box-metrics`：
    - 无 `state.device`：HUD 显示「等待设备接入」，离线提示隐藏，五张指标卡均为 `--`。
    - 在线：依据 `state.alerts.length` 显示「运行正常」（`legend-dot is-live`）或「指标越限 N 项」（`is-warn`）；HUD 显示设备显示名/ID、最近上报时间 `state.device.last_upload_time || "--"` 与状态摘要；离线提示隐藏。
    - 离线：`state.connection === "device_offline"` 提示「设备离线 · 显示最后上报状态」；`backend_down` 提示「服务连接中断 · 显示最后上报状态」；HUD 状态为 `is-idle`。
  - `#box-metrics` 渲染五张 `.box-metric` 卡片（`is-warn` 用于服务端告警命中的指标）：
    - 仅当在线且 `state.realtime` 存在时取 `state.realtime[metric.key]`；`null` / `undefined` / `""` / 非数字均视为无值。
    - 无值显示 `--`；离线时状态文字「离线」，其余无值状态「--」；有值且越限「越限」，否则「正常」。数值按 `metric.decimals` 格式化。
  - 给 `#box-canvas-wrap` 切换 `is-offline` 类（存在选中设备且 `state.connection !== "online"` 时），CSS 让 canvas 变暗：`filter: brightness(0.55) saturate(0.7)`；离线提示条绝对定位于画布上方居中。

- [ ] **Step 2: 每帧按真实状态更新场景**

  `updateScene(delta, time)` 在动画循环中调用：

  - `online = state.connection === "online"`；`device = state.device || {}`；`newDevice = isNewDevice(device)`。
  - **设备类型切换**：`fan.group.visible = newDevice`、`pump.group.visible = newDevice`；命中检测改用 `getActiveHitTargets()`（旧设备只返回补光灯命中盒，避免射线击中已隐藏的透明命中盒）。
  - **补光灯**：新设备亮度 `clamp(Number(device.led_brightness) || 0, 0, 100)`（`off` 时为 0）；旧设备 `device.light_state === "on" ? 100 : 0`。用 `brightness / 100` 设置 `lamp.light.intensity`、`lamp.barMat.emissiveIntensity` 与颜色；离线时保持最后亮度不变。
  - **风扇**：仅 `newDevice && online` 时按 `clamp(Number(device.fan_speed) || 0, 0, 100)` 旋转 `fan.blades.rotation.z += delta * (speed / 100) * 10`，并按转速调整 `bladeMat.emissiveIntensity`；离线或旧设备不旋转。
  - **水泵**：仅 `newDevice && online && speed > 0` 时显示并更新水滴粒子：活动数量 `Math.round(DROPLET_COUNT * speed / 100)`，从喷头位置向下落，落到土面后复位；其余粒子停到土面以下；关闭或离线时全部隐藏/停用。
  - **土壤**：在线且有有效 `state.realtime.soil_humidity` 时，用 `clamp(value, 0, 100) / 100` 在干土 `0x6f5638` 与湿土 `0x2b1e12` 间插值到 `soilMat.color`；否则恢复中性土色 `0x4a3524`。
  - **植株**：始终做轻微摇曳；在线且新设备 `fan_speed > 0` 时摇曳幅度略增大。
  - **状态灯**：在线且 `state.alerts.length > 0` 为红色 `0xff6d5e`；在线无告警为 `0x8fe388`；离线/无设备为灰暗 `0x5c6f60`。告警时做轻微呼吸闪烁。

- [ ] **Step 3: 补齐样式**

  HUD 浮层、离线提示条、提示文字与五张指标卡样式对齐园区页（半透明深色底板、`backdrop-filter: blur(8px)`、圆角、`--text-soft`/`--mono` 字体、`.is-warn` 红色高亮）；画布容器加 `canvas { transition: filter 0.3s ease; }`。

- [ ] **Step 4: 语法检查与验证**

  Run:
  ```bash
  node --input-type=module --check < frontend/js/box.js
  ```
  Expected: 退出码 0。

  浏览器打开种植箱页：
  - 无设备/设备离线时，HUD 与离线提示文案正确、canvas 变暗，指标卡显示 `--` 且状态为「离线」/「--」。
  - 设备在线时（真机上报或模拟上报），五项指标与主区域一致，`co2_ppm` 为空显示 `--`；告警时对应指标卡标红、箱体状态灯变红，补光灯/风扇/水泵画面随回传状态变化。
  - 在顶部切换 `Agri_IoT_002` 与 `Agri_IoT_001`：旧设备下风扇、水泵消失，只保留补光灯，HUD/指标卡随之切换。

- [ ] **Step 5: 提交**

  ```bash
  git add frontend/js/box.js frontend/css/style.css
  git commit -m "feat: 种植箱场景联动实时数据与告警状态"
  ```

---

### Task 6: 点击执行器弹出控制面板并下发真实指令

**Files:**
- Modify: `frontend/js/box.js`
- Modify: `frontend/css/style.css`

**Interfaces:**
- Consumes: `sendCommand(command: string, params: object)`（从 `frontend/js/dashboard.js` 导入）；`state.device`、`state.connection`、`state.latestCommand`、`state.selectedDeviceId`；Task 4 的命中盒与 `lamp`/`fan`/`pump` 位置；Task 5 的 `getActiveHitTargets()`。
- Produces: 模块内 `openPanel(actuator: "led"|"fan"|"pump"): void`、`closePanel(): void`、`renderPanel(): void`、`updatePanelAnchor(): void`；状态 `panelOpenActuator: string | null`、`lastPanelDeviceId: string`。

- [ ] **Step 1: 点击检测与面板开关**

  - canvas 的 `click` 事件：若 pointerdown 到 pointerup 位移 ≥ 5px 则忽略（视为拖动相机）；否则用 `Raycaster` 检测 `getActiveHitTargets()`，命中则 `openPanel(name)`。
  - 点击画布空白处或在 canvas 上拖动结束且未命中时调用 `closePanel()`；`Esc` 关闭；`refreshUi()` 中若 `state.selectedDeviceId !== lastPanelDeviceId` 则先关闭面板并记录新设备 ID。
  - 打开时 `#box-panel.hidden = false` 并渲染内容；关闭时 `hidden = true` 并清空 `panelOpenActuator`。
  - 面板每帧根据对应执行器世界坐标（`lamp.hit` / `fan.hit` / `pump.hit` 的 `getWorldPosition`）投影到屏幕，设置 `left/top` 并钳制在 `#box-canvas-wrap` 内（留 12px 边距）；面板带关闭按钮 `×`。

- [ ] **Step 2: 渲染新设备面板**

  面板结构（类名供样式使用）：标题「补光灯 / 风扇 / 水泵」+ 关闭按钮；状态摘要行；`.chip-row` 三个按钮 `data-mode="auto|manual|off"`（当前模式高亮 `is-active`）；强度滑条 `input[type=range][min=0][max=100][step=1]` 与百分比显示；底部 `.box-panel-meta` 显示最近指令状态。

  - 状态摘要：`off` → `关闭`、`auto` → `自动`、`manual` → `手动`，后接 ` · {当前值}%`；补光灯 `led_mode` 为 `breathe` / `blink` 时显示「呼吸灯」/「闪烁」且滑条禁用。
  - 滑条值取设备回传：`led_brightness` / `fan_speed` / `pump_speed`（缺失按 0）。
  - 可用性：离线时所有模式按钮与滑条禁用；滑条仅在 `manual` 且非特殊补光模式时可用。
  - 指令：
    - 模式按钮点击：`commandName = { led: "set_led", fan: "set_fan", pump: "set_pump" }[name]`；`mode === "manual"` 时附带 `{ [name === "led" ? "brightness" : "speed"]: 滑条当前值 }`，否则只带 `{ mode }`。
    - 滑条 `change` 事件：发送手动模式指令，值取滑条当前整数。
    - 全部通过 `sendCommand(...)` 发送，不自行 fetch。
  - 最近指令文案：`pending` 待执行、`delivered` 等待回执、`executed` 已执行、`failed` 失败、`expired` 已过期；有 `result` 时追加 ` · {result}`，无指令显示 `--`。

- [ ] **Step 3: 渲染旧设备面板**

  - 标题「补光灯」；状态行显示 `控制模式：{自动|手动|未知} · 补光灯：{开|关|未知}`。
  - 模式按钮 `data-legacy-mode="auto|manual"`，点击发送 `sendCommand("set_mode", { mode })`。
  - 补光灯开关（复选框），仅当在线且 `control_mode === "manual"` 时可用；`change` 发送 `sendCommand("set_light", { state: checked ? "on" : "off" })`。
  - 离线时按钮与开关全部禁用，面板显示「设备离线，无法下发指令」。

- [ ] **Step 4: 面板刷新与拖动保护**

  - `refreshUi()` 中，若面板打开且用户未在面板内按下滑条（模块级 `panelDragging` 标记，面板 `pointerdown` 置真、`pointerup`/`pointercancel` 置假），调用 `renderPanel()` 更新状态、按钮高亮与最近指令。
  - 指令发出后不乐观修改界面，由顶栏全局刷新与 `pollCommandStatus()` 推动 `state.device` / `state.latestCommand` 更新后重绘。

- [ ] **Step 5: 样式与语法检查**

  在 `style.css` 中为 `.box-panel`（绝对定位、宽约 230px、深色半透明底、圆角、`z-index` 高于 HUD、内边距、阴影）、`.box-panel-head`、`.box-panel-status`、`.box-panel-slider`、`.box-panel-meta` 添加样式；复用现有 `.chip` / `.chip-row` 样式。

  Run:
  ```bash
  node --input-type=module --check < frontend/js/box.js
  ```
  Expected: 退出码 0。

- [ ] **Step 6: 浏览器验证**

  - 在线新设备：分别点击补光灯、风扇、水泵，面板出现在对应设备附近；切换自动/手动/关闭、在手动模式拖动滑条后出现「指令已下发，等待设备执行」toast；设备回传后画面与「配置区 → 设备档案 → 执行器控制」状态一致，面板底部最近指令状态更新。
  - 离线：点击仍可打开面板查看最后状态，但所有控件禁用并显示离线提示，不产生网络请求。
  - 打开面板时在顶部切换到旧设备：面板关闭，再点补光灯弹出旧设备面板；切换/关闭模式与补光灯开关指令生效。
  - 面板打开时拖动滑条不会被 5 秒刷新打断；按 `Esc`、点击画布空白、点击 `×` 均可关闭。

- [ ] **Step 7: 提交**

  ```bash
  git add frontend/js/box.js frontend/css/style.css
  git commit -m "feat: 支持点击种植箱执行器弹出控制面板"
  ```

---

### Task 7: 完善离线、空态、加载失败与响应式表现

**Files:**
- Modify: `frontend/js/box.js`
- Modify: `frontend/css/style.css`

**Interfaces:**
- Consumes: Task 4–6 的全部实现。
- Produces: 最终可交付的页面状态与样式；不新增导出接口。

- [ ] **Step 1: 补齐边界状态**

  - Three.js CDN 全部失败：显示「三维组件加载失败，请检查网络后重试」；页面其他部分（HUD、指标卡）仍正常显示 `--` / 离线状态。
  - 无设备或设备列表加载失败：HUD 显示「等待设备接入」，不报错、不初始化假数据，场景保持静态。
  - 快速切换页面（在 Three.js 加载完成前切走）：确认不会在已脱离文档的容器中挂载，也不会继续请求动画帧。
  - 数值为 `null` / `NaN` / 越界：指标显示 `--`，场景属性使用安全默认值（不产生 `NaN` 变换）。
  - `state.latestCommand` 为空或缺少字段：面板显示 `--`，不报错。

- [ ] **Step 2: 响应式样式**

  - 在 `style.css` 种植箱分区补充：
    - `@media (max-width: 1180px)`：`.box-metrics` 三列；
    - `@media (max-width: 900px)`：HUD/面板内边距收紧，面板最大宽度适配；
    - `@media (max-width: 720px)`：`.box-canvas-wrap { height: 380px; }`、`.box-metrics` 两列、`.box-legend { display: none; }`、提示文字字号缩小。
  - 确认弹层（`.box-panel`）在小屏下不超出画布容器。

- [ ] **Step 3: 完整回归验证**

  Run:
  ```bash
  node --input-type=module --check < frontend/js/box.js
  node --input-type=module --check < frontend/js/app.js
  node --input-type=module --check < frontend/js/dashboard.js
  node --input-type=module --check < frontend/js/shell.js
  node --input-type=module --check < frontend/js/state.js
  node --input-type=module --check < frontend/js/three-loader.js
  ```
  Expected: 全部退出码 0。

  按设计文档第 7 节逐条手动走查：进入种植箱页、相机交互、在线数据与告警联动、三路点击控制与回执、离线冻结与禁用、新/旧设备切换、与园区页来回切换无回归；再在 DevTools Network 中阻断 `cdn.jsdelivr.net` 与 `unpkg.com` 刷新页面，确认显示加载失败提示。

- [ ] **Step 4: 提交**

  ```bash
  git add frontend/js/box.js frontend/css/style.css
  git commit -m "style: 完善种植箱视图的离线与响应式表现"
  ```

---

### Task 8: 同步项目文档

**Files:**
- Modify: `AGENTS.md`（前端要点）
- Modify: `README.md`（目录结构、快速开始/功能说明中与新页面相关的一句话）

**Interfaces:**
- Consumes: 已完成的页面与文件命名。
- Produces: 文档与代码一致。

- [ ] **Step 1: 更新 `AGENTS.md` 前端要点**

  - 控制台页面由五个改为六个，加入 `box.html`（种植箱区域）说明。
  - 补充 `js/box.js`（种植箱 3D 场景与点击控制）、`js/three-loader.js`（Three.js/OrbitControls 懒加载，园区页与种植箱页共用）。
  - 注明种植箱页复用 `dashboard.js` 全局刷新循环，通过 `state.realtime` / `state.alerts` / `state.latestCommand` 与 `agri:dashboard-updated` 事件同步，不自己轮询。
  - 依赖方向补充 `box.js`（依赖 `dashboard.js` 的 `sendCommand` 与 `state` / `config` / `api` / `ui`）。

- [ ] **Step 2: 更新 `README.md`**

  - 目录结构中 `frontend/pages/` 增加 `box.html`，`frontend/js/` 增加 `box.js`、`three-loader.js`。
  - 在项目简介或前端说明处补一句：控制台包含「种植箱区域」三维视图，支持点击场景内补光灯 / 风扇 / 水泵进行远程控制；园区沙盘保留为后续规划内容。

- [ ] **Step 3: 核对改动并提交**

  确认两份文档只改动了上述内容，没有误提迁移脚本或无关描述。

  ```bash
  git add AGENTS.md README.md
  git commit -m "docs: 同步种植箱三维视图说明"
  ```

---

### 自查备注

- 设计文档第 2 节目标均有对应任务：独立入口（Task 3）、3D 箱体与植株（Task 4）、真实数据联动（Task 5/2）、点击控制（Task 6）、新/旧设备适配（Task 5/6）、离线与空态（Task 5/7）。
- 设计文档第 3 节约束通过接口与全局约束固定：不新增后端/数据库/固件改动，不修改园区场景。
- 设计文档第 6 节「实现者自行决定」的造型、配色、比例和动效系数不写死在计划中，由实现者按暗绿色主题把握。
