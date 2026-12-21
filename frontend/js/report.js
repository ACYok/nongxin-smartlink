/* ═════════════════════════════════════════════
   农芯智联 · 数据报表（日报 / 月报）
   ═════════════════════════════════════════════ */

import { REPORT_METRICS } from "./config.js";
import { state } from "./state.js";
import { has, showToast } from "./ui.js";
import { apiGet } from "./api.js";

export function setupReport() {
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

export async function refreshReport() {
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
