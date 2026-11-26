/* ═════════════════════════════════════════════
   农芯智联 · FIELD OPS CONSOLE
   前端逻辑：设备 / 实时指标 / 趋势图 / 告警 / 阈值
   ═════════════════════════════════════════════ */

const BASE_URL = "http://127.0.0.1:5000/api";
const TOKEN_STORAGE_KEY = "agri_iot_admin_token";
const COMMAND_POLL_MS = 5000;
const COMMAND_POLL_LIMIT_MS = 60000;
const SEEN_ALERTS_KEY = "agri_iot_seen_alert_ids";
const ALERT_POLL_MS = 10000;

/* 指标元数据（与后端字段一致） */
const METRICS = [
    { key: "soil_humidity", label: "土壤湿度", color: "#6aa6ff", unit: "%", decimals: 1, axis: 0, gaugeMax: 100 },
    { key: "env_temperature", label: "环境温度", color: "#ff7a66", unit: "°C", decimals: 1, axis: 1, gaugeMax: 50 },
    { key: "env_humidity", label: "环境湿度", color: "#4fd8c4", unit: "%", decimals: 1, axis: 0, gaugeMax: 100 },
    { key: "brightness", label: "光照强度", color: "#ffc357", unit: "%", decimals: 0, axis: 0, gaugeMax: 100 },
    { key: "co2_ppm", label: "CO₂ 浓度", color: "#a58bff", unit: "ppm", decimals: 0, axis: 2, gaugeMax: 3000 },
];

const REPORT_METRICS = [
    { key: "soil_humidity", label: "土壤湿度", unit: "%" },
    { key: "env_temperature", label: "环境温度", unit: "°C" },
    { key: "env_humidity", label: "环境湿度", unit: "%" },
    { key: "brightness", label: "光照强度", unit: "%" },
    { key: "co2_ppm", label: "CO₂ 浓度", unit: "ppm" },
];

const GAUGE_R = 40;
const GAUGE_C = 2 * Math.PI * GAUGE_R;

const TREND_PRESETS = { "24h": 24, "3d": 72, "7d": 168, "30d": 720 };
const GRANULARITY_SHORT_LABELS = {
    auto: "自动",
    raw: "原始采样",
    "1m": "每1分钟",
    "10m": "每10分钟",
    "1h": "每1小时",
    "1d": "每1天",
};

/* 当前页面：由 <body data-page="..."> 指定，用于多页拆分后按页初始化 */
/* 当前页面：由 <body data-page="..."> 指定；页面之间通过内容区局部切换 */
let currentPage = document.body.dataset.page || "main";

/* 外壳（顶栏 / 侧栏 / 弹窗）事件只绑定一次 */
let shellBound = false;

/* 元素存在性判断，避免拆页后访问到其他页面才有的节点 */
function has(id) {
    return Boolean(document.getElementById(id));
}

const state = {
    devices: [],
    selectedDeviceId: "",
    refreshIntervalMs: 5000,
    historyHours: 24,
    historyPreset: "3d",
    historyLastPreset: "3d",
    historyAtLatest: true,
    historyGranularity: "auto",
    historyStart: "",
    historyEnd: "",
    historyEffectiveGranularity: "auto",
    chart: null,
    historyRows: [],
    historyRequestId: 0,
    historyCharts: [],
    threshold: null,
    hiddenMetrics: new Set(),
    alertStatusFilter: "all",
    refreshTimer: null,
    toastTimer: null,
    connection: "unknown",
    device: null,
    commandPollTimer: null,
    commandPollStart: 0,
    seenAlertIds: new Set(JSON.parse(localStorage.getItem(SEEN_ALERTS_KEY) || "[]")),
    alertSeenInitialized: localStorage.getItem(SEEN_ALERTS_KEY) !== null,
    pendingAlerts: [],
    alertPollTimer: null,
    reportGranularity: "day",
    reportRows: [],
    adminToken: localStorage.getItem(TOKEN_STORAGE_KEY) || "",
};

/* ── 启动 ─────────────────────────────────── */

/* 登录门控：未登录跳转登录页；已登录则显示用户名并提供退出 */
function requireSession() {
    const raw = localStorage.getItem("agri_iot_session");
    if (!raw || !localStorage.getItem("agri_iot_auth_token")) {
        window.location.replace("login.html");
        return false;
    }
    try {
        const session = JSON.parse(raw);
        document.getElementById("user-name").textContent = session.username || "--";
    } catch {
        window.location.replace("login.html");
        return false;
    }
    return true;
}

function logout() {
    localStorage.removeItem("agri_iot_session");
    localStorage.removeItem("agri_iot_auth_token");
    window.location.replace("login.html");
}

window.addEventListener("load", async () => {
    if (!requireSession()) return;

    bindEvents();
    initPageModules();
    startClock();
    restoreAdminToken();
    bindLocalNavigation();

    try {
        await loadDevices();
        await refreshDashboard();
        if (currentPage === "report") await refreshReport();
    } catch (error) {
        console.error(error);
        showToast(error.message || "初始化失败，请检查后端服务", "error");
    }
    startAlertPoll();
    scheduleAutoRefresh();
});

/* 按当前页面初始化内容区组件 */
function initPageModules() {
    if (currentPage === "main") buildMetricCards();
    if (currentPage === "trend") {
        buildTrendGrid();
        bindTrendPointer();
        syncTrendControls();
        if (!state.historyAtLatest && state.historyStart && state.historyEnd) {
            refreshTrendHistory();
        }
        ensureEcharts(() => {
            initTrendCharts();
            renderTrendCharts();
            renderTrendStats(state.historyRows);
        });
    }
    if (currentPage === "report") setupReport();
    if (currentPage === "config") initConfigTabs();
}

/* 趋势页网格：五个指标格 + 图例，节点供后续任务使用 */
function buildTrendGrid() {
    const grid = document.getElementById("trend-grid");
    if (!grid) return;

    const cells = METRICS.map((metric) => `
        <article class="trend-cell" data-metric="${metric.key}">
            <header class="trend-cell-head">
                <span class="trend-cell-name">${metric.label}</span>
                <strong class="trend-cell-latest" id="trend-latest-${metric.key}">--</strong>
            </header>
            <div class="trend-plot">
                <div class="trend-chart" id="trend-chart-${metric.key}"></div>
                <span class="trend-crosshair" hidden></span>
                <span class="trend-empty" id="trend-empty-${metric.key}" hidden>当前范围暂无数据</span>
            </div>
        </article>
    `).join("");

    const legend = `
        <aside class="trend-legend">
            ${METRICS.map((metric) => `<span class="row"><span><i style="background:${metric.color}"></i>${metric.label}</span></span>`).join("")}
            <span>虚线 · 阈值　　没有数据的时间段留空，不连线</span>
        </aside>`;

    grid.innerHTML = `<div class="trend-hover-tip" id="trend-hover-tip" hidden></div>${cells}${legend}`;
}

/* ══════════ 侧栏导航：只替换内容区，顶栏与侧栏保持不变 ══════════ */

function bindLocalNavigation() {
    /* 点击侧栏链接时拦截，改为局部加载 */
    document.addEventListener("click", (event) => {
        const link = event.target.closest(".side-nav-item[href], .side-nav-subitem[href]");
        if (!link) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

        event.preventDefault();
        navigateTo(link.getAttribute("href"));
    });

    window.addEventListener("popstate", () => {
        const file = window.location.pathname.split("/").pop() || "main.html";
        navigateTo(file + window.location.search, { push: false });
    });
}

async function navigateTo(url, { push = true } = {}) {
    if (!url) return;

    let doc;
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        doc = new DOMParser().parseFromString(await response.text(), "text/html");
    } catch (error) {
        window.location.href = url;
        return;
    }

    const nextSection = doc.querySelector(".view-section");
    const currentSection = document.querySelector(".view-section");
    if (!nextSection || !currentSection) {
        window.location.href = url;
        return;
    }

    /* 图表实例绑定在旧 DOM 上，切换前先销毁 */
    disposeTrendCharts();

    currentSection.replaceWith(document.importNode(nextSection, true));
    currentPage = doc.body.dataset.page || "main";
    document.body.dataset.page = currentPage;
    if (doc.title) document.title = doc.title;

    if (push) window.history.pushState({ page: currentPage }, "", url);
    updateSideNavState(url);

    bindContentEvents();
    initPageModules();

    if (!state.selectedDeviceId) return;
    await refreshDashboard();
    if (currentPage === "report") await refreshReport();
}

/* 同步侧栏高亮与配置区展开状态 */
function updateSideNavState(url) {
    const file = url.split("?")[0].split("/").pop();

    document.querySelectorAll(".side-nav-item[href], .side-nav-subitem").forEach((item) => {
        const target = (item.getAttribute("href") || "").split("?")[0];
        item.classList.toggle("is-active", target === file);
    });

    const toggle = document.querySelector(".side-nav-toggle");
    const sub = document.getElementById("config-sub");
    const isConfig = file === "config.html";

    if (toggle) {
        toggle.classList.toggle("is-active", isConfig);
        if (isConfig) {
            toggle.classList.add("is-open");
            toggle.setAttribute("aria-expanded", "true");
        }
    }
    if (sub && isConfig) sub.hidden = false;
}

/* ECharts 按需加载：从其他页面切入历史趋势时才会用到 */
function ensureEcharts(callback) {
    if (window.echarts) {
        callback();
        return;
    }
    const cdns = [
        "https://cdn.bootcdn.net/ajax/libs/echarts/5.4.3/echarts.min.js",
        "https://cdn.jsdelivr.net/npm/echarts@5.4.3/dist/echarts.min.js",
        "https://unpkg.com/echarts@5.4.3/dist/echarts.min.js",
    ];
    let index = 0;

    const load = () => {
        if (window.echarts || index >= cdns.length) {
            callback();
            return;
        }
        const script = document.createElement("script");
        script.src = cdns[index++];
        script.onload = load;
        script.onerror = load;
        document.head.appendChild(script);
    };
    load();
}

/* ── 构建 DOM ─────────────────────────────── */

function buildMetricCards() {
    const grid = document.getElementById("metrics-grid");
    if (!grid) return;
    grid.innerHTML = METRICS.map((metric) => `
        <article class="metric-card reveal" id="metric-card-${metric.key}" data-metric="${metric.key}">
            <div class="metric-top">
                <span class="metric-label">${metric.label}</span>
                <span class="metric-state" id="metric-state-${metric.key}">--</span>
            </div>
            <div class="metric-body">
                <div class="gauge">
                    <svg width="92" height="92" viewBox="0 0 92 92">
                        <circle class="gauge-track" cx="46" cy="46" r="${GAUGE_R}" fill="none" stroke-width="7"/>
                        <circle class="gauge-val" id="gauge-${metric.key}" cx="46" cy="46" r="${GAUGE_R}" fill="none"
                                stroke="${metric.color}" stroke-width="7"
                                stroke-dasharray="${GAUGE_C.toFixed(1)}" stroke-dashoffset="${GAUGE_C.toFixed(1)}"/>
                    </svg>
                    <div class="gauge-num" id="gauge-num-${metric.key}" style="color:${metric.color}">--</div>
                </div>
                <div class="metric-read">
                    <div>
                        <span class="metric-value" id="value-${metric.key}" style="color:${metric.color}">--</span>
                        <span class="metric-unit">${metric.unit}</span>
                    </div>
                    <span class="metric-threshold" id="thr-desc-${metric.key}">阈值: --</span>
                </div>
            </div>
            <svg class="spark" id="spark-${metric.key}" viewBox="0 0 100 30" preserveAspectRatio="none" hidden></svg>
            <div class="thr-bar" id="thr-bar-${metric.key}">
                <div class="thr-zone" id="thr-zone-${metric.key}"></div>
                <div class="thr-cursor" id="thr-cursor-${metric.key}" style="background:${metric.color}"></div>
            </div>
        </article>
    `).join("");
}

function buildMetricToggles() {
    const box = document.getElementById("metric-toggles");
    if (!box) return;
    box.innerHTML = METRICS.map((metric) => `
        <button type="button" class="mtoggle is-on" id="mtoggle-${metric.key}" data-metric="${metric.key}" style="--c:${metric.color}">
            <i style="background:${metric.color}"></i>${metric.label}
        </button>
    `).join("");

    box.querySelectorAll(".mtoggle").forEach((button) => {
        button.addEventListener("click", () => {
            const key = button.dataset.metric;
            if (state.hiddenMetrics.has(key)) {
                state.hiddenMetrics.delete(key);
                button.classList.add("is-on");
            } else {
                state.hiddenMetrics.add(key);
                button.classList.remove("is-on");
            }
            renderChart();
        });
    });
}

/* ── 事件绑定 ─────────────────────────────── */

function bindEvents() {
    /* 外壳事件只绑定一次，避免内容区局部切换后重复触发 */
    if (!shellBound) {
        shellBound = true;
        bindShellEvents();
    }
    bindContentEvents();
}

/* 顶栏、弹窗、告警横幅、侧栏等外壳元素 */
function bindShellEvents() {
    /* 安全绑定：元素不存在（属于其他页面）时直接跳过 */
    const on = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(event, handler);
    };

    on("device-select", "change", async (event) => {
        state.selectedDeviceId = event.target.value;
        await refreshDashboard();
        await refreshReport();
    });

    on("refresh-interval", "change", (event) => {
        state.refreshIntervalMs = Number.parseInt(event.target.value, 10);
        scheduleAutoRefresh();
    });

    on("refresh-now", "click", async () => {
        await refreshDashboard();
        showToast("数据已刷新");
    });

    on("alert-banner-view", "click", viewAlertsFromBanner);
    on("alert-banner-close", "click", closeAlertBanner);

    on("open-settings", "click", () => {
        document.getElementById("settings-modal").hidden = false;
    });
    on("close-settings", "click", () => {
        document.getElementById("settings-modal").hidden = true;
    });
    on("settings-modal", "click", (event) => {
        if (event.target.id === "settings-modal") {
            event.target.hidden = true;
        }
    });
    on("save-token", "click", () => {
        state.adminToken = document.getElementById("admin-token").value.trim();
        localStorage.setItem(TOKEN_STORAGE_KEY, state.adminToken);
        document.getElementById("settings-modal").hidden = true;
        showToast(state.adminToken ? "管理员令牌已保存" : "管理员令牌已清空");
    });

    on("logout", "click", logout);

    document.addEventListener("click", (event) => {
        if (!event.target.closest(".custom-range")) toggleCustomRange(false);
        if (!event.target.closest(".granularity-wrap")) toggleGranularityMenu(false);
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeTrendPopovers();
    });

    initSideNav();

    window.addEventListener("resize", () => {
        resizeTrendCharts();
    });
}

/* 内容区元素：每次局部切换后重新绑定 */
function bindContentEvents() {
    const on = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(event, handler);
    };

    on("export-history", "click", exportHistoryCsv);
    on("save-threshold", "click", updateThreshold);
    on("save-device", "click", updateDeviceProfile);

    document.querySelectorAll("#mode-switch .chip").forEach((chip) => {
        chip.addEventListener("click", () => sendCommand("set_mode", { mode: chip.dataset.mode }));
    });
    on("light-switch", "change", (event) => {
        sendCommand("set_light", { state: event.target.checked ? "on" : "off" });
    });

    document.querySelectorAll("#actuator-new [data-mode-group]").forEach((group) => {
        const name = group.dataset.modeGroup;
        const commandName = name === "led" ? "set_led" : name === "fan" ? "set_fan" : "set_pump";
        const slider = document.querySelector(`#actuator-new [data-speed="${name}"]`);
        group.querySelectorAll(".chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                const mode = chip.dataset.mode;
                const params = { mode };
                if (mode === "manual") {
                    const speed = Number.parseInt(slider.value, 10);
                    params[name === "led" ? "brightness" : "speed"] = Number.isFinite(speed) ? speed : 0;
                }
                sendCommand(commandName, params);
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

    document.querySelectorAll("#history-range .range-btn").forEach((button) => {
        button.addEventListener("click", () => setTrendPreset(button.dataset.preset));
    });
    on("custom-range-toggle", "click", () => toggleCustomRange());
    on("history-query", "click", applyCustomTrendRange);
    ["history-start", "history-end"].forEach((id) => {
        on(id, "keydown", (event) => {
            if (event.key === "Enter") applyCustomTrendRange();
        });
    });
    on("history-prev", "click", () => shiftTrendWindow(-1));
    on("history-next", "click", () => shiftTrendWindow(1));
    on("history-latest", "click", backToLatestTrend);
    on("granularity-toggle", "click", () => toggleGranularityMenu());
    document.querySelectorAll("#granularity-menu .granularity-item").forEach((item) => {
        item.addEventListener("click", () => selectTrendGranularity(item.dataset.granularity));
    });

    document.querySelectorAll("#alert-filter .chip").forEach((chip) => {
        chip.addEventListener("click", async () => {
            state.alertStatusFilter = chip.dataset.status;
            document.querySelectorAll("#alert-filter .chip").forEach((item) => {
                item.classList.toggle("is-active", item === chip);
            });
            await refreshAlertHistory();
        });
    });

}

/* 配置区二级标签：阈值配置 / 设备档案 */
function initConfigTabs() {
    const panels = document.querySelectorAll(".config-panel");
    if (!panels.length) return;

    const activate = (name, updateUrl) => {
        panels.forEach((panel) => {
            panel.hidden = panel.id !== `tab-${name}`;
        });
        /* 同步左侧栏子菜单的高亮 */
        document.querySelectorAll("[data-tab-link]").forEach((link) => {
            link.classList.toggle("is-active", link.dataset.tabLink === name);
        });
        if (updateUrl) {
            window.history.replaceState(null, "", `config.html?tab=${name}`);
        }
    };

    document.querySelectorAll("[data-tab-link]").forEach((link) => {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            activate(link.dataset.tabLink, true);
        });
    });

    const params = new URLSearchParams(window.location.search);
    activate(params.get("tab") === "device" ? "device" : "threshold", false);
}

/* 左侧栏「配置区」：点击展开 / 收起子菜单 */
function initSideNav() {
    document.querySelectorAll(".side-nav-toggle").forEach((toggle) => {
        const sub = document.getElementById(toggle.dataset.target);
        if (!sub) return;

        const sync = () => {
            toggle.setAttribute("aria-expanded", String(!sub.hidden));
            toggle.classList.toggle("is-open", !sub.hidden);
        };
        sync();

        toggle.addEventListener("click", () => {
            sub.hidden = !sub.hidden;
            sync();
        });
    });
}

function restoreAdminToken() {
    document.getElementById("admin-token").value = state.adminToken;
}

/* ── 网络层（单个接口失败不影响整体） ────────── */

function authHeaders(extra = {}) {
    const headers = { ...extra };
    if (state.adminToken) headers["X-Admin-Token"] = state.adminToken;
    return headers;
}

function buildUrl(path, params = {}) {
    const url = new URL(`${BASE_URL}${path}`);
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== "") {
            url.searchParams.set(key, value);
        }
    });
    return url.toString();
}

async function apiGet(path, params = {}) {
    try {
        const response = await fetch(buildUrl(path, params), { headers: authHeaders() });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.status !== "success") {
            return { ok: false, status: response.status, msg: payload.msg || "请求失败" };
        }
        return { ok: true, payload };
    } catch (error) {
        return { ok: false, status: 0, msg: "无法连接后端服务" };
    }
}

async function apiSend(path, method, body) {
    try {
        const response = await fetch(buildUrl(path), {
            method,
            headers: authHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.status !== "success") {
            throw new Error(payload.msg || "请求失败");
        }
        return payload;
    } catch (error) {
        throw new Error(error.message || "网络错误");
    }
}

/* ── 数据加载 ─────────────────────────────── */

async function loadDevices() {
    const result = await apiGet("/devices");
    if (!result.ok) {
        state.devices = [];
        renderDeviceSelect();
        renderEmptyDashboard();
        throw new Error(result.msg);
    }

    state.devices = result.payload.data || [];
    renderDeviceSelect();

    if (!state.devices.length) {
        renderEmptyDashboard();
    }
}

function renderDeviceSelect() {
    const select = document.getElementById("device-select");
    select.innerHTML = "";

    if (!state.devices.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "暂无设备";
        select.appendChild(option);
        select.disabled = true;
        state.selectedDeviceId = "";
        return;
    }

    state.devices.forEach((device) => {
        const option = document.createElement("option");
        option.value = device.device_id;
        option.textContent = device.display_name && device.display_name !== device.device_id
            ? `${device.display_name} (${device.device_id})`
            : device.device_id;
        select.appendChild(option);
    });

    select.disabled = false;
    if (!state.devices.some((item) => item.device_id === state.selectedDeviceId)) {
        state.selectedDeviceId = state.devices[0].device_id;
    }
    select.value = state.selectedDeviceId;
}

async function refreshDashboard({ silent = false } = {}) {
    if (!state.selectedDeviceId) {
        renderEmptyDashboard();
        return;
    }

    const params = { device_id: state.selectedDeviceId };
    const trendPage = currentPage === "trend";
    let historyParams = null;

    if (trendPage) {
        /* 只有「预设 + 在最新」才跟随时间滑动；翻页/自定义窗口由手动查询驱动 */
        if (state.historyPreset && state.historyAtLatest) {
            const win = currentTrendWindow();
            state.historyStart = win.startValue;
            state.historyEnd = win.endValue;
            renderTrendRangeLabel(win);
            historyParams = {
                ...params,
                start_time: toApiTime(win.startValue),
                end_time: toApiTime(win.endValue),
                granularity: state.historyGranularity,
                limit: 600,
            };
        }
    } else {
        historyParams = { ...params, hours: state.historyHours, limit: 600 };
    }

    const skipped = { ok: false };
    if (historyParams) state.historyRequestId += 1;
    const historyRequestId = state.historyRequestId;
    const [status, realtime, threshold, thresholdHistory, history, alertHistory] = await Promise.all([
        apiGet("/device/status", params),
        apiGet("/data/realtime", params),
        apiGet("/threshold/get"),
        apiGet("/threshold/history", { limit: 8 }),
        historyParams ? apiGet("/data/history", historyParams) : skipped,
        apiGet("/alerts", { ...params, limit: 10, status: state.alertStatusFilter }),
    ]);

    if (!status.ok && status.status === 0) {
        setConnectionState("backend_down");
        if (!silent) showToast(status.msg || "无法连接后端服务", "error");
        return;
    }

    const online = status.ok && Boolean(status.payload.data.online);
    if (status.ok) {
        applyStatus(status.payload.data);
    } else {
        setConnectionState("device_offline");
    }
    if (online && realtime.ok) {
        applyRealtime(realtime.payload.data, realtime.payload.meta?.alerts || []);
    } else {
        applyRealtime(null, []);
    }
    if (threshold.ok) applyThreshold(threshold.payload.data);
    if (thresholdHistory.ok) applyThresholdHistory(thresholdHistory.payload.data || []);
    if (history.ok && historyRequestId === state.historyRequestId) {
        state.historyEffectiveGranularity = history.payload.filters?.granularity || state.historyEffectiveGranularity;
        updateGranularityLabel();
        applyHistory(history.payload.data?.rows || []);
    }
    if (alertHistory.ok) applyAlertHistory(alertHistory.payload.data || []);
}

async function refreshAlertHistory() {
    if (!state.selectedDeviceId) return;
    const result = await apiGet("/alerts", {
        device_id: state.selectedDeviceId,
        limit: 10,
        status: state.alertStatusFilter,
    });
    if (result.ok) applyAlertHistory(result.payload.data || []);
}

/* ── 渲染：连接状态 / 横幅 ─────────────────── */

function setConnectionState(connection, detail = {}) {
    state.connection = connection;
    const pill = document.getElementById("conn-pill");
    const dot = document.getElementById("conn-dot");
    const banner = document.getElementById("offline-banner");
    const title = document.getElementById("offline-title");
    const text = document.getElementById("offline-detail");

    pill.classList.remove("is-online", "is-offline");
    banner.classList.toggle("is-backend", connection === "backend_down");

    if (connection === "online") {
        pill.textContent = "设备在线";
        pill.classList.add("is-online");
        dot.className = "dot dot-live";
        banner.hidden = true;
    } else if (connection === "device_offline") {
        pill.textContent = "设备离线";
        pill.classList.add("is-offline");
        dot.className = "dot dot-off";
        title.textContent = "设备离线";
        text.textContent = detail.lastHeard ? `最后上报：${detail.lastHeard}` : "等待设备重新上报";
        banner.hidden = false;
    } else {
        pill.textContent = "服务连接中断";
        pill.classList.add("is-offline");
        dot.className = "dot dot-off";
        title.textContent = "服务连接中断";
        text.textContent = "无法连接后端服务，请检查网络或服务状态";
        banner.hidden = false;
    }

    applyWriteAvailability();
}

function applyWriteAvailability() {
    const offline = state.connection !== "online";
    document.querySelectorAll("#save-threshold, #save-device").forEach((el) => {
        el.disabled = offline;
    });
    document.querySelectorAll("#mode-switch .chip").forEach((el) => {
        el.disabled = offline;
    });
    document.querySelectorAll("#actuator-new .chip, #actuator-new input[type=range]").forEach((el) => {
        if (state.connection !== "online") el.disabled = true;
    });
    const mode = state.device?.control_mode || "";
    const lightSwitch = document.getElementById("light-switch");
    if (lightSwitch) lightSwitch.disabled = offline || mode !== "manual";
}

function applyStatus(data) {
    state.device = data.device || null;

    if (has("last-upload-time")) {
        document.getElementById("last-upload-time").textContent = data.last_upload_time || "--";
        document.getElementById("sample-count").textContent = String(data.sample_count || 0);
        document.getElementById("current-range-label").textContent = getRangeLabel(state.historyHours);
    }

    if (data.online) {
        setConnectionState("online");
    } else {
        setConnectionState("device_offline", { lastHeard: data.last_heard_at || data.last_upload_time });
    }

    const alerts = data.alerts || [];
    if (has("hero-badges")) renderHeroBadges(data.online, alerts);
    if (has("alert-list")) renderActiveAlerts(alerts);

    if (has("active-alert-count")) {
        const badge = document.getElementById("active-alert-count");
        badge.textContent = String(data.active_alert_count || 0);
        badge.classList.toggle("has-alert", Boolean(data.active_alert_count));
    }

    if (has("device-meta")) renderDeviceProfile(data.device || null);
    if (has("actuator-new") || has("mode-switch")) renderControl(data);
}

function renderHeroBadges(online, alerts) {
    const box = document.getElementById("hero-badges");
    const badges = [];
    badges.push(online
        ? `<span class="badge"><span class="dot dot-live"></span>设备在线</span>`
        : `<span class="badge is-alert"><span class="dot dot-off"></span>设备离线</span>`);
    if (alerts.length) {
        badges.push(`<span class="badge is-alert">⚠ ${alerts.length} 项指标越限</span>`);
    } else {
        badges.push(`<span class="badge"><span class="dot dot-live"></span>各项指标正常</span>`);
    }
    box.innerHTML = badges.join("");
}

function renderControl(data) {
    if (!has("actuator-new") || !has("actuator-legacy")) return;
    const device = data.device || {};
    const isNewDevice = Boolean(device && (device.led_mode || device.fan_mode || device.pump_mode));
    document.getElementById("actuator-new").hidden = !isNewDevice;
    document.getElementById("actuator-legacy").hidden = isNewDevice;
    if (isNewDevice) {
        renderActuators(data);
        return;
    }

    const mode = device.control_mode || "";
    const light = device.light_state || "unknown";
    const command = data.latest_command;

    document.querySelectorAll("#mode-switch .chip").forEach((chip) => {
        chip.classList.toggle("is-active", chip.dataset.mode === mode);
        chip.disabled = state.connection !== "online";
    });

    const lightSwitch = document.getElementById("light-switch");
    lightSwitch.checked = light === "on";
    lightSwitch.disabled = state.connection !== "online" || mode !== "manual";

    const modeLabel = mode === "manual" ? "手动" : mode === "auto" ? "自动" : "未知";
    const lightLabel = light === "on" ? "开" : light === "off" ? "关" : "未知";
    const commandLabel = command ? `${commandStatusLabel(command.status)}（#${command.id}）` : "--";
    document.getElementById("control-meta").textContent =
        `控制模式：${modeLabel} · 补光灯：${lightLabel} · 最近指令：${commandLabel}` +
        (command?.result ? ` · ${command.result}` : "");
}

function renderActuators(data) {
    const device = data.device || {};
    const command = data.latest_command;
    const online = state.connection === "online";
    const rows = [
        { name: "led", mode: device.led_mode || "", speed: device.led_brightness },
        { name: "fan", mode: device.fan_mode || "", speed: device.fan_speed },
        { name: "pump", mode: device.pump_mode || "", speed: device.pump_speed },
    ];

    rows.forEach(({ name, mode, speed }) => {
        const specialLed = name === "led" && (mode === "breathe" || mode === "blink");
        const group = document.querySelector(`#actuator-new [data-mode-group="${name}"]`);
        group.querySelectorAll(".chip").forEach((chip) => {
            chip.classList.toggle("is-active", chip.dataset.mode === mode);
            chip.disabled = !online;
        });

        const slider = document.querySelector(`#actuator-new [data-speed="${name}"]`);
        slider.value = speed ?? 0;
        slider.disabled = !online || mode !== "manual" || specialLed;

        let modeLabel = "未知";
        if (specialLed) modeLabel = mode === "breathe" ? "呼吸灯" : "闪烁";
        else if (mode === "manual") modeLabel = "手动";
        else if (mode === "auto") modeLabel = "自动";
        else if (mode === "off") modeLabel = "关闭";

        const read = document.querySelector(`#actuator-new [data-read="${name}"]`);
        read.textContent = specialLed ? modeLabel : `${modeLabel} · ${speed ?? 0}%`;
    });

    const commandLabel = command ? `${commandStatusLabel(command.status)}（#${command.id}）` : "--";
    document.getElementById("actuator-meta").textContent =
        `最近指令：${commandLabel}` + (command?.result ? ` · ${command.result}` : "");
}

function commandStatusLabel(status) {
    const map = {
        pending: "待执行",
        delivered: "等待回执",
        executed: "已执行",
        failed: "失败",
        expired: "已过期",
    };
    return map[status] || status;
}

async function sendCommand(command, params) {
    if (!state.selectedDeviceId || state.connection !== "online") {
        showToast("设备离线，无法下发指令", "error");
        await refreshDashboard({ silent: true });
        return;
    }
    try {
        await apiSend("/device/control", "POST", {
            device_id: state.selectedDeviceId,
            command,
            params,
        });
        showToast("指令已下发，等待设备执行");
        startCommandPoll();
    } catch (error) {
        showToast(error.message, "error");
        await refreshDashboard({ silent: true });
    }
}

function startCommandPoll() {
    stopCommandPoll();
    state.commandPollStart = Date.now();
    state.commandPollTimer = window.setInterval(pollCommandStatus, COMMAND_POLL_MS);
}

function stopCommandPoll() {
    if (state.commandPollTimer) {
        clearInterval(state.commandPollTimer);
        state.commandPollTimer = null;
    }
}

async function pollCommandStatus() {
    if (Date.now() - state.commandPollStart > COMMAND_POLL_LIMIT_MS) {
        stopCommandPoll();
        return;
    }
    const result = await apiGet("/device/status", { device_id: state.selectedDeviceId });
    if (!result.ok) return;
    applyStatus(result.payload.data);
    if (isTerminalCommand(result.payload.data.latest_command)) stopCommandPoll();
}

function isTerminalCommand(command) {
    return Boolean(command) && ["executed", "failed", "expired"].includes(command.status);
}

/* ── 渲染：实时指标 ────────────────────────── */

function applyRealtime(data, alerts) {
    if (!has("metrics-grid")) return;
    const alertMap = new Map(alerts.map((item) => [item.metric, item]));

    METRICS.forEach((metric) => {
        const card = document.getElementById(`metric-card-${metric.key}`);
        const stateTag = document.getElementById(`metric-state-${metric.key}`);
        const alert = alertMap.get(metric.key);

        if (!data) {
            card.classList.remove("is-alert");
            stateTag.textContent = "--";
            stateTag.className = "metric-state";
            document.getElementById(`value-${metric.key}`).textContent = "--";
            document.getElementById(`gauge-num-${metric.key}`).textContent = "--";
            setGauge(metric.key, 0);
            return;
        }

        const raw = data[metric.key];
        const value = raw == null ? NaN : Number(raw);
        const text = Number.isFinite(value) ? value.toFixed(metric.decimals) : "--";

        card.classList.toggle("is-alert", Boolean(alert));
        stateTag.textContent = alert ? "越限" : "正常";
        stateTag.className = `metric-state${alert ? "" : " is-ok"}`;

        document.getElementById(`value-${metric.key}`).textContent = text;
        document.getElementById(`gauge-num-${metric.key}`).textContent = text;
        setGauge(metric.key, Number.isFinite(value) ? Math.min(1, Math.max(0, value / metric.gaugeMax)) : 0);
    });
}

function setGauge(key, ratio) {
    const ring = document.getElementById(`gauge-${key}`);
    ring.style.strokeDashoffset = (GAUGE_C * (1 - ratio)).toFixed(1);
}

function applyThreshold(threshold) {
    state.threshold = threshold;

    if (has("soil-min")) {
        document.getElementById("soil-min").value = threshold.soil_humidity_min;
        document.getElementById("soil-max").value = threshold.soil_humidity_max;
        document.getElementById("temp-min").value = threshold.env_temp_min;
        document.getElementById("temp-max").value = threshold.env_temp_max;
        document.getElementById("humidity-min").value = threshold.env_humidity_min;
        document.getElementById("humidity-max").value = threshold.env_humidity_max;
        document.getElementById("brightness-min").value = threshold.brightness_min;
        document.getElementById("brightness-max").value = threshold.brightness_max;
        document.getElementById("co2-min").value = threshold.co2_min;
        document.getElementById("co2-max").value = threshold.co2_max;
        document.getElementById("pump-run").value = threshold.pump_max_run_seconds;
        document.getElementById("pump-cooldown").value = threshold.pump_cooldown_seconds;
        document.getElementById("threshold-updated-time").textContent = `最近更新: ${threshold.updated_time || "--"}`;
    }

    if (has("thr-desc-soil_humidity")) {
        document.getElementById("thr-desc-soil_humidity").textContent = `阈值: ${threshold.soil_humidity_min} ~ ${threshold.soil_humidity_max}%`;
        document.getElementById("thr-desc-env_temperature").textContent = `阈值: ${threshold.env_temp_min} ~ ${threshold.env_temp_max}°C`;
        document.getElementById("thr-desc-env_humidity").textContent = `阈值: ${threshold.env_humidity_min} ~ ${threshold.env_humidity_max}%`;
        document.getElementById("thr-desc-brightness").textContent = `补光阈值: ${threshold.brightness_min}% ~ ${threshold.brightness_max}%`;
        document.getElementById("thr-desc-co2_ppm").textContent = `阈值: ${threshold.co2_min} ~ ${threshold.co2_max} ppm`;
    }

    renderThresholdBars(latestValues());
    renderTrendCharts();
}

function latestValues() {
    const last = state.historyRows[state.historyRows.length - 1];
    return last || null;
}

function renderThresholdBars(data) {
    if (!has("thr-zone-soil_humidity")) return;
    const ranges = {
        soil_humidity: state.threshold ? [state.threshold.soil_humidity_min, state.threshold.soil_humidity_max] : null,
        env_temperature: state.threshold ? [state.threshold.env_temp_min, state.threshold.env_temp_max] : null,
        env_humidity: state.threshold ? [state.threshold.env_humidity_min, state.threshold.env_humidity_max] : null,
        brightness: state.threshold ? [0, state.threshold.brightness_min] : null,
        co2_ppm: state.threshold ? [state.threshold.co2_min, state.threshold.co2_max] : null,
    };

    METRICS.forEach((metric) => {
        const zone = document.getElementById(`thr-zone-${metric.key}`);
        const cursor = document.getElementById(`thr-cursor-${metric.key}`);
        const range = ranges[metric.key];

        if (!range) {
            zone.style.display = "none";
            cursor.style.display = "none";
            return;
        }

        const scale = metric.gaugeMax;
        zone.style.display = "block";
        zone.style.left = `${(range[0] / scale) * 100}%`;
        zone.style.width = `${((range[1] - range[0]) / scale) * 100}%`;
        zone.style.background = metric.color;

        const raw = data ? data[metric.key] : null;
        const value = raw == null ? NaN : Number(raw);
        if (Number.isFinite(value)) {
            cursor.style.display = "block";
            cursor.style.left = `${Math.min(100, Math.max(0, (value / scale) * 100))}%`;
        } else {
            cursor.style.display = "none";
        }
    });
}

/* ── 渲染：迷你趋势线 ──────────────────────── */

function renderSparklines() {
    if (!has("spark-soil_humidity")) return;
    METRICS.forEach((metric) => {
        const svg = document.getElementById(`spark-${metric.key}`);
        const points = state.historyRows.slice(-48)
            .map((row) => row[metric.key])
            .filter((value) => value != null)
            .map((value) => Number(value))
            .filter(Number.isFinite);

        if (points.length < 2) {
            svg.setAttribute("hidden", "");
            return;
        }

        svg.removeAttribute("hidden");
        const min = Math.min(...points);
        const max = Math.max(...points);
        const span = max - min || 1;
        const step = 100 / (points.length - 1);

        const coords = points.map((value, index) => [
            (index * step).toFixed(2),
            (28 - ((value - min) / span) * 26 - 1).toFixed(2),
        ]);

        const line = coords.map((point) => point.join(",")).join(" ");
        const area = `M0,30 L${coords.map((point) => point.join(",")).join(" L")} L100,30 Z`;

        svg.innerHTML = `
            <path class="spark-fill" d="${area}" fill="${metric.color}"></path>
            <polyline points="${line}" stroke="${metric.color}"></polyline>
        `;
    });
}

/* ── 渲染：历史趋势五图网格 ────────────────── */

function initTrendCharts() {
    if (!window.echarts || state.historyCharts.length) return;
    METRICS.forEach((metric) => {
        const el = document.getElementById(`trend-chart-${metric.key}`);
        if (!el) return;
        state.historyCharts.push({
            key: metric.key,
            metric,
            instance: echarts.init(el),
        });
    });
}

function trendChartOption(metric, rows) {
    const option = {
        backgroundColor: "transparent",
        animationDuration: 250,
        grid: { left: 8, right: 10, top: 10, bottom: 20, containLabel: true },
        tooltip: { show: false },
        xAxis: {
            type: "category",
            data: rows.map((row) => row.server_time),
            boundaryGap: false,
            axisLabel: {
                color: "#5c6f60",
                fontSize: 10,
                hideOverlap: true,
                formatter: (value) => value.slice(5, 16),
            },
            axisLine: { lineStyle: { color: "rgba(143, 227, 136, 0.14)" } },
            axisTick: { show: false },
        },
        yAxis: {
            type: "value",
            scale: true,
            splitNumber: 2,
            axisLabel: { color: "#5c6f60", fontSize: 10 },
            splitLine: { lineStyle: { color: "rgba(143, 227, 136, 0.07)" } },
        },
        series: [{
            name: metric.label,
            type: "line",
            data: rows.map((row) => (row[metric.key] == null ? null : Number(row[metric.key]))),
            smooth: false,
            symbol: "none",
            connectNulls: false,
            lineStyle: { width: 1.6, color: metric.color },
            itemStyle: { color: metric.color },
        }],
    };

    if (state.threshold) {
        const lines = thresholdLines(metric);
        if (lines.length) {
            option.series[0].markLine = {
                symbol: "none",
                silent: true,
                animation: false,
                data: lines,
            };
        }
    }
    return option;
}

function renderTrendCharts() {
    if (!state.historyCharts.length) return;
    const rows = state.historyRows;
    state.historyCharts.forEach(({ key, metric, instance }) => {
        instance.setOption(trendChartOption(metric, rows), true);
        const empty = document.getElementById(`trend-empty-${key}`);
        if (empty) empty.hidden = rows.some((row) => row[key] != null);
    });
}

function disposeTrendCharts() {
    state.historyCharts.forEach(({ instance }) => instance.dispose());
    state.historyCharts = [];
}

function resizeTrendCharts() {
    state.historyCharts.forEach(({ instance }) => instance.resize());
}

function bindTrendPointer() {
    const grid = document.getElementById("trend-grid");
    if (!grid || grid.dataset.pointerBound === "1") return;
    grid.dataset.pointerBound = "1";
    grid.addEventListener("mousemove", handleTrendPointer);
    grid.addEventListener("click", handleTrendPointer);
    grid.addEventListener("mouseleave", hideTrendPointer);
}

function handleTrendPointer(event) {
    const cell = event.target.closest(".trend-cell");
    const chartEl = cell && cell.querySelector(".trend-chart");
    if (!chartEl || !state.historyRows.length) return;

    const entry = state.historyCharts.find((item) => item.key === cell.dataset.metric);
    if (!entry) return;

    const rect = chartEl.getBoundingClientRect();
    const raw = entry.instance.convertFromPixel(
        { seriesIndex: 0 },
        [event.clientX - rect.left, event.clientY - rect.top]
    );
    const rawIndex = Array.isArray(raw) ? raw[0] : raw;
    if (!Number.isFinite(rawIndex)) return;

    const index = Math.max(0, Math.min(state.historyRows.length - 1, Math.round(rawIndex)));
    const px = entry.instance.convertToPixel({ xAxisIndex: 0 }, index);
    if (!Number.isFinite(px) || !rect.width) return;

    const percent = Math.max(0, Math.min(100, (px / rect.width) * 100));
    document.querySelectorAll("#trend-grid .trend-crosshair").forEach((line) => {
        line.hidden = false;
        line.style.left = `${percent}%`;
    });
    showTrendTooltip(state.historyRows[index], event);
}

function showTrendTooltip(row, event) {
    const tip = document.getElementById("trend-hover-tip");
    const grid = document.getElementById("trend-grid");
    if (!tip || !grid || !row) return;

    const lines = METRICS.map((metric) => {
        const raw = row[metric.key];
        const value = raw == null ? "无数据" : `${Number(raw).toFixed(metric.decimals)}${metric.unit}`;
        return `<span class="tt-row"><i style="background:${metric.color}"></i>${metric.label}<b>${value}</b></span>`;
    }).join("");
    tip.innerHTML = `<strong>${row.server_time}</strong>${lines}`;
    tip.hidden = false;

    const gridRect = grid.getBoundingClientRect();
    const maxLeft = gridRect.width - tip.offsetWidth - 8;
    const maxTop = gridRect.height - tip.offsetHeight - 8;
    const left = Math.max(8, Math.min(maxLeft, event.clientX - gridRect.left + 12));
    const top = Math.max(8, Math.min(maxTop, event.clientY - gridRect.top + 12));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
}

function hideTrendPointer() {
    document.querySelectorAll("#trend-grid .trend-crosshair").forEach((line) => {
        line.hidden = true;
    });
    const tip = document.getElementById("trend-hover-tip");
    if (tip) tip.hidden = true;
}

/* ── 渲染：历史趋势主图 ────────────────────── */

function initChart() {
    if (!window.echarts) {
        const el = document.getElementById("history-chart");
        if (el) el.innerHTML = '<div class="empty-state" style="margin-top:180px">图表组件加载失败，请检查网络后刷新页面</div>';
        return;
    }
    if (state.chart) {
        state.chart.resize();
        return;
    }
    const el = document.getElementById("history-chart");
    // 历史趋势默认不在激活视图内，容器无尺寸时先跳过，切到该视图后再初始化
    if (!el || !el.clientWidth) return;
    state.chart = echarts.init(el);
}

/* ── 历史趋势图表初始化（trend.html 使用） ──── */

function renderChart() {
    if (!state.chart) return;

    const rows = state.historyRows;
    if (!rows.length) {
        state.chart.setOption({
            backgroundColor: "transparent",
            title: {
                text: "当前范围暂无历史数据",
                left: "center",
                top: "middle",
                textStyle: { color: "#5c6f60", fontSize: 15, fontWeight: "normal" },
            },
            xAxis: { show: false },
            yAxis: [{ show: false }, { show: false }, { show: false }],
            series: [],
        }, true);
        return;
    }

    const xAxis = rows.map((item) => item.server_time);
    const visible = METRICS.filter((metric) => !state.hiddenMetrics.has(metric.key));

    const series = visible.map((metric) => {
        const serie = {
            name: metric.label,
            type: "line",
            smooth: true,
            symbol: "none",
            yAxisIndex: metric.axis,
            lineStyle: { width: 2, color: metric.color },
            itemStyle: { color: metric.color },
            emphasis: { focus: "series" },
            areaStyle: {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: hexA(metric.color, 0.22) },
                    { offset: 1, color: hexA(metric.color, 0.01) },
                ]),
            },
            data: rows.map((item) => item[metric.key]),
        };

        if (state.threshold) {
            const lines = thresholdLines(metric);
            if (lines.length) {
                serie.markLine = {
                    symbol: "none",
                    silent: true,
                    animation: false,
                    data: lines,
                };
            }
        }
        return serie;
    });

    state.chart.setOption({
        backgroundColor: "transparent",
        animationDuration: 400,
        tooltip: {
            trigger: "axis",
            backgroundColor: "rgba(16, 24, 19, 0.94)",
            borderColor: "rgba(143, 227, 136, 0.2)",
            textStyle: { color: "#e8f1e6", fontSize: 12 },
            axisPointer: { lineStyle: { color: "rgba(143, 227, 136, 0.35)" } },
        },
        legend: {
            show: false,
        },
        grid: { left: "3%", right: "7%", top: 44, bottom: 76, containLabel: true },
        dataZoom: [
            { type: "inside", start: 0, end: 100 },
            { type: "slider", bottom: 18, height: 20, borderColor: "rgba(143,227,136,0.15)", backgroundColor: "rgba(255,255,255,0.03)", fillerColor: "rgba(143,227,136,0.12)", textStyle: { color: "#5c6f60" } },
        ],
        xAxis: {
            type: "category",
            data: xAxis,
            boundaryGap: false,
            axisLabel: { color: "#5c6f60", fontSize: 11, rotate: 30, fontFamily: "JetBrains Mono, monospace" },
            axisLine: { lineStyle: { color: "rgba(143, 227, 136, 0.14)" } },
            axisTick: { show: false },
        },
        yAxis: [
            {
                type: "value",
                name: "%",
                nameTextStyle: { color: "#5c6f60" },
                min: 0,
                max: 100,
                axisLabel: { color: "#5c6f60", fontSize: 11, fontFamily: "JetBrains Mono, monospace" },
                splitLine: { lineStyle: { color: "rgba(143, 227, 136, 0.07)" } },
            },
            {
                type: "value",
                name: "°C",
                nameTextStyle: { color: "#5c6f60" },
                scale: true,
                axisLabel: { color: "#5c6f60", fontSize: 11, fontFamily: "JetBrains Mono, monospace" },
                splitLine: { show: false },
            },
            {
                type: "value",
                name: "ppm",
                nameTextStyle: { color: "#5c6f60" },
                scale: true,
                position: "right",
                axisLabel: { color: "#5c6f60", fontSize: 11, fontFamily: "JetBrains Mono, monospace" },
                splitLine: { show: false },
            },
        ],
        series,
    }, true);
}

function thresholdLines(metric) {
    const t = state.threshold;
    const mk = (value, name) => ({
        yAxis: value,
        yAxisIndex: metric.axis,
        lineStyle: { color: metric.color, type: "dashed", width: 1, opacity: 0.55 },
        label: {
            formatter: name,
            position: "insideEndTop",
            color: metric.color,
            fontSize: 10,
            opacity: 0.85,
        },
    });

    switch (metric.key) {
        case "soil_humidity":
            return [mk(t.soil_humidity_min, "土壤下限"), mk(t.soil_humidity_max, "土壤上限")];
        case "env_temperature":
            return [mk(t.env_temp_min, "温度下限"), mk(t.env_temp_max, "温度上限")];
        case "env_humidity":
            return [mk(t.env_humidity_min, "湿度下限"), mk(t.env_humidity_max, "湿度上限")];
        case "brightness":
            return [mk(t.brightness_min, "补光下限"), mk(t.brightness_max, "补光上限")];
        case "co2_ppm":
            return [mk(t.co2_min, "CO₂下限"), mk(t.co2_max, "CO₂上限")];
        default:
            return [];
    }
}

function applyHistory(rows) {
    state.historyRows = rows;
    if (currentPage === "trend") {
        updateTrendCells(rows);
        renderTrendCharts();
        renderTrendStats(rows);
        return;
    }
    renderSparklines();
    renderThresholdBars(latestValues());
}

const RANGE_GRANULARITY_LABELS = {
    raw: "原始采样",
    "1m": "每 1 分钟均值",
    "10m": "每 10 分钟均值",
    "1h": "每 1 小时均值",
    "1d": "每 1 天均值",
};

function renderRangeHint(granularity, win) {
    if (!has("range-hint") || !win) return;
    state.historyEffectiveGranularity = granularity;
    const label = RANGE_GRANULARITY_LABELS[granularity] || granularity;
    const start = win.startValue.replace("T", " ");
    const end = win.endValue.replace("T", " ");
    document.getElementById("range-hint").textContent = `${label} · ${start} ~ ${end}`;
}

/* ── 渲染：统计 / 分析 ─────────────────────── */

function applySummary(summary) {
    const analysisList = document.getElementById("analysis-list");
    if (!analysisList) return;

    const metrics = summary.metrics || {};

    setInsight("summary-temp", metrics.env_temperature, "°C", summary.trend?.env_temperature);
    setInsight("summary-humidity", metrics.env_humidity, "%", summary.trend?.env_humidity);
    setInsight("summary-soil", metrics.soil_humidity, "%", summary.trend?.soil_humidity);
    setInsight("summary-brightness", metrics.brightness, "%", summary.trend?.brightness);
    setInsight("summary-co2", metrics.co2_ppm, "ppm", summary.trend?.co2_ppm);

    if (!summary.sample_count) {
        analysisList.innerHTML = '<div class="empty-state">当前范围暂无可分析数据</div>';
        return;
    }

    analysisList.innerHTML = METRICS.map((metric) => {
        const item = metrics[metric.key];
        const trend = summary.trend?.[metric.key];
        return `
            <article class="analysis-item">
                <strong style="color:${metric.color}">${metric.label}</strong>
                <span>平均值: ${item?.avg ?? "--"}${metric.unit}</span>
                <span>最小 / 最大: ${item?.min ?? "--"}${metric.unit} / ${item?.max ?? "--"}${metric.unit}</span>
                <span>最新值: ${item?.latest ?? "--"}${metric.unit}</span>
                <span>趋势: ${formatTrendLabel(trend)}</span>
            </article>
        `;
    }).join("");
}

function setInsight(id, metric, suffix, trend) {
    const valueEl = document.getElementById(id);
    const detailEl = document.getElementById(`${id}-detail`);
    if (!valueEl || !detailEl) return;

    if (!metric || metric.avg == null) {
        valueEl.textContent = "--";
        detailEl.textContent = "等待统计数据";
        return;
    }

    valueEl.textContent = `${metric.avg}${suffix}`;
    detailEl.textContent = `范围 ${metric.min}${suffix} ~ ${metric.max}${suffix} · 趋势 ${formatTrendLabel(trend)}`;
}

/* ── 渲染：告警 ───────────────────────────── */

function renderActiveAlerts(alerts) {
    const container = document.getElementById("alert-list");
    if (!container) return;
    if (!alerts.length) {
        container.innerHTML = '<div class="empty-state">暂无告警，作物生长状态良好</div>';
        return;
    }

    const meta = Object.fromEntries(METRICS.map((metric) => [metric.key, metric]));
    container.innerHTML = alerts.map((alert) => {
        const metric = meta[alert.metric];
        return `
            <article class="alert-item">
                <strong>${alert.message}</strong>
                <span>当前值: ${alert.current}${metric?.unit || ""} ／ 阈值: ${alert.direction === "low" ? "低于" : "高于"} ${alert.threshold}${metric?.unit || ""}</span>
            </article>
        `;
    }).join("");
}

function applyAlertHistory(rows) {
    const container = document.getElementById("alert-history-list");
    if (!container) return;
    if (!rows.length) {
        container.innerHTML = '<div class="empty-state">暂无告警事件</div>';
        return;
    }

    const meta = Object.fromEntries(METRICS.map((metric) => [metric.key, metric]));
    container.innerHTML = rows.map((item) => {
        const metric = meta[item.metric] || { unit: "" };
        const tag = item.status === "active"
            ? '<span class="status-tag active">进行中</span>'
            : '<span class="status-tag resolved">已恢复</span>';
        return `
            <article class="history-item">
                <div class="row">
                    <strong>${item.message}</strong>
                    ${tag}
                </div>
                <div class="row"><span>当前值 / 阈值</span><span>${item.current_value}${metric.unit} / ${item.threshold_value}${metric.unit}（${item.direction === "low" ? "低于" : "高于"}）</span></div>
                <div class="row"><span>开始时间</span><span>${item.started_at || "--"}</span></div>
                <div class="row"><span>结束时间</span><span>${item.resolved_at || "未恢复"}</span></div>
                <div class="row"><span>持续时长</span><span>${formatDuration(item.duration_seconds)}</span></div>
            </article>
        `;
    }).join("");
}

/* ── 告警主动提醒 ─────────────────────────── */

function startAlertPoll() {
    if (state.alertPollTimer) return;
    pollAlerts();
    state.alertPollTimer = window.setInterval(pollAlerts, ALERT_POLL_MS);
}

async function pollAlerts() {
    const result = await apiGet("/alerts", { status: "active", limit: 200 });
    if (!result.ok) return;

    const rows = result.payload.data || [];

    if (!state.alertSeenInitialized) {
        markAlertsSeen(rows);
        state.alertSeenInitialized = true;
        hideAlertBanner();
        updateAlertUnread(rows);
        return;
    }

    const unseen = rows.filter((row) => !state.seenAlertIds.has(row.id));
    if (unseen.length) showAlertBanner(unseen);
    updateAlertUnread(rows);
}

function showAlertBanner(unseen) {
    state.pendingAlerts = unseen;
    document.getElementById("alert-banner-detail").textContent =
        `${unseen[0].message}${unseen.length > 1 ? `（共 ${unseen.length} 条）` : ""}`;
    document.getElementById("alert-banner").hidden = false;
}

function hideAlertBanner() {
    document.getElementById("alert-banner").hidden = true;
}

function updateAlertUnread(rows) {
    const unseen = rows.filter((row) => !state.seenAlertIds.has(row.id));
    const badge = document.getElementById("alert-unread-count");
    if (!badge) return;
    badge.textContent = String(unseen.length);
    badge.hidden = unseen.length === 0;
}

function markAlertsSeen(rows) {
    rows.forEach((row) => state.seenAlertIds.add(row.id));
    const ids = Array.from(state.seenAlertIds).slice(-500);
    state.seenAlertIds = new Set(ids);
    localStorage.setItem(SEEN_ALERTS_KEY, JSON.stringify(ids));
    updateAlertUnread(rows);
}

async function viewAlertsFromBanner() {
    const alerts = state.pendingAlerts || [];
    if (alerts.length && alerts[0].device_id && alerts[0].device_id !== state.selectedDeviceId) {
        state.selectedDeviceId = alerts[0].device_id;
        renderDeviceSelect();
        await refreshDashboard({ silent: true });
    }
    markAlertsSeen(alerts);
    state.pendingAlerts = [];
    hideAlertBanner();
    navigateTo("alert.html");
}

function closeAlertBanner() {
    markAlertsSeen(state.pendingAlerts || []);
    state.pendingAlerts = [];
    hideAlertBanner();
}

/* ── 渲染：阈值历史 / 设备档案 ─────────────── */

function applyThresholdHistory(rows) {
    const container = document.getElementById("threshold-history-list");
    if (!container) return;
    if (!rows.length) {
        container.innerHTML = '<div class="empty-state">暂无阈值记录</div>';
        return;
    }

    container.innerHTML = rows.map((item) => `
        <article class="history-item">
            <div class="row"><strong>${item.updated_time || "--"}</strong><span>v${rows.indexOf(item) + 1}</span></div>
            <div class="row"><span>土壤湿度</span><span>${item.soil_humidity_min} ~ ${item.soil_humidity_max}%</span></div>
            <div class="row"><span>环境温度</span><span>${item.env_temp_min} ~ ${item.env_temp_max}°C</span></div>
            <div class="row"><span>环境湿度</span><span>${item.env_humidity_min} ~ ${item.env_humidity_max}%</span></div>
            <div class="row"><span>补光范围</span><span>${item.brightness_min}% ~ ${item.brightness_max}%</span></div>
            <div class="row"><span>CO₂ 浓度</span><span>${item.co2_min} ~ ${item.co2_max} ppm</span></div>
            <div class="row"><span>浇水安全</span><span>${item.pump_max_run_seconds}s / 冷却 ${item.pump_cooldown_seconds}s</span></div>
        </article>
    `).join("");
}

function renderDeviceProfile(device) {
    const meta = document.getElementById("device-meta");
    if (!meta) return;
    document.getElementById("device-name").value = device?.display_name || "";
    document.getElementById("device-location").value = device?.location || "";
    document.getElementById("device-note").value = device?.note || "";
    document.getElementById("device-enabled").checked = device ? Boolean(device.enabled) : true;

    if (!device) {
        meta.innerHTML = "";
        return;
    }

    meta.innerHTML = `
        <div class="meta-cell"><span>设备 ID</span><strong>${device.device_id}</strong></div>
        <div class="meta-cell"><span>最后上报</span><strong>${device.last_upload_time || "--"}</strong></div>
        <div class="meta-cell"><span>累计样本</span><strong>${device.sample_count ?? 0}</strong></div>
        <div class="meta-cell"><span>档案更新</span><strong>${device.updated_at || "--"}</strong></div>
    `;
}

/* ── 写操作 ───────────────────────────────── */

async function updateThreshold() {
    const payload = {
        soil_humidity_min: Number.parseFloat(document.getElementById("soil-min").value),
        soil_humidity_max: Number.parseFloat(document.getElementById("soil-max").value),
        env_temp_min: Number.parseFloat(document.getElementById("temp-min").value),
        env_temp_max: Number.parseFloat(document.getElementById("temp-max").value),
        env_humidity_min: Number.parseFloat(document.getElementById("humidity-min").value),
        env_humidity_max: Number.parseFloat(document.getElementById("humidity-max").value),
        brightness_min: Number.parseInt(document.getElementById("brightness-min").value, 10),
        brightness_max: Number.parseInt(document.getElementById("brightness-max").value, 10),
        co2_min: Number.parseInt(document.getElementById("co2-min").value, 10),
        co2_max: Number.parseInt(document.getElementById("co2-max").value, 10),
        pump_max_run_seconds: Number.parseInt(document.getElementById("pump-run").value, 10),
        pump_cooldown_seconds: Number.parseInt(document.getElementById("pump-cooldown").value, 10),
    };

    if (Object.values(payload).some((value) => !Number.isFinite(value))) {
        showToast("请完整填写所有阈值（数字）", "error");
        return;
    }
    if (payload.soil_humidity_min >= payload.soil_humidity_max) {
        showToast("土壤湿度最小值必须小于最大值", "error");
        return;
    }
    if (payload.env_temp_min >= payload.env_temp_max) {
        showToast("环境温度最小值必须小于最大值", "error");
        return;
    }
    if (payload.env_humidity_min >= payload.env_humidity_max) {
        showToast("环境湿度最小值必须小于最大值", "error");
        return;
    }
    if (payload.co2_min >= payload.co2_max) {
        showToast("CO₂ 最小值必须小于最大值", "error");
        return;
    }
    if (payload.brightness_min >= payload.brightness_max) {
        showToast("补光下限必须小于上限", "error");
        return;
    }
    if (!(payload.pump_max_run_seconds >= 5 && payload.pump_max_run_seconds <= 3600)) {
        showToast("单次最长浇水时间必须在 5 到 3600 秒之间", "error");
        return;
    }
    if (!(payload.pump_cooldown_seconds >= 0 && payload.pump_cooldown_seconds <= 86400)) {
        showToast("冷却间隔必须在 0 到 86400 秒之间", "error");
        return;
    }
    if (!isPercentRange(payload.soil_humidity_min, payload.soil_humidity_max)
        || !isPercentRange(payload.env_humidity_min, payload.env_humidity_max)
        || !isPercentValue(payload.brightness_min)
        || !isPercentValue(payload.brightness_max)) {
        showToast("百分比类阈值必须在 0 到 100 之间", "error");
        return;
    }
    if (!(payload.co2_min >= 0 && payload.co2_min <= 10000)
        || !(payload.co2_max >= 0 && payload.co2_max <= 10000)) {
        showToast("CO₂ 阈值必须在 0 到 10000 之间", "error");
        return;
    }

    try {
        await apiSend("/threshold/update", "POST", payload);
        await refreshDashboard({ silent: true });
        showToast("阈值更新成功");
    } catch (error) {
        showToast(error.message, "error");
    }
}

async function updateDeviceProfile() {
    if (!state.selectedDeviceId) {
        showToast("当前没有可编辑的设备", "error");
        return;
    }

    const payload = {
        display_name: document.getElementById("device-name").value.trim(),
        location: document.getElementById("device-location").value.trim(),
        note: document.getElementById("device-note").value.trim(),
        enabled: document.getElementById("device-enabled").checked,
    };

    try {
        await apiSend(`/devices/${encodeURIComponent(state.selectedDeviceId)}`, "PUT", payload);
        await loadDevices();
        await refreshDashboard({ silent: true });
        showToast("设备档案已更新");
    } catch (error) {
        showToast(error.message, "error");
    }
}

/* ── CSV 导出 ─────────────────────────────── */

function exportHistoryCsv() {
    if (!state.historyRows.length) {
        showToast("当前没有可导出的历史数据", "error");
        return;
    }

    const headers = ["server_time", "device_id", "soil_humidity", "env_temperature", "env_humidity", "brightness", "co2_ppm", "sample_count", "timestamp"];
    const lines = [
        headers.join(","),
        ...state.historyRows.map((row) => headers.map((key) => row[key] ?? "").join(",")),
    ];

    const blob = new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `history-${state.selectedDeviceId || "device"}-${Date.now()}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);

    showToast("历史数据已导出");
}

/* ── 数据报表 ─────────────────────────────── */

function setupReport() {
    if (!has("report-table")) return;
    setReportRangeDefaults();
    document.querySelectorAll("#report-granularity .chip").forEach((chip) => {
        chip.addEventListener("click", () => {
            state.reportGranularity = chip.dataset.granularity;
            document.querySelectorAll("#report-granularity .chip").forEach((item) => {
                item.classList.toggle("is-active", item === chip);
            });
            setReportRangeDefaults();
            refreshReport();
        });
    });
    document.getElementById("report-refresh").addEventListener("click", refreshReport);
    document.getElementById("report-export").addEventListener("click", exportReportCsv);
}

function toDateInput(date) {
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function setReportRangeDefaults() {
    if (!has("report-start")) return;
    const now = new Date();
    let start;
    if (state.reportGranularity === "month") {
        start = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    } else {
        start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
    }
    document.getElementById("report-start").value = toDateInput(start);
    document.getElementById("report-end").value = toDateInput(now);
}

async function refreshReport() {
    if (!has("report-start")) return;
    if (!state.selectedDeviceId) {
        applyReport([]);
        return;
    }
    const start = document.getElementById("report-start").value;
    const end = document.getElementById("report-end").value;
    if (!start || !end) return;

    const result = await apiGet("/report/summary", {
        device_id: state.selectedDeviceId,
        granularity: state.reportGranularity,
        start_time: `${start} 00:00:00`,
        end_time: `${end} 23:59:59`,
    });
    if (!result.ok) {
        showToast(result.msg, "error");
        return;
    }
    state.reportRows = result.payload.data?.rows || [];
    applyReport(state.reportRows);
}

function applyReport(rows) {
    const table = document.getElementById("report-table");
    if (!table) return;
    const head = table.querySelector("thead");
    const body = table.querySelector("tbody");

    head.innerHTML = `
        <tr>
            <th rowspan="2">周期</th>
            <th rowspan="2">样本数</th>
            ${REPORT_METRICS.map((metric) => `<th colspan="3">${metric.label} (${metric.unit})</th>`).join("")}
            <th rowspan="2">告警次数</th>
        </tr>
        <tr>${REPORT_METRICS.map(() => "<th>均值</th><th>最小</th><th>最大</th>").join("")}</tr>
    `;

    if (!rows.length) {
        body.innerHTML = `<tr><td colspan="${2 + REPORT_METRICS.length * 3 + 1}" class="empty-state">当前范围暂无数据</td></tr>`;
        return;
    }

    body.innerHTML = rows.map((row) => {
        const cells = REPORT_METRICS.map((metric) => {
            const value = row[metric.key];
            if (!value) return "<td>--</td><td>--</td><td>--</td>";
            return `<td>${value.avg}</td><td>${value.min}</td><td>${value.max}</td>`;
        }).join("");
        return `<tr><td>${row.period}</td><td>${row.sample_count}</td>${cells}<td>${row.alert_count}</td></tr>`;
    }).join("");
}

function exportReportCsv() {
    if (!state.reportRows.length) {
        showToast("当前没有可导出的报表数据", "error");
        return;
    }

    const headers = ["周期", "样本数"];
    REPORT_METRICS.forEach((metric) => {
        headers.push(
            `${metric.label}均值(${metric.unit})`,
            `${metric.label}最小(${metric.unit})`,
            `${metric.label}最大(${metric.unit})`,
        );
    });
    headers.push("告警次数");

    const lines = [headers.join(",")];
    state.reportRows.forEach((row) => {
        const cells = [row.period, row.sample_count];
        REPORT_METRICS.forEach((metric) => {
            const value = row[metric.key];
            cells.push(value ? value.avg : "", value ? value.min : "", value ? value.max : "");
        });
        cells.push(row.alert_count);
        lines.push(cells.join(","));
    });

    const blob = new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    const start = document.getElementById("report-start").value;
    const end = document.getElementById("report-end").value;
    anchor.href = url;
    anchor.download = `report-${state.selectedDeviceId || "device"}-${state.reportGranularity}-${start}_${end}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
    showToast("报表已导出");
}

/* ── 自动刷新 / 时钟 / 工具 ────────────────── */

function scheduleAutoRefresh() {
    if (state.refreshTimer) {
        clearInterval(state.refreshTimer);
        state.refreshTimer = null;
    }
    restartProgress();

    if (!state.refreshIntervalMs) return;

    state.refreshTimer = window.setInterval(async () => {
        await refreshDashboard({ silent: true });
        restartProgress();
    }, state.refreshIntervalMs);
}

function restartProgress() {
    const bar = document.getElementById("refresh-progress");
    bar.classList.remove("is-running");
    bar.style.transition = "none";
    bar.style.width = "0";

    if (!state.refreshIntervalMs) return;

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            bar.style.transition = `width ${state.refreshIntervalMs}ms linear`;
            bar.style.width = "100%";
            bar.classList.add("is-running");
        });
    });
}

function startClock() {
    const tick = () => {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        document.getElementById("clock-time").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        document.getElementById("clock-date").textContent =
            `${now.getFullYear()}年${pad(now.getMonth() + 1)}月${pad(now.getDate())}日 周${"日一二三四五六"[now.getDay()]}`;
    };
    tick();
    window.setInterval(tick, 1000);
}

function renderEmptyDashboard() {
    state.device = null;
    setConnectionState("device_offline");

    const setText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };
    const setHtml = (id, html) => {
        const el = document.getElementById(id);
        if (el) el.innerHTML = html;
    };

    setText("last-upload-time", "--");
    setText("sample-count", "0");
    setText("current-range-label", getRangeLabel(state.historyHours));
    setHtml("hero-badges", '<span class="badge">等待设备接入</span>');

    setText("active-alert-count", "0");
    const badge = document.getElementById("active-alert-count");
    if (badge) badge.classList.remove("has-alert");

    setHtml("alert-list", '<div class="empty-state">暂无告警</div>');
    setHtml("alert-history-list", '<div class="empty-state">暂无告警事件</div>');
    setHtml("threshold-history-list", '<div class="empty-state">暂无阈值记录</div>');
    setHtml("analysis-list", '<div class="empty-state">等待统计分析</div>');

    renderDeviceProfile(null);
    applyRealtime(null, []);
    applyHistory([]);

    ["summary-temp", "summary-humidity", "summary-soil", "summary-brightness", "summary-co2"].forEach((id) => {
        setText(id, "--");
        setText(`${id}-detail`, "等待统计数据");
    });
}

function setRangeButtonState(hours) {
    document.querySelectorAll(".range-btn").forEach((button) => {
        button.classList.toggle("is-active", Number.parseInt(button.dataset.hours, 10) === hours);
    });
}

function formatTrendLabel(trend) {
    if (!trend) return "无数据";
    if (trend.label === "rising") return `上升 (${trend.delta})`;
    if (trend.label === "falling") return `下降 (${trend.delta})`;
    return `稳定 (${trend.delta})`;
}

function isPercentValue(value) {
    return Number.isFinite(value) && value >= 0 && value <= 100;
}

function isPercentRange(min, max) {
    return isPercentValue(min) && isPercentValue(max);
}

function formatDuration(seconds) {
    const value = Number.parseInt(seconds, 10);
    if (!Number.isFinite(value) || value < 0) return "--";
    if (value < 60) return `${value} 秒`;
    if (value < 3600) return `${Math.floor(value / 60)} 分 ${value % 60} 秒`;
    return `${Math.floor(value / 3600)} 小时 ${Math.floor((value % 3600) / 60)} 分`;
}

function pad2(value) {
    return String(value).padStart(2, "0");
}

function toDateTimeInput(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function toApiTime(value) {
    return `${value.replace("T", " ")}:00`;
}

function currentTrendWindow() {
    if (state.historyPreset && state.historyAtLatest) {
        const hours = TREND_PRESETS[state.historyPreset];
        const end = new Date();
        const start = new Date(end.getTime() - hours * 3600 * 1000);
        return { startValue: toDateTimeInput(start), endValue: toDateTimeInput(end) };
    }
    return { startValue: state.historyStart, endValue: state.historyEnd };
}

function formatRangeTime(value) {
    return value ? `${value.slice(5, 10)} ${value.slice(11, 16)}` : "--";
}

function renderTrendRangeLabel(win) {
    const el = document.getElementById("history-range-label");
    if (!el) return;
    if (!win || !win.startValue || !win.endValue) {
        el.textContent = "--";
        return;
    }
    el.textContent = `${formatRangeTime(win.startValue)} → ${formatRangeTime(win.endValue)}`;
}

function updateGranularityLabel() {
    const el = document.getElementById("granularity-current");
    if (!el) return;
    el.textContent = GRANULARITY_SHORT_LABELS[state.historyEffectiveGranularity] || state.historyEffectiveGranularity;
}

function syncTrendControls() {
    const win = currentTrendWindow();
    state.historyStart = win.startValue;
    state.historyEnd = win.endValue;
    renderTrendRangeLabel(win);

    document.querySelectorAll("#history-range .range-btn").forEach((button) => {
        button.classList.toggle(
            "is-active",
            state.historyAtLatest && button.dataset.preset === state.historyPreset
        );
    });

    const latest = document.getElementById("history-latest");
    if (latest) latest.hidden = state.historyAtLatest;
    const next = document.getElementById("history-next");
    if (next) next.disabled = state.historyAtLatest;

    document.querySelectorAll("#granularity-menu .granularity-item").forEach((item) => {
        item.classList.toggle("is-active", item.dataset.granularity === state.historyGranularity);
    });
    updateGranularityLabel();

    const startInput = document.getElementById("history-start");
    const endInput = document.getElementById("history-end");
    if (startInput) startInput.value = win.startValue;
    if (endInput) endInput.value = win.endValue;
}

function closeTrendPopovers() {
    const pop = document.getElementById("range-popover");
    if (pop) pop.hidden = true;
    const toggle = document.getElementById("custom-range-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    const menu = document.getElementById("granularity-menu");
    if (menu) menu.hidden = true;
    const granularityToggle = document.getElementById("granularity-toggle");
    if (granularityToggle) granularityToggle.setAttribute("aria-expanded", "false");
}

function toggleCustomRange(force) {
    const pop = document.getElementById("range-popover");
    const toggle = document.getElementById("custom-range-toggle");
    if (!pop || !toggle) return;

    const open = force ?? pop.hidden;
    if (open) {
        const win = currentTrendWindow();
        const startInput = document.getElementById("history-start");
        const endInput = document.getElementById("history-end");
        if (startInput) startInput.value = win.startValue;
        if (endInput) endInput.value = win.endValue;
        toggleGranularityMenu(false);
    }
    pop.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
}

function toggleGranularityMenu(force) {
    const menu = document.getElementById("granularity-menu");
    const toggle = document.getElementById("granularity-toggle");
    if (!menu || !toggle) return;

    const open = force ?? menu.hidden;
    if (open) toggleCustomRange(false);
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
}

async function setTrendPreset(preset) {
    if (!TREND_PRESETS[preset]) return;
    state.historyPreset = preset;
    state.historyLastPreset = preset;
    state.historyAtLatest = true;
    syncTrendControls();
    await refreshTrendHistory();
}

async function applyCustomTrendRange() {
    const startInput = document.getElementById("history-start");
    const endInput = document.getElementById("history-end");
    if (!startInput || !endInput) return;

    const start = startInput.value;
    const end = endInput.value;
    if (!start || !end) {
        showToast("请填写起止时间", "error");
        return;
    }
    if (start >= end) {
        showToast("起始时间必须早于结束时间", "error");
        return;
    }

    state.historyStart = start;
    state.historyEnd = end;
    state.historyPreset = null;
    state.historyAtLatest = false;
    toggleCustomRange(false);
    syncTrendControls();
    await refreshTrendHistory();
}

async function shiftTrendWindow(direction) {
    const win = currentTrendWindow();
    if (!win.startValue || !win.endValue) return;

    const start = new Date(win.startValue);
    const end = new Date(win.endValue);
    const span = end.getTime() - start.getTime();
    if (!Number.isFinite(span) || span <= 0) return;

    state.historyStart = toDateTimeInput(new Date(start.getTime() + direction * span));
    state.historyEnd = toDateTimeInput(new Date(end.getTime() + direction * span));
    state.historyPreset = null;
    state.historyAtLatest = false;
    syncTrendControls();
    await refreshTrendHistory();
}

async function backToLatestTrend() {
    state.historyPreset = state.historyLastPreset || "3d";
    state.historyAtLatest = true;
    syncTrendControls();
    await refreshTrendHistory();
}

async function selectTrendGranularity(mode) {
    if (!GRANULARITY_SHORT_LABELS[mode]) return;
    state.historyGranularity = mode;
    toggleGranularityMenu(false);
    syncTrendControls();
    await refreshTrendHistory();
}

function lastValue(rows, key) {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
        const raw = rows[i]?.[key];
        if (raw == null) continue;
        const value = Number(raw);
        if (Number.isFinite(value)) return value;
    }
    return null;
}

function updateTrendCells(rows) {
    METRICS.forEach((metric) => {
        const el = document.getElementById(`trend-latest-${metric.key}`);
        if (!el) return;
        const value = lastValue(rows, metric.key);
        el.textContent = value == null ? "--" : `${value.toFixed(metric.decimals)}${metric.unit}`;
    });
}

function computeMetricStats(rows, metric) {
    let weightedSum = 0;
    let weightSum = 0;
    let min = null;
    let minTime = null;
    let max = null;
    let maxTime = null;
    let latest = null;
    let points = 0;

    for (const row of rows) {
        const raw = row[metric.key];
        if (raw == null) continue;
        const value = Number(raw);
        if (!Number.isFinite(value)) continue;

        const weight = row.sample_count != null ? Number(row.sample_count) : 1;
        weightedSum += value * weight;
        weightSum += weight;
        points += 1;

        if (min === null || value < min) {
            min = value;
            minTime = row.server_time;
        }
        if (max === null || value > max) {
            max = value;
            maxTime = row.server_time;
        }
        latest = value;
    }

    return {
        avg: weightSum ? weightedSum / weightSum : null,
        min,
        minTime,
        max,
        maxTime,
        latest,
        points,
    };
}

function formatMetricNumber(value, metric) {
    if (value == null || !Number.isFinite(Number(value))) return "--";
    return `${Number(value).toFixed(metric.decimals)}${metric.unit}`;
}

function formatStatTime(serverTime) {
    return serverTime ? serverTime.slice(5, 16) : "";
}

function renderTrendStats(rows) {
    const body = document.getElementById("trend-stats-body");
    if (!body) return;

    body.innerHTML = METRICS.map((metric) => {
        const stats = computeMetricStats(rows, metric);
        const minTime = stats.minTime
            ? `<span class="trend-stat-time">${formatStatTime(stats.minTime)}</span>`
            : "";
        const maxTime = stats.maxTime
            ? `<span class="trend-stat-time">${formatStatTime(stats.maxTime)}</span>`
            : "";
        return `
            <tr>
                <td class="trend-stat-name"><i style="background:${metric.color}"></i>${metric.label}</td>
                <td class="num">${formatMetricNumber(stats.avg, metric)}</td>
                <td class="num">${formatMetricNumber(stats.min, metric)}${minTime}</td>
                <td class="num">${formatMetricNumber(stats.max, metric)}${maxTime}</td>
                <td class="num">${formatMetricNumber(stats.latest, metric)}</td>
                <td class="num">${stats.points || "--"}</td>
            </tr>
        `;
    }).join("");
}

async function refreshTrendHistory() {
    if (!state.selectedDeviceId) return;

    const win = currentTrendWindow();
    if (!win.startValue || !win.endValue) {
        showToast("请填写起止时间", "error");
        return;
    }
    if (win.startValue >= win.endValue) {
        showToast("起始时间必须早于结束时间", "error");
        return;
    }

    state.historyRequestId += 1;
    const requestId = state.historyRequestId;
    const result = await apiGet("/data/history", {
        device_id: state.selectedDeviceId,
        start_time: toApiTime(win.startValue),
        end_time: toApiTime(win.endValue),
        granularity: state.historyGranularity,
        limit: 600,
    });
    if (requestId !== state.historyRequestId) return;
    if (!result.ok) {
        showToast(result.msg || "历史数据加载失败", "error");
        return;
    }

    state.historyEffectiveGranularity = result.payload.filters?.granularity || "raw";
    renderTrendRangeLabel(win);
    updateGranularityLabel();
    applyHistory(result.payload.data?.rows || []);
}

function getRangeLabel(hours) {
    if (hours === 1) return "近 1 小时";
    if (hours === 24) return "近 24 小时";
    if (hours === 168) return "近 7 天";
    return `近 ${hours} 小时`;
}

function hexA(hex, alpha) {
    const value = hex.replace("#", "");
    const r = Number.parseInt(value.slice(0, 2), 16);
    const g = Number.parseInt(value.slice(2, 4), 16);
    const b = Number.parseInt(value.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function showToast(message, type = "success") {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.className = `toast is-visible${type === "error" ? " is-error" : ""}`;

    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
        toast.className = "toast";
    }, 2800);
}
