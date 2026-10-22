const BASE_URL = "http://127.0.0.1:5000/api";
const TOKEN_STORAGE_KEY = "agri_iot_admin_token";

const state = {
    devices: [],
    selectedDeviceId: "",
    refreshIntervalMs: 5000,
    historyHours: 24,
    chart: null,
    historyRows: [],
    refreshTimer: null,
    toastTimer: null,
    adminToken: localStorage.getItem(TOKEN_STORAGE_KEY) || "",
};

window.addEventListener("load", async () => {
    bindEvents();
    initChart();
    restoreAdminToken();
    setRangeButtonState(state.historyHours);

    try {
        await loadDevices();
        await refreshDashboard();
        scheduleAutoRefresh();
    } catch (error) {
        console.error(error);
        showToast(error.message || "初始化失败，请检查后端服务", "error");
    }
});

function bindEvents() {
    document.getElementById("device-select").addEventListener("change", async (event) => {
        state.selectedDeviceId = event.target.value;
        await refreshDashboard();
    });

    document.getElementById("refresh-interval").addEventListener("change", (event) => {
        state.refreshIntervalMs = Number.parseInt(event.target.value, 10);
        scheduleAutoRefresh();
    });

    document.getElementById("save-token").addEventListener("click", () => {
        state.adminToken = document.getElementById("admin-token").value.trim();
        localStorage.setItem(TOKEN_STORAGE_KEY, state.adminToken);
        showToast(state.adminToken ? "管理员令牌已保存" : "管理员令牌已清空");
    });

    document.getElementById("refresh-now").addEventListener("click", async () => {
        await refreshDashboard();
        showToast("数据已刷新");
    });

    document.getElementById("export-history").addEventListener("click", exportHistoryCsv);
    document.getElementById("save-threshold").addEventListener("click", updateThreshold);
    document.getElementById("save-device").addEventListener("click", updateDeviceProfile);

    document.querySelectorAll(".range-btn").forEach((button) => {
        button.addEventListener("click", async () => {
            state.historyHours = Number.parseInt(button.dataset.hours, 10);
            setRangeButtonState(state.historyHours);
            await refreshHistory();
            await refreshSummary();
        });
    });

    window.addEventListener("resize", () => {
        if (state.chart) {
            state.chart.resize();
        }
    });
}

function restoreAdminToken() {
    document.getElementById("admin-token").value = state.adminToken;
}

function initChart() {
    state.chart = echarts.init(document.getElementById("history-chart"));
}

function getRequestHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (state.adminToken) {
        headers["X-Admin-Token"] = state.adminToken;
    }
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

async function requestJson(path, params = {}, options = {}) {
    const requestOptions = {
        ...options,
        headers: getRequestHeaders(options.headers || {}),
    };
    const response = await fetch(buildUrl(path, params), requestOptions);
    const payload = await response.json();

    if (!response.ok || payload.status !== "success") {
        throw new Error(payload.msg || "请求失败");
    }

    return payload;
}

async function loadDevices() {
    const payload = await requestJson("/devices");
    state.devices = payload.data || [];

    const select = document.getElementById("device-select");
    select.innerHTML = "";

    if (!state.devices.length) {
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "暂无设备";
        select.appendChild(option);
        select.disabled = true;
        state.selectedDeviceId = "";
        renderEmptyDashboard();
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

async function refreshDashboard() {
    if (!state.selectedDeviceId) {
        renderEmptyDashboard();
        return;
    }

    const params = { device_id: state.selectedDeviceId };
    const [
        statusPayload,
        realtimePayload,
        thresholdPayload,
        thresholdHistoryPayload,
        historyPayload,
        summaryPayload,
        alertHistoryPayload,
    ] = await Promise.all([
        requestJson("/device/status", params),
        requestJson("/data/realtime", params),
        requestJson("/threshold/get"),
        requestJson("/threshold/history", { limit: 8 }),
        requestJson("/data/history", { ...params, hours: state.historyHours, limit: 600 }),
        requestJson("/data/summary", { ...params, hours: state.historyHours }),
        requestJson("/alerts", { ...params, limit: 10, status: "all" }),
    ]);

    applyStatus(statusPayload.data);
    applyRealtime(realtimePayload.data, realtimePayload.meta?.alerts || []);
    applyThreshold(thresholdPayload.data);
    applyThresholdHistory(thresholdHistoryPayload.data || []);
    applyHistory(historyPayload.data?.rows || []);
    applySummary(summaryPayload.data);
    applyAlertHistory(alertHistoryPayload.data || []);
}

async function refreshHistory() {
    if (!state.selectedDeviceId) {
        return;
    }

    const payload = await requestJson("/data/history", {
        device_id: state.selectedDeviceId,
        hours: state.historyHours,
        limit: 600,
    });
    applyHistory(payload.data?.rows || []);
}

async function refreshSummary() {
    if (!state.selectedDeviceId) {
        return;
    }

    const [summaryPayload, statusPayload, alertHistoryPayload] = await Promise.all([
        requestJson("/data/summary", { device_id: state.selectedDeviceId, hours: state.historyHours }),
        requestJson("/device/status", { device_id: state.selectedDeviceId }),
        requestJson("/alerts", { device_id: state.selectedDeviceId, limit: 10, status: "all" }),
    ]);

    applySummary(summaryPayload.data);
    applyStatus(statusPayload.data);
    applyAlertHistory(alertHistoryPayload.data || []);
}

function applyStatus(data) {
    const alertCount = data.active_alert_count || 0;
    const device = data.device || null;
    const isOnline = data.online;

    document.getElementById("device-status").textContent = isOnline ? "在线" : "离线";
    document.getElementById("device-status-detail").textContent = isOnline
        ? `最近 ${data.seconds_since_last_upload} 秒内有上报`
        : `已超过 ${data.seconds_since_last_upload} 秒未上报`;
    document.getElementById("last-upload-time").textContent = data.last_upload_time || "--";
    document.getElementById("device-label").textContent = device
        ? `${device.display_name || device.device_id} / ${device.device_id}`
        : "暂无设备";
    document.getElementById("active-alert-count").textContent = String(alertCount);
    document.getElementById("active-alert-summary").textContent = alertCount
        ? `当前有 ${alertCount} 条告警`
        : "暂无告警";
    document.getElementById("sample-count").textContent = String(data.sample_count || 0);
    document.getElementById("current-range-label").textContent = `当前图表范围: ${getRangeLabel(state.historyHours)}`;

    renderDeviceProfile(device);
    renderActiveAlerts(data.alerts || []);
}

function applyRealtime(data, alerts) {
    document.getElementById("soil-humidity-value").textContent = `${formatNumber(data.soil_humidity)}%`;
    document.getElementById("env-temp-value").textContent = `${formatNumber(data.env_temperature)}℃`;
    document.getElementById("env-humidity-value").textContent = `${formatNumber(data.env_humidity)}%`;
    document.getElementById("brightness-value").textContent = `${formatInteger(data.brightness)}%`;

    const activeMetrics = new Set(alerts.map((item) => item.metric));
    document.querySelectorAll(".metric-card").forEach((card) => {
        card.classList.toggle("is-alert", activeMetrics.has(card.dataset.metric));
    });
}

function applyThreshold(threshold) {
    document.getElementById("soil-min").value = threshold.soil_humidity_min;
    document.getElementById("soil-max").value = threshold.soil_humidity_max;
    document.getElementById("temp-min").value = threshold.env_temp_min;
    document.getElementById("temp-max").value = threshold.env_temp_max;
    document.getElementById("humidity-min").value = threshold.env_humidity_min;
    document.getElementById("humidity-max").value = threshold.env_humidity_max;
    document.getElementById("brightness-min").value = threshold.brightness_min;

    document.getElementById("soil-threshold-desc").textContent = `阈值: ${threshold.soil_humidity_min} ~ ${threshold.soil_humidity_max}%`;
    document.getElementById("temp-threshold-desc").textContent = `阈值: ${threshold.env_temp_min} ~ ${threshold.env_temp_max}°C`;
    document.getElementById("humidity-threshold-desc").textContent = `阈值: ${threshold.env_humidity_min} ~ ${threshold.env_humidity_max}%`;
    document.getElementById("brightness-threshold-desc").textContent = `补光阈值: ≤ ${threshold.brightness_min}%`;
    document.getElementById("threshold-updated-time").textContent = `最近阈值更新时间: ${threshold.updated_time || "--"}`;
}

function applyThresholdHistory(rows) {
    const container = document.getElementById("threshold-history-list");
    if (!rows.length) {
        container.className = "history-list empty-state";
        container.textContent = "暂无阈值记录";
        return;
    }

    container.className = "history-list";
    container.innerHTML = rows.map((item) => `
        <article class="history-item">
            <strong>${item.updated_time || "--"}</strong>
            <span>土壤湿度: ${item.soil_humidity_min} ~ ${item.soil_humidity_max}%</span>
            <span>环境温度: ${item.env_temp_min} ~ ${item.env_temp_max}°C</span>
            <span>环境湿度: ${item.env_humidity_min} ~ ${item.env_humidity_max}%</span>
            <span>补光阈值: ≤ ${item.brightness_min}%</span>
        </article>
    `).join("");
}

function applyHistory(rows) {
    state.historyRows = rows;
    if (!rows.length) {
        state.chart.setOption({
            title: {
                text: "当前范围暂无历史数据",
                left: "center",
                top: "middle",
                textStyle: { color: "#5d6f60", fontSize: 16, fontWeight: "normal" },
            },
            xAxis: { show: false },
            yAxis: { show: false },
            series: [],
        }, true);
        return;
    }

    const xAxis = rows.map((item) => item.server_time);
    const soilData = rows.map((item) => item.soil_humidity);
    const tempData = rows.map((item) => item.env_temperature);
    const humidityData = rows.map((item) => item.env_humidity);
    const brightnessData = rows.map((item) => item.brightness);

    state.chart.setOption({
        animationDuration: 450,
        color: ["#317ec1", "#c55444", "#1c88a6", "#b7771e"],
        tooltip: { trigger: "axis" },
        legend: {
            top: 0,
            textStyle: { color: "#1f3025" },
        },
        grid: {
            left: "4%",
            right: "4%",
            top: 52,
            bottom: 70,
            containLabel: true,
        },
        dataZoom: [
            { type: "inside", start: 0, end: 100 },
            { type: "slider", bottom: 20, height: 18 },
        ],
        xAxis: {
            type: "category",
            data: xAxis,
            axisLabel: { color: "#5d6f60", rotate: 35 },
            axisLine: { lineStyle: { color: "rgba(31, 48, 37, 0.18)" } },
        },
        yAxis: {
            type: "value",
            axisLabel: { color: "#5d6f60" },
            splitLine: { lineStyle: { color: "rgba(31, 48, 37, 0.08)" } },
        },
        series: [
            { name: "土壤湿度", type: "line", smooth: true, symbol: "none", data: soilData },
            { name: "环境温度", type: "line", smooth: true, symbol: "none", data: tempData },
            { name: "环境湿度", type: "line", smooth: true, symbol: "none", data: humidityData },
            { name: "光敏值", type: "line", smooth: true, symbol: "none", data: brightnessData },
        ],
    }, true);
}

function applySummary(summary) {
    const metrics = summary.metrics || {};

    setInsight(
        "summary-temp",
        "summary-temp-detail",
        metrics.env_temperature,
        "°C",
        summary.trend?.env_temperature
    );
    setInsight(
        "summary-humidity",
        "summary-humidity-detail",
        metrics.env_humidity,
        "%",
        summary.trend?.env_humidity
    );
    setInsight(
        "summary-soil",
        "summary-soil-detail",
        metrics.soil_humidity,
        "%",
        summary.trend?.soil_humidity
    );
    setInsight(
        "summary-brightness",
        "summary-brightness-detail",
        metrics.brightness,
        "%",
        summary.trend?.brightness
    );

    const analysisList = document.getElementById("analysis-list");
    if (!summary.sample_count) {
        analysisList.innerHTML = '<div class="empty-state">当前范围暂无可分析数据</div>';
        return;
    }

    const items = [
        buildAnalysisItem("环境温度", metrics.env_temperature, summary.trend?.env_temperature, "°C"),
        buildAnalysisItem("环境湿度", metrics.env_humidity, summary.trend?.env_humidity, "%"),
        buildAnalysisItem("土壤湿度", metrics.soil_humidity, summary.trend?.soil_humidity, "%"),
        buildAnalysisItem("光敏值", metrics.brightness, summary.trend?.brightness, "%"),
    ];

    analysisList.className = "analysis-list";
    analysisList.innerHTML = items.join("");
}

function applyAlertHistory(rows) {
    const container = document.getElementById("alert-history-list");
    if (!rows.length) {
        container.className = "history-list empty-state";
        container.textContent = "暂无告警事件";
        return;
    }

    container.className = "history-list";
    container.innerHTML = rows.map((item) => `
        <article class="history-item">
            <strong>${item.message}</strong>
            <span>状态: ${item.status === "active" ? "进行中" : "已恢复"}</span>
            <span>开始时间: ${item.started_at || "--"}</span>
            <span>结束时间: ${item.resolved_at || "未恢复"}</span>
            <span>持续时长: ${formatDuration(item.duration_seconds)}</span>
            <span>当前值 / 阈值: ${item.current_value} / ${item.threshold_value}</span>
        </article>
    `).join("");
}

function renderActiveAlerts(alerts) {
    const container = document.getElementById("alert-list");
    if (!alerts.length) {
        container.className = "alert-list empty-state";
        container.textContent = "暂无告警";
        return;
    }

    container.className = "alert-list";
    container.innerHTML = alerts.map((alert) => `
        <article class="alert-item">
            <strong>${alert.message}</strong>
            <span>当前值: ${alert.current}</span>
            <span>阈值: ${alert.direction === "low" ? "低于" : "高于"} ${alert.threshold}</span>
        </article>
    `).join("");
}

function renderDeviceProfile(device) {
    if (!device) {
        document.getElementById("device-name").value = "";
        document.getElementById("device-location").value = "";
        document.getElementById("device-note").value = "";
        document.getElementById("device-enabled").checked = true;
        return;
    }

    document.getElementById("device-name").value = device.display_name || device.device_id;
    document.getElementById("device-location").value = device.location || "";
    document.getElementById("device-note").value = device.note || "";
    document.getElementById("device-enabled").checked = Boolean(device.enabled);
}

async function updateThreshold() {
    const payload = {
        soil_humidity_min: Number.parseFloat(document.getElementById("soil-min").value),
        soil_humidity_max: Number.parseFloat(document.getElementById("soil-max").value),
        env_temp_min: Number.parseFloat(document.getElementById("temp-min").value),
        env_temp_max: Number.parseFloat(document.getElementById("temp-max").value),
        env_humidity_min: Number.parseFloat(document.getElementById("humidity-min").value),
        env_humidity_max: Number.parseFloat(document.getElementById("humidity-max").value),
        brightness_min: Number.parseInt(document.getElementById("brightness-min").value, 10),
    };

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

    if (!isPercentRange(payload.soil_humidity_min, payload.soil_humidity_max)) {
        showToast("土壤湿度阈值必须在 0 到 100 之间", "error");
        return;
    }
    if (!isPercentRange(payload.env_humidity_min, payload.env_humidity_max)) {
        showToast("空气湿度阈值必须在 0 到 100 之间", "error");
        return;
    }
    if (!isPercentValue(payload.brightness_min)) {
        showToast("光敏补光阈值必须在 0 到 100 之间", "error");
        return;
    }

    await requestJson("/threshold/update", {}, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });

    await refreshDashboard();
    showToast("阈值更新成功");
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

    await requestJson(`/devices/${encodeURIComponent(state.selectedDeviceId)}`, {}, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    });

    await loadDevices();
    await refreshDashboard();
    showToast("设备档案已更新");
}

function exportHistoryCsv() {
    if (!state.historyRows.length) {
        showToast("当前没有可导出的历史数据", "error");
        return;
    }

    const headers = [
        "server_time",
        "device_id",
        "soil_humidity",
        "env_temperature",
        "env_humidity",
        "brightness",
        "timestamp",
    ];

    const lines = [
        headers.join(","),
        ...state.historyRows.map((row) => headers.map((key) => row[key]).join(",")),
    ];

    const csvContent = `\uFEFF${lines.join("\n")}`;
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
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

function scheduleAutoRefresh() {
    if (state.refreshTimer) {
        clearInterval(state.refreshTimer);
        state.refreshTimer = null;
    }

    if (!state.refreshIntervalMs) {
        return;
    }

    state.refreshTimer = window.setInterval(async () => {
        try {
            await refreshDashboard();
        } catch (error) {
            console.error(error);
            showToast(error.message || "自动刷新失败", "error");
        }
    }, state.refreshIntervalMs);
}

function renderEmptyDashboard() {
    document.getElementById("device-status").textContent = "--";
    document.getElementById("device-status-detail").textContent = "暂无设备";
    document.getElementById("last-upload-time").textContent = "--";
    document.getElementById("device-label").textContent = "暂无设备";
    document.getElementById("active-alert-count").textContent = "0";
    document.getElementById("active-alert-summary").textContent = "暂无告警";
    document.getElementById("sample-count").textContent = "0";
    document.getElementById("current-range-label").textContent = `当前图表范围: ${getRangeLabel(state.historyHours)}`;
    renderDeviceProfile(null);
    renderActiveAlerts([]);
    applyAlertHistory([]);
    applyHistory([]);
}

function setRangeButtonState(hours) {
    document.querySelectorAll(".range-btn").forEach((button) => {
        button.classList.toggle("is-active", Number.parseInt(button.dataset.hours, 10) === hours);
    });
}

function setInsight(valueId, detailId, metric, suffix, trend) {
    if (!metric) {
        document.getElementById(valueId).textContent = "--";
        document.getElementById(detailId).textContent = "等待统计数据";
        return;
    }

    document.getElementById(valueId).textContent = `${metric.avg}${suffix}`;
    document.getElementById(detailId).textContent = `范围 ${metric.min}${suffix} ~ ${metric.max}${suffix} / 趋势 ${formatTrendLabel(trend)}`;
}

function buildAnalysisItem(label, metric, trend, suffix) {
    return `
        <article class="analysis-item">
            <strong>${label}</strong>
            <span>平均值: ${metric?.avg ?? "--"}${suffix}</span>
            <span>最小值 / 最大值: ${metric?.min ?? "--"}${suffix} / ${metric?.max ?? "--"}${suffix}</span>
            <span>最新值: ${metric?.latest ?? "--"}${suffix}</span>
            <span>趋势判断: ${formatTrendLabel(trend)}</span>
        </article>
    `;
}

function formatTrendLabel(trend) {
    if (!trend) {
        return "无数据";
    }
    if (trend.label === "rising") {
        return `上升 (${trend.delta})`;
    }
    if (trend.label === "falling") {
        return `下降 (${trend.delta})`;
    }
    return `稳定 (${trend.delta})`;
}

function isPercentValue(value) {
    return Number.isFinite(value) && value >= 0 && value <= 100;
}

function isPercentRange(min, max) {
    return isPercentValue(min) && isPercentValue(max);
}

function formatNumber(value) {
    return Number.parseFloat(value).toFixed(1);
}

function formatInteger(value) {
    return Number.parseInt(value, 10).toString();
}

function formatDuration(seconds) {
    const value = Number.parseInt(seconds, 10);
    if (value < 60) {
        return `${value} 秒`;
    }
    if (value < 3600) {
        return `${Math.floor(value / 60)} 分 ${value % 60} 秒`;
    }
    return `${Math.floor(value / 3600)} 小时 ${Math.floor((value % 3600) / 60)} 分`;
}

function getRangeLabel(hours) {
    if (hours === 1) return "近 1 小时";
    if (hours === 24) return "近 24 小时";
    if (hours === 168) return "近 7 天";
    return `${hours} 小时`;
}

function showToast(message, type = "success") {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.className = `toast is-visible${type === "error" ? " is-error" : ""}`;

    if (state.toastTimer) {
        clearTimeout(state.toastTimer);
    }

    state.toastTimer = window.setTimeout(() => {
        toast.className = "toast";
    }, 2800);
}
