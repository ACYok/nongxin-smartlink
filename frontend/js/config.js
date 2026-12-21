/* ═════════════════════════════════════════════
   农芯智联 · 前端公共配置
   后端地址集中在此：部署时可直接改这里，
   或在页面加载模块前设置 window.AGRI_API_BASE 覆盖
   ═════════════════════════════════════════════ */

export const API_BASE = (window.AGRI_API_BASE || "http://127.0.0.1:5000/api").replace(/\/$/, "");

/* localStorage key */
export const TOKEN_STORAGE_KEY = "agri_iot_admin_token";
export const SEEN_ALERTS_KEY = "agri_iot_seen_alert_ids";
export const SESSION_KEY = "agri_iot_session";
export const AUTH_TOKEN_KEY = "agri_iot_auth_token";

/* 轮询参数 */
export const COMMAND_POLL_MS = 5000;
export const COMMAND_POLL_LIMIT_MS = 60000;
export const ALERT_POLL_MS = 10000;

/* 指标元数据（与后端字段一致） */
export const METRICS = [
    { key: "soil_humidity", label: "土壤湿度", color: "#6aa6ff", unit: "%", decimals: 1, axis: 0, gaugeMax: 100 },
    { key: "env_temperature", label: "环境温度", color: "#ff7a66", unit: "°C", decimals: 1, axis: 1, gaugeMax: 50 },
    { key: "env_humidity", label: "环境湿度", color: "#4fd8c4", unit: "%", decimals: 1, axis: 0, gaugeMax: 100 },
    { key: "brightness", label: "光照强度", color: "#ffc357", unit: "%", decimals: 0, axis: 0, gaugeMax: 100 },
    { key: "co2_ppm", label: "CO₂ 浓度", color: "#a58bff", unit: "ppm", decimals: 0, axis: 2, gaugeMax: 3000 },
];

export const REPORT_METRICS = [
    { key: "soil_humidity", label: "土壤湿度", unit: "%" },
    { key: "env_temperature", label: "环境温度", unit: "°C" },
    { key: "env_humidity", label: "环境湿度", unit: "%" },
    { key: "brightness", label: "光照强度", unit: "%" },
    { key: "co2_ppm", label: "CO₂ 浓度", unit: "ppm" },
];

export const GAUGE_R = 40;
export const GAUGE_C = 2 * Math.PI * GAUGE_R;

export const TREND_PRESETS = { "24h": 24, "3d": 72, "7d": 168, "30d": 720 };
export const GRANULARITY_SHORT_LABELS = {
    auto: "自动",
    raw: "原始采样",
    "1m": "每1分钟",
    "10m": "每10分钟",
    "1h": "每1小时",
    "1d": "每1天",
};
