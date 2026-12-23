/* ═════════════════════════════════════════════
   农芯智联 · 前端共享状态
   ═════════════════════════════════════════════ */

import { AUTH_TOKEN_KEY, SEEN_ALERTS_KEY, TOKEN_STORAGE_KEY } from "./config.js";

/* 当前页面：由 <body data-page="..."> 指定，用于多页拆分后按页初始化 */
export const state = {
    page: document.body.dataset.page || "main",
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
    historyRows: [],
    historyRequestId: 0,
    historyCharts: [],
    threshold: null,
    alertStatusFilter: "all",
    refreshTimer: null,
    toastTimer: null,
    connection: "unknown",
    device: null,
    realtime: null,
    alerts: [],
    latestCommand: null,
    commandPollTimer: null,
    commandPollStart: 0,
    seenAlertIds: new Set(JSON.parse(localStorage.getItem(SEEN_ALERTS_KEY) || "[]")),
    alertSeenInitialized: localStorage.getItem(SEEN_ALERTS_KEY) !== null,
    pendingAlerts: [],
    alertPollTimer: null,
    reportGranularity: "day",
    reportRows: [],
    adminToken: localStorage.getItem(TOKEN_STORAGE_KEY) || "",
    authToken: localStorage.getItem(AUTH_TOKEN_KEY) || "",
};
