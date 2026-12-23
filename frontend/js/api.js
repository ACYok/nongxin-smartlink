/* ═════════════════════════════════════════════
   农芯智联 · 接口请求层（单个接口失败不影响整体）
   ═════════════════════════════════════════════ */

import { API_BASE, AUTH_TOKEN_KEY, SESSION_KEY } from "./config.js";
import { state } from "./state.js";

let redirectingToLogin = false;

function clearSessionAndRedirect() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(AUTH_TOKEN_KEY);
    state.authToken = "";
    if (redirectingToLogin) return;
    redirectingToLogin = true;
    if (window.location.pathname.split("/").pop() !== "login.html") {
        window.location.replace("login.html");
    }
}

export function authHeaders(extra = {}, { admin = false } = {}) {
    const headers = { ...extra };
    const token = state.authToken || localStorage.getItem(AUTH_TOKEN_KEY) || "";
    if (token) headers["X-Auth-Token"] = token;
    if (admin && state.adminToken) headers["X-Admin-Token"] = state.adminToken;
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
        if (response.status === 401) {
            clearSessionAndRedirect();
            return { ok: false, status: 401, msg: payload.msg || "登录已过期，请重新登录" };
        }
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
            headers: authHeaders({ "Content-Type": "application/json" }, { admin: true }),
            body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => ({}));
        if (response.status === 401) {
            clearSessionAndRedirect();
            throw new Error(payload.msg || "登录已过期，请重新登录");
        }
        if (!response.ok || payload.status !== "success") {
            throw new Error(payload.msg || "请求失败");
        }
        return payload;
    } catch (error) {
        throw new Error(error.message || "网络错误");
    }
}
