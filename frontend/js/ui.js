/* ═════════════════════════════════════════════
   农芯智联 · 通用界面工具
   ═════════════════════════════════════════════ */

import { state } from "./state.js";

/* 元素存在性判断，避免拆页后访问到其他页面才有的节点 */
export function has(id) {
    return Boolean(document.getElementById(id));
}

export function isPercentValue(value) {
    return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function isPercentRange(min, max) {
    return isPercentValue(min) && isPercentValue(max);
}

export function formatDuration(seconds) {
    const value = Number.parseInt(seconds, 10);
    if (!Number.isFinite(value) || value < 0) return "--";
    if (value < 60) return `${value} 秒`;
    if (value < 3600) return `${Math.floor(value / 60)} 分 ${value % 60} 秒`;
    return `${Math.floor(value / 3600)} 小时 ${Math.floor((value % 3600) / 60)} 分`;
}

export function pad2(value) {
    return String(value).padStart(2, "0");
}

export function getRangeLabel(hours) {
    if (hours === 1) return "近 1 小时";
    if (hours === 24) return "近 24 小时";
    if (hours === 168) return "近 7 天";
    return `近 ${hours} 小时`;
}

export function showToast(message, type = "success") {
    const toast = document.getElementById("toast");
    toast.textContent = message;
    toast.className = `toast is-visible${type === "error" ? " is-error" : ""}`;

    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
        toast.className = "toast";
    }, 2800);
}
