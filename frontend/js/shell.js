/* ═════════════════════════════════════════════
   农芯智联 · 公共外壳（顶栏 / 侧栏 / 横幅 / 弹窗 / toast）
   五个控制台页面只保留自己的 .view-section，
   外壳标记由 renderShell() 在模块加载时注入
   ═════════════════════════════════════════════ */

import { API_BASE, AUTH_TOKEN_KEY, SESSION_KEY } from "./config.js";
import { state } from "./state.js";

const SHELL_TEMPLATE = `
    <div class="bg-scene" aria-hidden="true">
        <div class="bg-grid"></div>
        <div class="bg-glow bg-glow-a"></div>
        <div class="bg-glow bg-glow-b"></div>
    </div>

    <!-- ═══════════ 顶栏 ═══════════ -->
    <header class="topbar">
        <div class="brand">
            <span class="brand-mark">
                <svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
                    <rect width="32" height="32" rx="9" fill="rgba(143,227,136,0.12)"/>
                    <path d="M16 26c0-8 2-14 10-18-1 10-4 16-10 18zm0 0c0-6-1.5-10-8-13 1 8 3 12 8 13z" fill="#8fe388"/>
                    <circle cx="16" cy="16" r="2.2" fill="#0c1410"/>
                </svg>
            </span>
            <div class="brand-text">
                <strong>农芯智联</strong>
                <span>FIELD OPS CONSOLE · 农业物联网指挥舱</span>
            </div>
        </div>

        <div class="topbar-center">
            <label class="device-picker">
                <span class="dot dot-live" id="conn-dot"></span>
                <select id="device-select" aria-label="选择设备"></select>
            </label>
            <div class="conn-pill" id="conn-pill">连接中</div>
        </div>

        <div class="topbar-right">
            <div class="clock">
                <strong id="clock-time">--:--:--</strong>
                <span id="clock-date">----年--月--日</span>
            </div>
            <label class="refresh-picker">
                <span>自动刷新</span>
                <select id="refresh-interval">
                    <option value="5000" selected>5s</option>
                    <option value="10000">10s</option>
                    <option value="30000">30s</option>
                    <option value="0">关闭</option>
                </select>
            </label>
            <button id="refresh-now" class="btn btn-ghost" type="button" title="立即刷新">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.6-6.3M21 4v5h-5"/></svg>
                刷新
            </button>
            <div class="user-chip" id="user-chip" title="当前登录用户">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg>
                <span id="user-name">--</span>
            </div>
            <button id="logout" class="btn btn-ghost btn-icon" type="button" title="退出登录">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg>
            </button>
            <button id="open-settings" class="btn btn-ghost btn-icon" type="button" title="管理员令牌设置">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.9 2.9l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.9-2.9l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.9-2.9l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.2a1.7 1.7 0 0 0 1 1.5h.1a1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.9 2.9l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1h.2a2 2 0 1 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1z"/></svg>
            </button>
        </div>
        <div class="refresh-progress" id="refresh-progress"></div>
    </header>

    <div id="offline-banner" class="offline-banner" hidden>
        <strong id="offline-title">设备离线</strong>
        <span id="offline-detail">等待设备重新上报</span>
    </div>

    <div id="alert-banner" class="alert-banner" hidden>
        <div class="alert-banner-text">
            <strong>新增告警</strong>
            <span id="alert-banner-detail">--</span>
        </div>
        <div class="alert-banner-actions">
            <button type="button" class="btn btn-ghost" id="alert-banner-view">查看</button>
            <button type="button" class="btn btn-ghost" id="alert-banner-close">关闭</button>
        </div>
    </div>

    <!-- ═══════════ 控制台：左侧导航 + 内容区 ═══════════ -->
    <div class="console-layout">
        <aside class="sidebar" aria-label="控制台导航">
            <p class="side-nav-title">控 制 台</p>
            <nav class="side-nav">
                <a class="side-nav-item" href="main.html" title="主区域">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
                    <span>主区域</span>
                </a>
                <a class="side-nav-item" href="box.html" title="种植箱区域">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="11" width="16" height="8" rx="2"/><path d="M12 11V7"/><path d="M12 7c0-2 1.5-3.2 4-3.2 0 2.4-1.5 3.8-4 3.2z"/><path d="M12 8c0-1.6-1.2-2.6-3.4-2.6 0 1.9 1.2 3 3.4 2.6z"/></svg>
                    <span>种植箱区域</span>
                </a>
                <a class="side-nav-item" href="park.html" title="园区区域">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 20h18"/><path d="M5 20V9l7-5 7 5v11"/><path d="M9 20v-5h6v5"/></svg>
                    <span>园区区域</span>
                </a>
                <a class="side-nav-item" href="trend.html" title="历史趋势">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 17l5-6 4 4 4-7 5 5"/><path d="M3 21h18"/></svg>
                    <span>历史趋势</span>
                </a>
                <a class="side-nav-item" href="report.html" title="数据报表">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 9v11"/></svg>
                    <span>数据报表</span>
                </a>
                <a class="side-nav-item" href="alert.html" title="告警">
                    <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0-6 6v4l-2 4h16l-2-4V9a6 6 0 0 0-6-6z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>
                    <span>告警</span>
                </a>
                <div class="side-nav-group">
                    <button type="button" class="side-nav-item side-nav-toggle" data-target="config-sub" aria-expanded="false" title="配置区">
                        <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/></svg>
                        <span>配置区</span>
                        <svg class="side-nav-caret" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
                    </button>
                    <div class="side-nav-sub" id="config-sub" hidden>
                        <a class="side-nav-subitem" href="config.html?tab=threshold" data-tab-link="threshold">阈值配置</a>
                        <a class="side-nav-subitem" href="config.html?tab=device" data-tab-link="device">设备档案</a>
                    </div>
                </div>
            </nav>
        </aside>

        <main class="page-shell">
            <div data-shell-slot></div>

            <footer class="foot">
                <span>农芯智联 Nongxin SmartLink · 农业物联网监测系统</span>
                <span>ESP32 终端 · Flask 后端 · MySQL 持久化 · ECharts 可视化</span>
            </footer>
        </main>
    </div>

    <!-- ═══════════ 设置弹窗 ═══════════ -->
    <div class="modal-mask" id="settings-modal" hidden>
        <div class="modal" role="dialog" aria-modal="true" aria-label="管理员令牌">
            <div class="section-head">
                <div>
                    <p class="section-eyebrow">ADMIN TOKEN</p>
                    <h2>管理员令牌</h2>
                </div>
                <button class="btn btn-ghost btn-icon" id="close-settings" type="button" title="关闭">✕</button>
            </div>
            <p class="modal-text">保存阈值、修改设备档案需要管理员令牌；若后端未配置令牌校验，可留空。</p>
            <label class="field">
                <span>令牌</span>
                <input id="admin-token" type="password" placeholder="未配置时可留空" autocomplete="off">
            </label>
            <div class="button-row">
                <button id="save-token" class="btn btn-primary" type="button">保存令牌</button>
            </div>
        </div>
    </div>

    <div id="toast" class="toast"></div>
`;

export function renderShell() {
    const viewSection = document.querySelector(".view-section");
    const template = document.createElement("template");
    template.innerHTML = SHELL_TEMPLATE;

    const fragment = template.content;
    if (viewSection) {
        const slot = fragment.querySelector("[data-shell-slot]");
        if (slot) slot.replaceWith(viewSection);
    }

    document.body.prepend(fragment);
    document.body.classList.add("is-shell-ready");
    updateSideNavState(window.location.href);
}

/* 同步侧栏高亮与配置区展开状态 */
export function updateSideNavState(url) {
    const file = url.split("?")[0].split("/").pop();

    document.querySelectorAll(".side-nav-item[href], .side-nav-subitem").forEach((item) => {
        const target = (item.getAttribute("href") || "").split("?")[0];
        item.classList.toggle("is-active", target === file);
    });

    const toggle = document.querySelector(".side-nav-toggle");
    const sub = document.getElementById("config-sub");
    const isConfig = file === "config.html";

    if (toggle) {
        toggle.classList.toggle("is-active", isConfig);
        if (isConfig) {
            toggle.classList.add("is-open");
            toggle.setAttribute("aria-expanded", "true");
        }
    }
    if (sub && isConfig) sub.hidden = false;
}

/* 左侧栏「配置区」：点击展开 / 收起子菜单 */
export function initSideNav() {
    document.querySelectorAll(".side-nav-toggle").forEach((toggle) => {
        const sub = document.getElementById(toggle.dataset.target);
        if (!sub) return;

        const sync = () => {
            toggle.setAttribute("aria-expanded", String(!sub.hidden));
            toggle.classList.toggle("is-open", !sub.hidden);
        };
        sync();

        toggle.addEventListener("click", () => {
            sub.hidden = !sub.hidden;
            sync();
        });
    });
}

/* 登录门控：未登录跳转登录页；已登录则显示用户名并提供退出 */
export function requireSession() {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw || !localStorage.getItem(AUTH_TOKEN_KEY)) {
        window.location.replace("login.html");
        return false;
    }
    try {
        const session = JSON.parse(raw);
        document.getElementById("user-name").textContent = session.username || "--";
    } catch {
        window.location.replace("login.html");
        return false;
    }
    return true;
}

export function clearSession() {
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(AUTH_TOKEN_KEY);
}

export async function verifySession() {
    const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
    if (!token) {
        clearSession();
        window.location.replace("login.html");
        return false;
    }
    try {
        const response = await fetch(`${API_BASE}/auth/me`, { headers: { "X-Auth-Token": token } });
        if (response.status === 401 || response.status === 404) {
            clearSession();
            window.location.replace("login.html");
            return false;
        }
        if (response.ok) {
            const payload = await response.json().catch(() => ({}));
            if (payload.data?.username) {
                document.getElementById("user-name").textContent = payload.data.username;
            }
        }
        return true;
    } catch {
        return true;
    }
}

export function logout() {
    clearSession();
    window.location.replace("login.html");
}

export function restoreAdminToken() {
    document.getElementById("admin-token").value = state.adminToken;
}

export function startClock() {
    const tick = () => {
        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        document.getElementById("clock-time").textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
        document.getElementById("clock-date").textContent =
            `${now.getFullYear()}年${pad(now.getMonth() + 1)}月${pad(now.getDate())}日 周${"日一二三四五六"[now.getDay()]}`;
    };
    tick();
    window.setInterval(tick, 1000);
}
