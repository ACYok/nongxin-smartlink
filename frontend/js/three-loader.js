/* ═════════════════════════════════════════════
   农芯智联 · Three.js 与 OrbitControls 懒加载
   CDN 脚本按需注入，失败时自动切换下一个源
   ═════════════════════════════════════════════ */

const THREE_CDN = [
    "https://cdn.jsdelivr.net/npm/three@0.137.0/build/three.min.js",
    "https://unpkg.com/three@0.137.0/build/three.min.js",
];
const ORBIT_CDN = [
    "https://cdn.jsdelivr.net/npm/three@0.137.0/examples/js/controls/OrbitControls.js",
    "https://unpkg.com/three@0.137.0/examples/js/controls/OrbitControls.js",
];

let threePromise = null;

export function loadScript(src) {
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

export function ensureThree() {
    if (threePromise) return threePromise;

    threePromise = (async () => {
        if (!window.THREE) await loadFirstAvailable(THREE_CDN);
        if (!window.THREE.OrbitControls) await loadFirstAvailable(ORBIT_CDN);
    })().catch((error) => {
        threePromise = null;
        throw error;
    });

    return threePromise;
}
