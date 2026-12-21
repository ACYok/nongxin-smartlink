/* ═════════════════════════════════════════════
   农芯智联 · 告警渲染与主动提醒
   ═════════════════════════════════════════════ */

import { ALERT_POLL_MS, METRICS, SEEN_ALERTS_KEY } from "./config.js";
import { state } from "./state.js";
import { formatDuration } from "./ui.js";
import { apiGet } from "./api.js";

export function renderActiveAlerts(alerts) {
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

export function applyAlertHistory(rows) {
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

export async function refreshAlertHistory() {
    if (!state.selectedDeviceId) return;
    const result = await apiGet("/alerts", {
        device_id: state.selectedDeviceId,
        limit: 10,
        status: state.alertStatusFilter,
    });
    if (result.ok) applyAlertHistory(result.payload.data || []);
}

export function startAlertPoll() {
    if (state.alertPollTimer) return;
    pollAlerts();
    state.alertPollTimer = window.setInterval(pollAlerts, ALERT_POLL_MS);
}

export async function pollAlerts() {
    if (document.hidden) return;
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

export function hideAlertBanner() {
    document.getElementById("alert-banner").hidden = true;
}

function updateAlertUnread(rows) {
    const unseen = rows.filter((row) => !state.seenAlertIds.has(row.id));
    const badge = document.getElementById("alert-unread-count");
    if (!badge) return;
    badge.textContent = String(unseen.length);
    badge.hidden = unseen.length === 0;
}

export function markAlertsSeen(rows) {
    rows.forEach((row) => state.seenAlertIds.add(row.id));
    const ids = Array.from(state.seenAlertIds).slice(-500);
    state.seenAlertIds = new Set(ids);
    localStorage.setItem(SEEN_ALERTS_KEY, JSON.stringify(ids));
    updateAlertUnread(rows);
}

export function closeAlertBanner() {
    markAlertsSeen(state.pendingAlerts || []);
    state.pendingAlerts = [];
    hideAlertBanner();
}
