/* ═════════════════════════════════════════════
   农芯智联 · 种植箱三维视图
   敞口种植箱 / 小型植株 / 三路执行器点击控制
   ═════════════════════════════════════════════ */

export function initBoxPage() {
    const host = document.getElementById("box-3d");
    if (!host) return;
    host.innerHTML = '<p class="box-fallback">正在加载三维场景…</p>';
}

export function disposeBoxScene() {}

export function resizeBoxScene() {}
