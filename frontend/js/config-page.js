/* ═════════════════════════════════════════════
   农芯智联 · 配置区二级标签（阈值配置 / 设备档案）
   ═════════════════════════════════════════════ */

/* 侧栏子菜单链接由公共外壳持有、局部切换时不会重建，只绑定一次 */
let tabLinksBound = false;
let activateTab = null;

export function initConfigTabs() {
    const panels = document.querySelectorAll(".config-panel");
    if (!panels.length) return;

    activateTab = (name, updateUrl) => {
        panels.forEach((panel) => {
            panel.hidden = panel.id !== `tab-${name}`;
        });
        /* 同步左侧栏子菜单的高亮 */
        document.querySelectorAll("[data-tab-link]").forEach((link) => {
            link.classList.toggle("is-active", link.dataset.tabLink === name);
        });
        if (updateUrl) {
            window.history.replaceState(null, "", `config.html?tab=${name}`);
        }
    };

    if (!tabLinksBound) {
        tabLinksBound = true;
        document.querySelectorAll("[data-tab-link]").forEach((link) => {
            link.addEventListener("click", (event) => {
                event.preventDefault();
                activateTab(link.dataset.tabLink, true);
            });
        });
    }

    const params = new URLSearchParams(window.location.search);
    activateTab(params.get("tab") === "device" ? "device" : "threshold", false);
}
