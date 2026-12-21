/* ═════════════════════════════════════════════
   农芯智联 · 配置区二级标签（阈值配置 / 设备档案）
   ═════════════════════════════════════════════ */

/* 配置区二级标签：阈值配置 / 设备档案 */
export function initConfigTabs() {
    const panels = document.querySelectorAll(".config-panel");
    if (!panels.length) return;

    const activate = (name, updateUrl) => {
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

    document.querySelectorAll("[data-tab-link]").forEach((link) => {
        link.addEventListener("click", (event) => {
            event.preventDefault();
            activate(link.dataset.tabLink, true);
        });
    });

    const params = new URLSearchParams(window.location.search);
    activate(params.get("tab") === "device" ? "device" : "threshold", false);
}
