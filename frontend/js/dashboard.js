/* ═════════════════════════════════════════════
   农芯智联 · 主区域仪表盘
   设备选择 / 实时指标 / 控制面板 / 阈值与设备档案 / 自动刷新
   ═════════════════════════════════════════════ */

import {
    COMMAND_POLL_LIMIT_MS,
    COMMAND_POLL_MS,
    GAUGE_C,
    GAUGE_R,
    METRICS,
} from "./config.js";
import { state } from "./state.js";
import {
    getRangeLabel,
    has,
    isPercentRange,
    isPercentValue,
    showToast,
} from "./ui.js";
import { apiGet, apiSend } from "./api.js";
import {
    applyTrendHistory,
    currentTrendWindow,
    renderTrendCharts,
    renderTrendRangeLabel,
    toApiTime,
    updateGranularityLabel,
} from "./trend.js";
import { applyAlertHistory, renderActiveAlerts } from "./alerts.js";

let loopNotifyScheduled = false;

function notifyLoopUpdated() {
    if (loopNotifyScheduled) return;
    loopNotifyScheduled = true;
    queueMicrotask(() => {
        loopNotifyScheduled = false;
        document.dispatchEvent(new CustomEvent("agri:dashboard-updated"));
    });
}

export function buildMetricCards() {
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

export async function loadDevices() {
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

function updateBindPanel() {
    const panel = document.getElementById("bind-device-panel");
    if (panel) panel.hidden = state.devices.length > 0;
}

export async function bindDevice(deviceId) {
    const id = String(deviceId || "").trim();
    if (!id) {
        showToast("请输入设备 ID", "error");
        return false;
    }
    try {
        const payload = await apiSend("/devices/bind", "POST", { device_id: id });
        const boundId = payload.data?.device_id || id;
        state.selectedDeviceId = boundId;
        await loadDevices();
        await refreshDashboard();
        showToast("设备绑定成功");
        return true;
    } catch (error) {
        showToast(error.message, "error");
        return false;
    }
}

export async function unbindDevice() {
    if (!state.selectedDeviceId) {
        showToast("当前没有选中的设备", "error");
        return;
    }
    if (!window.confirm(`确定解绑设备 ${state.selectedDeviceId} 吗？`)) return;
    try {
        await apiSend(`/devices/${encodeURIComponent(state.selectedDeviceId)}/unbind`, "POST", {});
        await loadDevices();
        await refreshDashboard();
        showToast("设备已解绑");
    } catch (error) {
        showToast(error.message, "error");
    }
}

export function renderDeviceSelect() {
    updateBindPanel();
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

export async function refreshDashboard({ silent = false } = {}) {
    if (!state.selectedDeviceId) {
        renderEmptyDashboard();
        notifyLoopUpdated();
        return;
    }

    const params = { device_id: state.selectedDeviceId };
    const trendPage = state.page === "trend";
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
        apiGet("/threshold/get", params),
        apiGet("/threshold/history", { ...params, limit: 8 }),
        historyParams ? apiGet("/data/history", historyParams) : skipped,
        apiGet("/alerts", { ...params, limit: 10, status: state.alertStatusFilter }),
    ]);

    if (!status.ok && status.status === 0) {
        setConnectionState("backend_down");
        if (!silent) showToast(status.msg || "无法连接后端服务", "error");
        notifyLoopUpdated();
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
    notifyLoopUpdated();
}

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
    state.latestCommand = data.latest_command || null;
    notifyLoopUpdated();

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

export async function sendCommand(command, params) {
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
    if (document.hidden) return;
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

function applyRealtime(data, alerts) {
    state.realtime = data || null;
    state.alerts = alerts || [];
    notifyLoopUpdated();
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

function applyHistory(rows) {
    state.historyRows = rows;
    if (state.page === "trend") {
        applyTrendHistory(rows);
        return;
    }
    renderSparklines();
    renderThresholdBars(latestValues());
}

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

    const owner = document.getElementById("device-owner");
    if (owner) {
        owner.textContent = `所属账号：${device ? (device.owner_username || "未绑定") : "--"}`;
    }
    const unbindBtn = document.getElementById("device-unbind-btn");
    if (unbindBtn) {
        const bound = Boolean(device && device.owner_id);
        unbindBtn.hidden = !bound;
        unbindBtn.disabled = !bound;
    }

    if (!device) {
        meta.innerHTML = "";
        return;
    }

    meta.innerHTML = `
        <div class="meta-cell"><span>设备 ID</span><strong>${device.device_id}</strong></div>
        <div class="meta-cell"><span>所属账号</span><strong>${device.owner_username || "未绑定"}</strong></div>
        <div class="meta-cell"><span>最后上报</span><strong>${device.last_upload_time || "--"}</strong></div>
        <div class="meta-cell"><span>累计样本</span><strong>${device.sample_count ?? 0}</strong></div>
        <div class="meta-cell"><span>档案更新</span><strong>${device.updated_at || "--"}</strong></div>
    `;
}

export async function updateThreshold() {
    if (!state.selectedDeviceId) {
        showToast("请先绑定并选择设备", "error");
        return;
    }
    const payload = {
        device_id: state.selectedDeviceId,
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

    if (Object.entries(payload).some(([key, value]) => key !== "device_id" && !Number.isFinite(value))) {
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

export async function updateDeviceProfile() {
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

export function scheduleAutoRefresh() {
    if (state.refreshTimer) {
        clearInterval(state.refreshTimer);
        state.refreshTimer = null;
    }
    restartProgress();

    if (!state.refreshIntervalMs) return;

    state.refreshTimer = window.setInterval(async () => {
        if (document.hidden) return;
        await refreshDashboard({ silent: true });
        restartProgress();
    }, state.refreshIntervalMs);
}

export function restartProgress() {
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

function renderEmptyDashboard() {
    state.device = null;
    updateBindPanel();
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

    renderDeviceProfile(null);
    applyRealtime(null, []);
    applyHistory([]);
}
