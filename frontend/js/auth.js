/* ═════════════════════════════════════════════
   农芯智联 · 登录 / 注册逻辑
   认证由 Flask 后端提供：
     POST /api/auth/register   {username, password}
     POST /api/auth/login      {username, password}
     GET  /api/auth/me         需要 X-Auth-Token 请求头
   返回：{status:"success", data:{username, token}}
   ═════════════════════════════════════════════ */

import { API_BASE, SESSION_KEY, AUTH_TOKEN_KEY } from "./config.js";

/* ── 已登录则校验 token 后直达控制台 ────────── */

async function redirectIfAlreadyLoggedIn() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY);
    if (!localStorage.getItem(SESSION_KEY) || !token) return;
    try {
        const response = await fetch(`${API_BASE}/auth/me`, { headers: { "X-Auth-Token": token } });
        if (response.ok) {
            window.location.replace("main.html");
            return;
        }
        if (response.status === 401 || response.status === 404) {
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(AUTH_TOKEN_KEY);
        }
    } catch {
        /* 网络异常时留在登录页，由用户手动重试 */
    }
}

redirectIfAlreadyLoggedIn();

document.addEventListener("DOMContentLoaded", () => {
    bindTabs();
    document.getElementById("login-form").addEventListener("submit", onLogin);
    document.getElementById("register-form").addEventListener("submit", onRegister);
});

/* ── 登录 / 注册切换 ───────────────────────── */

function bindTabs() {
    const tabLogin = document.getElementById("tab-login");
    const tabRegister = document.getElementById("tab-register");
    const formLogin = document.getElementById("login-form");
    const formRegister = document.getElementById("register-form");

    tabLogin.addEventListener("click", () => {
        tabLogin.classList.add("is-active");
        tabRegister.classList.remove("is-active");
        formLogin.hidden = false;
        formRegister.hidden = true;
        setMsg("reg-msg", "");
    });

    tabRegister.addEventListener("click", () => {
        tabRegister.classList.add("is-active");
        tabLogin.classList.remove("is-active");
        formRegister.hidden = false;
        formLogin.hidden = true;
        setMsg("login-msg", "");
    });
}

/* ── 登录 ─────────────────────────────────── */

async function onLogin(event) {
    event.preventDefault();
    const username = document.getElementById("login-username").value.trim();
    const password = document.getElementById("login-password").value;

    if (!username || !password) {
        setMsg("login-msg", "请输入用户名和密码");
        return;
    }

    setBusy("login-submit", true);
    try {
        const payload = await postJson("/auth/login", { username, password }, "login-msg");
        if (payload) enterConsole(payload);
    } finally {
        setBusy("login-submit", false);
    }
}

/* ── 注册 ─────────────────────────────────── */

async function onRegister(event) {
    event.preventDefault();
    const username = document.getElementById("reg-username").value.trim();
    const password = document.getElementById("reg-password").value;
    const confirm = document.getElementById("reg-confirm").value;

    const check = validateAccount(username, password, confirm);
    if (check) {
        setMsg("reg-msg", check);
        return;
    }

    setBusy("register-submit", true);
    try {
        const payload = await postJson("/auth/register", { username, password }, "reg-msg");
        if (payload) enterConsole(payload);
    } finally {
        setBusy("register-submit", false);
    }
}

/* ── 请求封装 ─────────────────────────────── */

async function postJson(path, body, msgId) {
    try {
        const response = await fetch(`${API_BASE}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => ({}));

        if (!response.ok || payload.status !== "success") {
            setMsg(msgId, payload.msg || `请求失败（HTTP ${response.status}）`);
            return null;
        }
        return payload.data || {};
    } catch (error) {
        setMsg(msgId, "无法连接后端服务，请确认 Flask 已启动");
        return null;
    }
}

/* ── 校验与工具 ───────────────────────────── */

function validateAccount(username, password, confirm) {
    if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
        return "用户名需为 3 ~ 20 位字母、数字或下划线";
    }
    if (password.length < 6) {
        return "密码至少 6 位";
    }
    if (password !== confirm) {
        return "两次输入的密码不一致";
    }
    return "";
}

function enterConsole(data) {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ username: data.username, loginAt: Date.now() }));
    localStorage.setItem(AUTH_TOKEN_KEY, data.token || "");
    window.location.href = "main.html";
}

function setMsg(id, text, ok = false) {
    const el = document.getElementById(id);
    el.textContent = text;
    el.classList.toggle("is-ok", ok);
}

function setBusy(id, busy) {
    document.getElementById(id).disabled = busy;
}
