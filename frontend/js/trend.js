/* ═════════════════════════════════════════════
   农芯智联 · 历史趋势页
   ECharts 五图网格 / 十字准星 / 统计表 / 范围与精度控件
   ═════════════════════════════════════════════ */

import { GRANULARITY_SHORT_LABELS, METRICS, TREND_PRESETS } from "./config.js";
import { state } from "./state.js";
import { pad2, showToast } from "./ui.js";
import { apiGet } from "./api.js";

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

export function renderTrendCharts() {
    if (!state.historyCharts.length) return;
    const rows = state.historyRows;
    state.historyCharts.forEach(({ key, metric, instance }) => {
        instance.setOption(trendChartOption(metric, rows), true);
        const empty = document.getElementById(`trend-empty-${key}`);
        if (empty) empty.hidden = rows.some((row) => row[key] != null);
    });
}

export function disposeTrendCharts() {
    state.historyCharts.forEach(({ instance }) => instance.dispose());
    state.historyCharts = [];
}

export function resizeTrendCharts() {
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

    state.historyCharts.forEach(({ instance }) => {
        const dom = instance.getDom();
        const width = dom.clientWidth;
        const px = instance.convertToPixel({ xAxisIndex: 0 }, index);
        if (!width || !Number.isFinite(px)) return;
        const percent = Math.max(0, Math.min(100, (px / width) * 100));
        const line = dom.parentElement.querySelector(".trend-crosshair");
        if (!line) return;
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

export function exportHistoryCsv() {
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

function toDateTimeInput(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function toApiTime(value) {
    return `${value.replace("T", " ")}:00`;
}

export function currentTrendWindow() {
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

export function renderTrendRangeLabel(win) {
    const el = document.getElementById("history-range-label");
    if (!el) return;
    if (!win || !win.startValue || !win.endValue) {
        el.textContent = "--";
        return;
    }
    el.textContent = `${formatRangeTime(win.startValue)} → ${formatRangeTime(win.endValue)}`;
}

export function updateGranularityLabel() {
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

export function closeTrendPopovers() {
    const pop = document.getElementById("range-popover");
    if (pop) pop.hidden = true;
    const toggle = document.getElementById("custom-range-toggle");
    if (toggle) toggle.setAttribute("aria-expanded", "false");
    const menu = document.getElementById("granularity-menu");
    if (menu) menu.hidden = true;
    const granularityToggle = document.getElementById("granularity-toggle");
    if (granularityToggle) granularityToggle.setAttribute("aria-expanded", "false");
}

export function toggleCustomRange(force) {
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

export function toggleGranularityMenu(force) {
    const menu = document.getElementById("granularity-menu");
    const toggle = document.getElementById("granularity-toggle");
    if (!menu || !toggle) return;

    const open = force ?? menu.hidden;
    if (open) toggleCustomRange(false);
    menu.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
}

export async function setTrendPreset(preset) {
    if (!TREND_PRESETS[preset]) return;
    state.historyPreset = preset;
    state.historyLastPreset = preset;
    state.historyAtLatest = true;
    syncTrendControls();
    await refreshTrendHistory();
}

export async function applyCustomTrendRange() {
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

export async function shiftTrendWindow(direction) {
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

export async function backToLatestTrend() {
    state.historyPreset = state.historyLastPreset || "3d";
    state.historyAtLatest = true;
    syncTrendControls();
    await refreshTrendHistory();
}

export async function selectTrendGranularity(mode) {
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

export async function refreshTrendHistory() {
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
    state.historyRows = result.payload.data?.rows || [];
    applyTrendHistory(state.historyRows);
}

export function initTrendPage() {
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

export function applyTrendHistory(rows) {
    updateTrendCells(rows);
    renderTrendCharts();
    renderTrendStats(rows);
}
