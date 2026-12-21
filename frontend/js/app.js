/* ═════════════════════════════════════════════
   农芯智联 · 控制台入口
   注入公共外壳、绑定事件、局部导航与启动流程
   ═════════════════════════════════════════════ */

import { TOKEN_STORAGE_KEY } from "./config.js";
import { state } from "./state.js";
import { showToast } from "./ui.js";
import {
    initSideNav,
    logout,
    renderShell,
    requireSession,
    restoreAdminToken,
    startClock,
    updateSideNavState,
} from "./shell.js";
import {
    applyCustomTrendRange,
    backToLatestTrend,
    closeTrendPopovers,
    disposeTrendCharts,
    exportHistoryCsv,
    initTrendPage,
    refreshTrendHistory,
    resizeTrendCharts,
    selectTrendGranularity,
    setTrendPreset,
    shiftTrendWindow,
    toggleCustomRange,
    toggleGranularityMenu,
} from "./trend.js";
import {
    closeAlertBanner,
    hideAlertBanner,
    markAlertsSeen,
    pollAlerts,
    refreshAlertHistory,
    startAlertPoll,
} from "./alerts.js";
import { refreshReport, setupReport } from "./report.js";
import { initConfigTabs } from "./config-page.js";
import {
    buildMetricCards,
    loadDevices,
    refreshDashboard,
    renderDeviceSelect,
    restartProgress,
    scheduleAutoRefresh,
    sendCommand,
    updateDeviceProfile,
    updateThreshold,
} from "./dashboard.js";

/* 外壳（顶栏 / 侧栏 / 弹窗）事件只绑定一次 */
let shellBound = false;

/* ── 启动 ─────────────────────────────────── */

async function boot() {
    renderShell();
    if (!requireSession()) return;

    bindEvents();
    initPageModules();
    startClock();
    restoreAdminToken();
    bindLocalNavigation();

    try {
        await loadDevices();
        await refreshDashboard();
        if (state.page === "report") await refreshReport();
    } catch (error) {
        console.error(error);
        showToast(error.message || "初始化失败，请检查后端服务", "error");
    }
    startAlertPoll();
    scheduleAutoRefresh();

    document.addEventListener("visibilitychange", () => {
        if (document.hidden) return;
        if (state.selectedDeviceId) {
            refreshDashboard({ silent: true });
            restartProgress();
        }
        pollAlerts();
    });
}

boot();

/* 按当前页面初始化内容区组件 */
function initPageModules() {
    if (state.page === "main") buildMetricCards();
    if (state.page === "park") initParkPage();
    if (state.page === "trend") initTrendPage();
    if (state.page === "report") setupReport();
    if (state.page === "config") initConfigTabs();
}

/* ── 园区三维沙盘：Three.js 与场景脚本按需加载 ── */

const THREE_CDN = [
    "https://cdn.jsdelivr.net/npm/three@0.137.0/build/three.min.js",
    "https://unpkg.com/three@0.137.0/build/three.min.js",
];
const ORBIT_CDN = [
    "https://cdn.jsdelivr.net/npm/three@0.137.0/examples/js/controls/OrbitControls.js",
    "https://unpkg.com/three@0.137.0/examples/js/controls/OrbitControls.js",
];
let parkLoading = null;

function loadScript(src) {
    return new Promise((resolve, reject) => {
        if (document.querySelector(`script[data-src="${src}"]`)) {
            resolve();
            return;
        }
        const script = document.createElement("script");
        script.src = src;
        script.dataset.src = src;
        script.onload = () => resolve();
        script.onerror = () => {
            script.remove();
            reject(new Error(`加载失败：${src}`));
        };
        document.body.appendChild(script);
    });
}

async function loadFirstAvailable(sources) {
    let lastError = null;
    for (const src of sources) {
        try {
            await loadScript(src);
            return;
        } catch (error) {
            lastError = error;
        }
    }
    throw lastError || new Error("脚本加载失败");
}

function initParkPage() {
    const host = document.getElementById("park-3d");
    if (!host) return;

    if (window.ParkScene && window.ParkScene.isActive()) {
        window.ParkScene.resize();
        return;
    }

    if (!parkLoading) {
        parkLoading = (async () => {
            if (!window.THREE) await loadFirstAvailable(THREE_CDN);
            if (!window.THREE.OrbitControls) await loadFirstAvailable(ORBIT_CDN);
            if (!window.ParkScene) await loadScript("../js/park.js?v=1");
        })().catch((error) => {
            parkLoading = null;
            throw error;
        });
    }

    parkLoading
        .then(() => {
            const target = document.getElementById("park-3d");
            if (target && window.ParkScene) window.ParkScene.mount(target);
        })
        .catch(() => {
            host.innerHTML = '<p class="park-fallback">三维组件加载失败，请检查网络后重试。</p>';
        });
}

/* ══════════ 侧栏导航：只替换内容区，顶栏与侧栏保持不变 ══════════ */

function bindLocalNavigation() {
    /* 点击侧栏链接时拦截，改为局部加载 */
    document.addEventListener("click", (event) => {
        const link = event.target.closest(".side-nav-item[href], .side-nav-subitem[href]");
        if (!link) return;
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

        event.preventDefault();
        navigateTo(link.getAttribute("href"));
    });

    window.addEventListener("popstate", () => {
        const file = window.location.pathname.split("/").pop() || "main.html";
        navigateTo(file + window.location.search, { push: false });
    });
}

async function navigateTo(url, { push = true } = {}) {
    if (!url) return;

    let doc;
    try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        doc = new DOMParser().parseFromString(await response.text(), "text/html");
    } catch (error) {
        window.location.href = url;
        return;
    }

    const nextSection = doc.querySelector(".view-section");
    const currentSection = document.querySelector(".view-section");
    if (!nextSection || !currentSection) {
        window.location.href = url;
        return;
    }

    /* 图表与三维场景绑定在旧 DOM 上，切换前先销毁 */
    disposeTrendCharts();
    if (window.ParkScene && window.ParkScene.isActive()) window.ParkScene.unmount();

    currentSection.replaceWith(document.importNode(nextSection, true));
    state.page = doc.body.dataset.page || "main";
    document.body.dataset.page = state.page;
    if (doc.title) document.title = doc.title;

    if (push) window.history.pushState({ page: state.page }, "", url);
    updateSideNavState(url);

    bindContentEvents();
    initPageModules();

    if (!state.selectedDeviceId) return;
    await refreshDashboard();
    if (state.page === "report") await refreshReport();
}

/* ── 事件绑定 ─────────────────────────────── */

function bindEvents() {
    /* 外壳事件只绑定一次，避免内容区局部切换后重复触发 */
    if (!shellBound) {
        shellBound = true;
        bindShellEvents();
    }
    bindContentEvents();
}

/* 顶栏、弹窗、告警横幅、侧栏等外壳元素 */
function bindShellEvents() {
    /* 安全绑定：元素不存在（属于其他页面）时直接跳过 */
    const on = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(event, handler);
    };

    on("device-select", "change", async (event) => {
        state.selectedDeviceId = event.target.value;
        await refreshDashboard();
        if (state.page === "trend" && !state.historyAtLatest) {
            await refreshTrendHistory();
        }
        await refreshReport();
    });

    on("refresh-interval", "change", (event) => {
        state.refreshIntervalMs = Number.parseInt(event.target.value, 10);
        scheduleAutoRefresh();
    });

    on("refresh-now", "click", async () => {
        await refreshDashboard();
        showToast("数据已刷新");
    });

    on("alert-banner-view", "click", viewAlertsFromBanner);
    on("alert-banner-close", "click", closeAlertBanner);

    on("open-settings", "click", () => {
        document.getElementById("settings-modal").hidden = false;
    });
    on("close-settings", "click", () => {
        document.getElementById("settings-modal").hidden = true;
    });
    on("settings-modal", "click", (event) => {
        if (event.target.id === "settings-modal") {
            event.target.hidden = true;
        }
    });
    on("save-token", "click", () => {
        state.adminToken = document.getElementById("admin-token").value.trim();
        localStorage.setItem(TOKEN_STORAGE_KEY, state.adminToken);
        document.getElementById("settings-modal").hidden = true;
        showToast(state.adminToken ? "管理员令牌已保存" : "管理员令牌已清空");
    });

    on("logout", "click", logout);

    document.addEventListener("click", (event) => {
        if (!event.target.closest(".custom-range")) toggleCustomRange(false);
        if (!event.target.closest(".granularity-wrap")) toggleGranularityMenu(false);
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeTrendPopovers();
    });

    initSideNav();

    window.addEventListener("resize", () => {
        resizeTrendCharts();
    });
}

/* 内容区元素：每次局部切换后重新绑定 */
function bindContentEvents() {
    const on = (id, event, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(event, handler);
    };

    on("export-history", "click", exportHistoryCsv);
    on("save-threshold", "click", updateThreshold);
    on("save-device", "click", updateDeviceProfile);

    document.querySelectorAll("#mode-switch .chip").forEach((chip) => {
        chip.addEventListener("click", () => sendCommand("set_mode", { mode: chip.dataset.mode }));
    });
    on("light-switch", "change", (event) => {
        sendCommand("set_light", { state: event.target.checked ? "on" : "off" });
    });

    document.querySelectorAll("#actuator-new [data-mode-group]").forEach((group) => {
        const name = group.dataset.modeGroup;
        const commandName = name === "led" ? "set_led" : name === "fan" ? "set_fan" : "set_pump";
        const slider = document.querySelector(`#actuator-new [data-speed="${name}"]`);
        group.querySelectorAll(".chip").forEach((chip) => {
            chip.addEventListener("click", () => {
                const mode = chip.dataset.mode;
                const params = { mode };
                if (mode === "manual") {
                    const speed = Number.parseInt(slider.value, 10);
                    params[name === "led" ? "brightness" : "speed"] = Number.isFinite(speed) ? speed : 0;
                }
                sendCommand(commandName, params);
            });
        });
    });

    document.querySelectorAll("#actuator-new [data-speed]").forEach((slider) => {
        const name = slider.dataset.speed;
        slider.addEventListener("change", () => {
            const value = Number.parseInt(slider.value, 10);
            if (name === "led") sendCommand("set_led", { mode: "manual", brightness: value });
            else if (name === "fan") sendCommand("set_fan", { mode: "manual", speed: value });
            else sendCommand("set_pump", { mode: "manual", speed: value });
        });
    });

    document.querySelectorAll("#history-range .range-btn").forEach((button) => {
        button.addEventListener("click", () => setTrendPreset(button.dataset.preset));
    });
    on("custom-range-toggle", "click", () => toggleCustomRange());
    on("history-query", "click", applyCustomTrendRange);
    ["history-start", "history-end"].forEach((id) => {
        on(id, "keydown", (event) => {
            if (event.key === "Enter") applyCustomTrendRange();
        });
    });
    on("history-prev", "click", () => shiftTrendWindow(-1));
    on("history-next", "click", () => shiftTrendWindow(1));
    on("history-latest", "click", backToLatestTrend);
    on("granularity-toggle", "click", () => toggleGranularityMenu());
    document.querySelectorAll("#granularity-menu .granularity-item").forEach((item) => {
        item.addEventListener("click", () => selectTrendGranularity(item.dataset.granularity));
    });

    document.querySelectorAll("#alert-filter .chip").forEach((chip) => {
        chip.addEventListener("click", async () => {
            state.alertStatusFilter = chip.dataset.status;
            document.querySelectorAll("#alert-filter .chip").forEach((item) => {
                item.classList.toggle("is-active", item === chip);
            });
            await refreshAlertHistory();
        });
    });

}

/* 告警横幅「查看」：必要时切换设备、标记已读并跳转到告警页 */
async function viewAlertsFromBanner() {
    const alerts = state.pendingAlerts || [];
    if (alerts.length && alerts[0].device_id && alerts[0].device_id !== state.selectedDeviceId) {
        state.selectedDeviceId = alerts[0].device_id;
        renderDeviceSelect();
        await refreshDashboard({ silent: true });
    }
    markAlertsSeen(alerts);
    state.pendingAlerts = [];
    hideAlertBanner();
    navigateTo("alert.html");
}
