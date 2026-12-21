/* ═════════════════════════════════════════════
   农芯智联 · 接口请求层（单个接口失败不影响整体）
   ═════════════════════════════════════════════ */

import { API_BASE } from "./config.js";
import { state } from "./state.js";

export function authHeaders(extra = {}) {
    const headers = { ...extra };
    if (state.adminToken) headers["X-Admin-Token"] = state.adminToken;
    return headers;
}

export function buildUrl(path, params = {}) {
    const url = new URL(`${API_BASE}${path}`);
    Object.entries(params).forEach(([key, value]) => {
        if (value !== undefined && value !== null && value !== "") {
            url.searchParams.set(key, value);
        }
    });
    return url.toString();
}

export async function apiGet(path, params = {}) {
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

export async function apiSend(path, method, body) {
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
