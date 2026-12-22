/* ═════════════════════════════════════════════
   农芯智联 · 种植箱三维视图
   敞口种植箱 / 小型植株 / 三路执行器点击控制
   ═════════════════════════════════════════════ */

import { METRICS } from "./config.js";
import { state } from "./state.js";
import { ensureThree } from "./three-loader.js";
import { sendCommand } from "./dashboard.js";

const DROPLET_COUNT = 48;
const DASHBOARD_EVENT = "agri:dashboard-updated";

const BOX = {
    W: 4.8,
    D: 2.6,
    H: 1.4,
    T: 0.14,
    BASE_Y: 0.18,
    RIM_Y: 1.58,
    SOIL_TOP: 1.10,
};

let mounted = false;
let host = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let clock = null;
let rafId = null;
let resizeObserver = null;
let raycaster = null;
let pointer = null;
let autoRotateTimer = null;
let mountToken = 0;
let sceneParts = null;
let pointerDown = null;
let lastPointerDown = null;
let canvasHandlers = null;
let panelOpenActuator = null;
let panelAnchor = null;
let lastPanelDeviceId = "";
let panelDragging = false;
let panelVector = null;
let panelProjected = null;
let drySoilColor = null;
let wetSoilColor = null;

/* ── 生命周期 ─────────────────────────────── */

export function initBoxPage() {
    const target = document.getElementById("box-3d");
    if (!target) return;

    if (mounted && host === target) {
        resizeBoxScene();
        return;
    }

    const token = (mountToken += 1);
    document.addEventListener(DASHBOARD_EVENT, refreshUi);
    refreshUi();
    target.innerHTML = '<p class="box-fallback">正在加载三维场景…</p>';

    ensureThree()
        .then(() => {
            if (token !== mountToken) return;
            const current = document.getElementById("box-3d");
            if (!current) return;
            try {
                mountScene(current);
            } catch (error) {
                console.error(error);
                current.innerHTML = '<p class="box-fallback">三维组件加载失败，请检查网络后重试</p>';
                refreshUi();
            }
        })
        .catch(() => {
            if (token !== mountToken) return;
            const current = document.getElementById("box-3d");
            if (current) current.innerHTML = '<p class="box-fallback">三维组件加载失败，请检查网络后重试</p>';
            refreshUi();
        });
}

export function disposeBoxScene() {
    mountToken += 1;
    document.removeEventListener(DASHBOARD_EVENT, refreshUi);
    if (!mounted && !renderer) return;

    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;

    if (autoRotateTimer) clearTimeout(autoRotateTimer);
    autoRotateTimer = null;

    if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
    }

    if (canvasHandlers) {
        const { canvas, onMove, onDown, onUp, onClick } = canvasHandlers;
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("click", onClick);
        canvasHandlers = null;
    }

    document.removeEventListener("keydown", handleKeydown);

    if (scene) {
        scene.traverse((object) => {
            if (object.geometry) object.geometry.dispose();
            if (object.material) {
                const materials = Array.isArray(object.material) ? object.material : [object.material];
                materials.forEach((material) => {
                    if (material.map) material.map.dispose();
                    material.dispose();
                });
            }
        });
    }

    if (controls) controls.dispose();
    if (host) host.removeEventListener("contextmenu", blockContextMenu, true);
    if (renderer) {
        renderer.dispose();
        if (renderer.domElement.parentNode) renderer.domElement.remove();
    }
    if (host) host.innerHTML = "";

    mounted = false;
    host = null;
    renderer = null;
    scene = null;
    camera = null;
    controls = null;
    clock = null;
    raycaster = null;
    pointer = null;
    sceneParts = null;
    pointerDown = null;
    lastPointerDown = null;
    panelOpenActuator = null;
    panelAnchor = null;
    lastPanelDeviceId = "";
    panelDragging = false;
    panelVector = null;
    panelProjected = null;
    drySoilColor = null;
    wetSoilColor = null;
}

export function resizeBoxScene() {
    if (!renderer || !host) return;
    const width = host.clientWidth;
    const height = host.clientHeight;
    if (!width || !height) return;

    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
}

/* ── 挂载 ─────────────────────────────────── */

function mountScene(element) {
    if (!window.THREE || !window.THREE.OrbitControls) {
        throw new Error("Three.js 未就绪");
    }
    const T = window.THREE;

    host = element;
    host.innerHTML = "";

    renderer = new T.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    renderer.outputEncoding = T.sRGBEncoding;
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.domElement.style.cursor = "grab";
    host.appendChild(renderer.domElement);

    scene = new T.Scene();
    scene.background = new T.Color(0x070d0a);
    scene.fog = new T.Fog(0x070d0a, 18, 40);

    camera = new T.PerspectiveCamera(42, 1, 0.1, 120);
    camera.position.set(7.5, 5.5, 8.5);

    sceneParts = buildWorld(T);
    scene.add(sceneParts.root);

    /* 右键留给浏览器菜单，不让 OrbitControls 拦截拖拽或阻止默认菜单 */
    host.addEventListener("contextmenu", blockContextMenu, true);

    controls = new T.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 1.1, 0);
    controls.minDistance = 5;
    controls.maxDistance = 24;
    controls.maxPolarAngle = Math.PI / 2.05;
    controls.enablePan = false;
    controls.screenSpacePanning = true;
    controls.panSpeed = 1.1;
    controls.rotateSpeed = 0.55;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.55;
    controls.mouseButtons = { LEFT: T.MOUSE.ROTATE, MIDDLE: -1, RIGHT: -1 };
    controls.touches = { ONE: T.TOUCH.ROTATE, TWO: T.TOUCH.DOLLY_ROTATE };

    controls.addEventListener("start", () => {
        controls.autoRotate = false;
        if (autoRotateTimer) {
            clearTimeout(autoRotateTimer);
            autoRotateTimer = null;
        }
    });
    controls.addEventListener("end", () => {
        if (autoRotateTimer) clearTimeout(autoRotateTimer);
        autoRotateTimer = setTimeout(() => {
            if (controls) controls.autoRotate = true;
        }, 7000);
    });

    raycaster = new T.Raycaster();
    pointer = new T.Vector2(-10, -10);
    panelVector = new T.Vector3();
    panelProjected = new T.Vector3();
    drySoilColor = new T.Color(0x6f5638);
    wetSoilColor = new T.Color(0x2b1e12);
    bindPointer();

    clock = new T.Clock();
    resizeBoxScene();

    resizeObserver = new ResizeObserver(resizeBoxScene);
    resizeObserver.observe(host);

    mounted = true;
    document.addEventListener("keydown", handleKeydown);
    refreshUi();
    animate();
}

/* ── 场景建模 ─────────────────────────────── */

function buildWorld(T) {
    const root = new T.Group();
    buildEnvironment(T, root);
    const parts = buildGrowBox(T, root);
    return {
        root,
        soilMat: parts.soilMat,
        plants: parts.plants,
        lamp: parts.lamp,
        fan: parts.fan,
        pump: parts.pump,
        statusLight: parts.statusLight,
        hitTargets: parts.hitTargets,
    };
}

function buildEnvironment(T, root) {
    const hemi = new T.HemisphereLight(0x9fd8b0, 0x0a1a12, 0.6);
    root.add(hemi);

    const key = new T.DirectionalLight(0xc4ebcf, 1.0);
    key.position.set(8, 14, 9);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -9;
    key.shadow.camera.right = 9;
    key.shadow.camera.top = 9;
    key.shadow.camera.bottom = -9;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 40;
    key.shadow.bias = -0.0005;
    root.add(key);

    const rim = new T.DirectionalLight(0x4fd8c4, 0.4);
    rim.position.set(-8, 5, -8);
    root.add(rim);

    const floor = new T.Mesh(
        new T.CircleGeometry(14, 48),
        new T.MeshStandardMaterial({ color: 0x0b1510, roughness: 1 })
    );
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    root.add(floor);

    const halo = new T.Mesh(
        new T.RingGeometry(3.3, 5.6, 48),
        new T.MeshBasicMaterial({ color: 0x1f4a33, transparent: true, opacity: 0.26, side: T.DoubleSide })
    );
    halo.rotation.x = -Math.PI / 2;
    halo.position.y = 0.02;
    root.add(halo);

    const grid = new T.GridHelper(30, 24, 0x1d3327, 0x122019);
    grid.position.y = 0.01;
    root.add(grid);
}

function buildGrowBox(T, root) {
    const box = new T.Group();
    root.add(box);

    const plinthMat = new T.MeshStandardMaterial({ color: 0x1b2a21, roughness: 0.95 });
    const wallMat = new T.MeshStandardMaterial({ color: 0x4a3b2c, roughness: 0.86, metalness: 0.04 });
    const soilMat = new T.MeshStandardMaterial({ color: 0x4a3524, roughness: 1 });

    const plinth = new T.Mesh(new T.BoxGeometry(5.2, 0.18, 3.0), plinthMat);
    plinth.position.set(0, 0.09, 0);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    box.add(plinth);

    const wallY = BOX.BASE_Y + BOX.H / 2;
    const front = new T.Mesh(new T.BoxGeometry(BOX.W, BOX.H, BOX.T), wallMat);
    front.position.set(0, wallY, BOX.D / 2 - BOX.T / 2);
    const back = front.clone();
    back.position.z = -BOX.D / 2 + BOX.T / 2;
    const sideGeo = new T.BoxGeometry(BOX.T, BOX.H, BOX.D - BOX.T * 2);
    const left = new T.Mesh(sideGeo, wallMat);
    left.position.set(-(BOX.W / 2 - BOX.T / 2), wallY, 0);
    const right = left.clone();
    right.position.x = BOX.W / 2 - BOX.T / 2;
    [front, back, left, right].forEach((wall) => {
        wall.castShadow = true;
        wall.receiveShadow = true;
        box.add(wall);
    });

    const soil = new T.Mesh(new T.BoxGeometry(4.5, 0.12, 2.3), soilMat);
    soil.position.set(0, BOX.SOIL_TOP - 0.06, 0);
    soil.receiveShadow = true;
    box.add(soil);

    const stemMat = new T.MeshStandardMaterial({ color: 0x3f6b3a, roughness: 0.85 });
    const leafMat = new T.MeshStandardMaterial({ color: 0x4f8f4a, roughness: 0.8 });
    const spots = [
        { x: -1.55, z: 0.42, phase: 0.0, scale: 0.95 },
        { x: -0.78, z: -0.38, phase: 1.3, scale: 1.08 },
        { x: 0.0, z: 0.46, phase: 2.1, scale: 1.0 },
        { x: 0.82, z: -0.36, phase: 0.7, scale: 1.12 },
        { x: 1.58, z: 0.4, phase: 2.8, scale: 0.9 },
    ];
    const plants = spots.map((spot) => createPlant(T, spot, stemMat, leafMat));
    plants.forEach((plant) => box.add(plant.group));

    const hitMat = new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const metalMat = new T.MeshStandardMaterial({ color: 0x3d4a44, roughness: 0.6, metalness: 0.35 });
    const lamp = createGrowLight(T, metalMat, hitMat);
    box.add(lamp.group);

    const fan = createFan(T, hitMat);
    box.add(fan.group);

    const pump = createPump(T, hitMat);
    box.add(pump.group);

    const statusLight = new T.Mesh(
        new T.BoxGeometry(0.9, 0.06, 0.05),
        new T.MeshStandardMaterial({ color: 0x5c6f60, emissive: 0x5c6f60, emissiveIntensity: 0.6 })
    );
    statusLight.position.set(0, BOX.RIM_Y - 0.2, BOX.D / 2 + 0.03);
    box.add(statusLight);

    return {
        soilMat,
        plants,
        lamp,
        fan,
        pump,
        statusLight,
        hitTargets: [lamp.hit, fan.hit, pump.hit],
    };
}

function createPlant(T, spot, stemMat, leafMat) {
    const group = new T.Group();
    group.position.set(spot.x, BOX.SOIL_TOP, spot.z);
    group.scale.setScalar(spot.scale);

    const stem = new T.Mesh(new T.CylinderGeometry(0.022, 0.034, 0.42, 6), stemMat);
    stem.position.y = 0.21;
    stem.castShadow = true;
    group.add(stem);

    const leafCount = 6;
    for (let k = 0; k < leafCount; k += 1) {
        const pivot = new T.Group();
        pivot.position.y = 0.26 + (k % 2) * 0.1;
        pivot.rotation.y = (k / leafCount) * Math.PI * 2 + spot.phase * 0.3;
        const leaf = new T.Mesh(new T.SphereGeometry(0.22, 6, 4), leafMat);
        leaf.scale.set(0.52, 0.09, 1.32);
        leaf.position.set(0, 0.03, 0.24);
        leaf.rotation.x = -0.5 - (k % 2) * 0.18;
        leaf.castShadow = true;
        pivot.add(leaf);
        group.add(pivot);
    }

    const core = new T.Mesh(new T.ConeGeometry(0.09, 0.26, 5), leafMat);
    core.position.y = 0.48;
    core.castShadow = true;
    group.add(core);

    return { group, phase: spot.phase };
}

function createGrowLight(T, metalMat, hitMat) {
    const group = new T.Group();

    [-1.45, 1.45].forEach((x) => {
        const post = new T.Mesh(new T.BoxGeometry(0.06, 1.14, 0.06), metalMat);
        post.position.set(x, BOX.RIM_Y + 0.57, -1.1);
        post.castShadow = true;
        group.add(post);

        const brace = new T.Mesh(new T.BoxGeometry(0.06, 0.06, 1.1), metalMat);
        brace.position.set(x, 2.72, -0.55);
        group.add(brace);
    });

    const barMat = new T.MeshStandardMaterial({
        color: 0xe9f5dc,
        emissive: 0xdcffb0,
        emissiveIntensity: 0.9,
        roughness: 0.4,
    });
    const bar = new T.Mesh(new T.BoxGeometry(3.2, 0.12, 0.42), barMat);
    bar.position.set(0, 2.65, 0);
    bar.castShadow = true;
    group.add(bar);

    const light = new T.PointLight(0xdcffb0, 1.1, 11, 2);
    light.position.set(0, 2.3, 0);
    group.add(light);

    const hit = new T.Mesh(new T.BoxGeometry(3.4, 0.5, 0.8), hitMat);
    hit.position.set(0, 2.65, 0);
    hit.userData.actuator = "led";
    group.add(hit);

    return { group, barMat, light, hit };
}

function createFan(T, hitMat) {
    const group = new T.Group();
    group.position.set(-(BOX.W / 2 - BOX.T - 0.02), 1.38, 0);
    group.rotation.y = Math.PI / 2;

    const casingMat = new T.MeshStandardMaterial({ color: 0x3f4d46, roughness: 0.55, metalness: 0.35 });
    const back = new T.Mesh(new T.CylinderGeometry(0.26, 0.26, 0.07, 20), casingMat);
    back.rotation.x = Math.PI / 2;
    group.add(back);

    const ring = new T.Mesh(new T.TorusGeometry(0.26, 0.035, 8, 26), casingMat);
    group.add(ring);

    const grilleMat = new T.MeshBasicMaterial({ color: 0x9fb3a5, transparent: true, opacity: 0.35 });
    [0.1, 0.18].forEach((radius) => {
        const grille = new T.Mesh(new T.TorusGeometry(radius, 0.008, 6, 24), grilleMat);
        grille.position.z = 0.12;
        group.add(grille);
    });

    const hub = new T.Mesh(
        new T.CylinderGeometry(0.06, 0.075, 0.1, 12),
        new T.MeshStandardMaterial({ color: 0x6f7f76, roughness: 0.5, metalness: 0.4 })
    );
    hub.rotation.x = Math.PI / 2;
    hub.position.z = 0.06;
    group.add(hub);

    const blades = new T.Group();
    blades.position.z = 0.08;
    const bladeMat = new T.MeshStandardMaterial({
        color: 0x9fb3a5,
        emissive: 0x8fe388,
        emissiveIntensity: 0.08,
        roughness: 0.5,
    });
    for (let i = 0; i < 4; i += 1) {
        const pivot = new T.Group();
        pivot.rotation.z = (i * Math.PI) / 2;
        const blade = new T.Mesh(new T.BoxGeometry(0.085, 0.19, 0.02), bladeMat);
        blade.position.y = 0.115;
        blade.rotation.x = 0.35;
        pivot.add(blade);
        blades.add(pivot);
    }
    group.add(blades);

    const hit = new T.Mesh(new T.BoxGeometry(0.64, 0.64, 0.26), hitMat);
    hit.position.z = 0.04;
    hit.userData.actuator = "fan";
    group.add(hit);

    return { group, blades, bladeMat, hit };
}

function createPump(T, hitMat) {
    const group = new T.Group();
    const pumpX = -1.9;
    const pumpZ = BOX.D / 2 + 0.22;
    const nozzleZ = 0.55;

    const bodyMat = new T.MeshStandardMaterial({ color: 0x3a4850, roughness: 0.55, metalness: 0.3 });
    const tubeMat = new T.MeshStandardMaterial({ color: 0x5f7c72, roughness: 0.5, metalness: 0.2 });

    const body = new T.Mesh(new T.BoxGeometry(0.42, 0.32, 0.36), bodyMat);
    body.position.set(pumpX, 0.34, pumpZ);
    body.castShadow = true;
    group.add(body);

    const cap = new T.Mesh(new T.CylinderGeometry(0.09, 0.11, 0.08, 12), bodyMat);
    cap.position.set(pumpX, 0.54, pumpZ);
    group.add(cap);

    const riser = new T.Mesh(new T.CylinderGeometry(0.022, 0.022, 1.48, 8), tubeMat);
    riser.position.set(pumpX, 1.24, pumpZ);
    group.add(riser);

    const horizontal = new T.Mesh(new T.CylinderGeometry(0.022, 0.022, 0.95, 8), tubeMat);
    horizontal.rotation.x = Math.PI / 2;
    horizontal.position.set(pumpX, 1.98, pumpZ - 0.475);
    group.add(horizontal);

    const nozzle = new T.Mesh(new T.CylinderGeometry(0.045, 0.03, 0.14, 8), bodyMat);
    nozzle.position.set(pumpX, 1.91, nozzleZ);
    group.add(nozzle);

    const positions = new Float32Array(DROPLET_COUNT * 3);
    const dropletAttrs = [];
    for (let i = 0; i < DROPLET_COUNT; i += 1) {
        const x = pumpX + (Math.random() - 0.5) * 0.2;
        const z = nozzleZ + (Math.random() - 0.5) * 0.2;
        const y = 1.84 - Math.random() * 0.68;
        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;
        dropletAttrs.push({ x, z, y, speed: 0.9 + Math.random() * 1.2 });
    }
    const dropletGeo = new T.BufferGeometry();
    dropletGeo.setAttribute("position", new T.BufferAttribute(positions, 3));
    const droplets = new T.Points(
        dropletGeo,
        new T.PointsMaterial({
            color: 0x7fd8ff,
            size: 0.06,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
        })
    );
    droplets.visible = false;
    group.add(droplets);

    const hit = new T.Mesh(new T.BoxGeometry(0.75, 1.0, 0.7), hitMat);
    hit.position.set(pumpX, 0.65, pumpZ);
    hit.userData.actuator = "pump";
    group.add(hit);

    return { group, droplets, dropletAttrs, hit };
}

/* ── 交互与动画 ───────────────────────────── */

function blockContextMenu(event) {
    event.stopPropagation();
}

function updatePointer(event) {
    if (!renderer || !camera || !pointer) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
}

function pickActuator() {
    if (!raycaster || !pointer || !sceneParts) return null;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects(getActiveHitTargets(), false);
    return hits.length ? hits[0].object.userData.actuator : null;
}

function bindPointer() {
    const canvas = renderer.domElement;

    const onMove = (event) => {
        updatePointer(event);
        const hit = pickActuator();
        canvas.style.cursor = hit ? "pointer" : (pointerDown ? "grabbing" : "grab");
    };

    const onDown = (event) => {
        if (event.button !== 0) return;
        pointerDown = { x: event.clientX, y: event.clientY };
        lastPointerDown = { x: event.clientX, y: event.clientY };
        canvas.style.cursor = "grabbing";
    };

    const onUp = (event) => {
        if (event.button !== 0) return;
        pointerDown = null;
        updatePointer(event);
        canvas.style.cursor = pickActuator() ? "pointer" : "grab";
    };

    const onClick = (event) => {
        const start = lastPointerDown;
        lastPointerDown = null;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;

        updatePointer(event);
        const hit = pickActuator();
        if (hit) openPanel(hit);
        else closePanel();
    };

    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    canvas.addEventListener("click", onClick);
    canvasHandlers = { canvas, onMove, onDown, onUp, onClick };
}

function updatePlants(time, fanSpeed = 0) {
    if (!sceneParts) return;
    const fanRatio = Math.min(100, Math.max(0, fanSpeed)) / 100;
    const amp = 0.03 + fanRatio * 0.05;

    sceneParts.plants.forEach((plant) => {
        plant.group.rotation.z = Math.sin(time * 0.7 + plant.phase) * amp;
        plant.group.rotation.x = Math.sin(time * 0.55 + plant.phase * 1.3) * amp * 0.6;
    });
}

/* ── 数据与界面状态 ───────────────────────── */

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

function isNewDevice(device) {
    return Boolean(device && (device.led_mode || device.fan_mode || device.pump_mode));
}

function getActiveHitTargets() {
    if (!sceneParts) return [];
    if (!isNewDevice(state.device)) return [sceneParts.lamp.hit];
    return sceneParts.hitTargets;
}

function refreshUi() {
    if (state.selectedDeviceId !== lastPanelDeviceId && panelOpenActuator) {
        closePanel();
    }
    lastPanelDeviceId = state.selectedDeviceId;
    renderHud();
    renderMetrics();
    updateOfflineVisual();
    if (panelOpenActuator && !panelDragging) renderPanel();
}

function renderHud() {
    const hud = document.getElementById("box-hud");
    if (!hud) return;

    const device = state.device;
    if (!device) {
        hud.innerHTML = '<div class="box-hud-head"><i class="legend-dot is-idle"></i><strong>等待设备接入</strong></div>';
        return;
    }

    const online = state.connection === "online";
    const alerts = online ? (state.alerts || []) : [];
    const alertCount = alerts.length;
    const tone = !online ? "idle" : alertCount ? "warn" : "live";
    let statusText = "运行正常";
    if (!online) statusText = state.connection === "backend_down" ? "服务连接中断" : "设备离线";
    else if (alertCount) statusText = `指标越限 ${alertCount} 项`;

    const name = device.display_name && device.display_name !== device.device_id
        ? `${device.display_name}（${device.device_id}）`
        : (device.device_id || state.selectedDeviceId || "--");
    const alertLabels = alerts
        .map((item) => METRICS.find((metric) => metric.key === item.metric)?.label || item.metric)
        .join(" / ");

    hud.innerHTML = `
        <div class="box-hud-head">
            <i class="legend-dot is-${tone}"></i>
            <strong>${escapeHtml(name)}</strong>
        </div>
        <div class="box-hud-body">
            <span>状态 ${escapeHtml(statusText)}</span>
            <span>最近上报 ${escapeHtml(device.last_upload_time || "--")}</span>
            <span>越限指标 ${escapeHtml(alertLabels || "无")}</span>
        </div>
    `;
}

function renderMetrics() {
    const container = document.getElementById("box-metrics");
    if (!container) return;

    const online = state.connection === "online" && Boolean(state.device);
    const alertMetrics = new Set(online ? (state.alerts || []).map((item) => item.metric) : []);

    container.innerHTML = METRICS.map((metric) => {
        const raw = online && state.realtime ? state.realtime[metric.key] : null;
        const value = raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
        const hasValue = Number.isFinite(value);
        const isWarn = online && hasValue && alertMetrics.has(metric.key);

        let stateText = "--";
        if (!online) stateText = state.device ? "离线" : "--";
        else if (hasValue) stateText = isWarn ? "越限" : "正常";

        return `
            <article class="box-metric ${isWarn ? "is-warn" : ""}" data-metric="${metric.key}">
                <span class="box-metric-label">${metric.label}</span>
                <strong class="box-metric-value">${hasValue ? value.toFixed(metric.decimals) : "--"}<em>${metric.unit}</em></strong>
                <i class="box-metric-state">${stateText}</i>
            </article>
        `;
    }).join("");
}

function updateOfflineVisual() {
    const wrap = document.getElementById("box-canvas-wrap");
    const note = document.getElementById("box-offline-note");
    const offline = Boolean(state.selectedDeviceId) && state.connection !== "online";

    if (wrap) wrap.classList.toggle("is-offline", offline);
    if (!note) return;

    if (offline) {
        note.hidden = false;
        note.textContent = state.connection === "backend_down"
            ? "服务连接中断 · 显示最后上报状态"
            : "设备离线 · 显示最后上报状态";
    } else {
        note.hidden = true;
    }
}

/* ── 执行器控制面板 ───────────────────────── */

const PANEL_NAMES = { led: "补光灯", fan: "风扇", pump: "水泵" };
const COMMAND_NAMES = { led: "set_led", fan: "set_fan", pump: "set_pump" };
const MODE_LABELS = { auto: "自动", manual: "手动", off: "关闭" };
const COMMAND_STATUS_LABELS = {
    pending: "待执行",
    delivered: "等待回执",
    executed: "已执行",
    failed: "失败",
    expired: "已过期",
};

function handleKeydown(event) {
    if (event.key === "Escape" && panelOpenActuator) closePanel();
}

function openPanel(actuator) {
    if (!actuator || !sceneParts) return;
    if (!isNewDevice(state.device) && actuator !== "led") return;

    panelOpenActuator = actuator;
    lastPanelDeviceId = state.selectedDeviceId;
    renderPanel();
    updatePanelAnchor();
}

function closePanel() {
    panelOpenActuator = null;
    panelAnchor = null;
    panelDragging = false;

    const panel = document.getElementById("box-panel");
    if (!panel) return;
    panel.hidden = true;
    panel.innerHTML = "";
    delete panel.dataset.actuator;
}

function formatLatestCommand() {
    const command = state.latestCommand;
    if (!command) return "最近指令：--";
    const label = COMMAND_STATUS_LABELS[command.status] || command.status || "未知";
    const id = command.id !== undefined && command.id !== null ? `（#${command.id}）` : "";
    return `最近指令：${label}${id}${command.result ? ` · ${command.result}` : ""}`;
}

function renderPanel() {
    const panel = document.getElementById("box-panel");
    if (!panel) return;

    if (!panelOpenActuator) {
        panel.hidden = true;
        panel.innerHTML = "";
        delete panel.dataset.actuator;
        return;
    }

    const device = state.device || {};
    const newDevice = isNewDevice(device);
    const online = state.connection === "online" && Boolean(state.device);
    if (!newDevice && panelOpenActuator !== "led") {
        closePanel();
        return;
    }

    panel.hidden = false;
    panel.dataset.actuator = panelOpenActuator;
    panel.innerHTML = newDevice
        ? renderNewDevicePanel(panelOpenActuator, device, online)
        : renderLegacyPanel(device, online);
    bindPanelEvents(panel, newDevice, online, device);
}

function renderNewDevicePanel(name, device, online) {
    const title = PANEL_NAMES[name] || "执行器";
    const mode = device[`${name}_mode`] || "";
    const speedKey = name === "led" ? "led_brightness" : `${name}_speed`;
    const speed = clamp(Number(device[speedKey]) || 0, 0, 100);
    const specialLed = name === "led" && (mode === "breathe" || mode === "blink");

    let modeText = "未知";
    if (specialLed) modeText = mode === "breathe" ? "呼吸灯" : "闪烁";
    else if (MODE_LABELS[mode]) modeText = MODE_LABELS[mode];
    const statusText = specialLed ? modeText : `${modeText} · ${speed}%`;

    const modeButtons = ["auto", "manual", "off"].map((item) => `
        <button type="button" class="chip box-chip ${mode === item && !specialLed ? "is-active" : ""}"
                data-mode="${item}"${online ? "" : " disabled"}>${MODE_LABELS[item]}</button>
    `).join("");

    const sliderDisabled = !online || mode !== "manual" || specialLed;
    const speedLabel = name === "led" ? "亮度" : "速度";

    return `
        <div class="box-panel-head">
            <strong>${title}</strong>
            <button type="button" class="box-panel-close" aria-label="关闭">×</button>
        </div>
        <div class="box-panel-status">${escapeHtml(statusText)}</div>
        <div class="chip-row">${modeButtons}</div>
        <label class="box-panel-slider">
            <span>${speedLabel}</span>
            <em data-panel-speed>${speed}%</em>
            <input type="range" min="0" max="100" step="1" value="${speed}"
                   data-panel-slider${sliderDisabled ? " disabled" : ""}>
        </label>
        <div class="box-panel-meta">${escapeHtml(formatLatestCommand())}</div>
        ${online ? "" : '<div class="box-panel-hint">设备离线，无法下发指令</div>'}
    `;
}

function renderLegacyPanel(device, online) {
    const mode = device.control_mode || "";
    const light = device.light_state || "";
    const modeText = mode === "auto" ? "自动" : mode === "manual" ? "手动" : "未知";
    const lightText = light === "on" ? "开" : light === "off" ? "关" : "未知";

    const modeButtons = ["auto", "manual"].map((item) => `
        <button type="button" class="chip box-chip ${mode === item ? "is-active" : ""}"
                data-legacy-mode="${item}"${online ? "" : " disabled"}>${MODE_LABELS[item]}</button>
    `).join("");
    const switchDisabled = !online || mode !== "manual";

    return `
        <div class="box-panel-head">
            <strong>补光灯</strong>
            <button type="button" class="box-panel-close" aria-label="关闭">×</button>
        </div>
        <div class="box-panel-status">控制模式：${modeText} · 补光灯：${lightText}</div>
        <div class="chip-row">${modeButtons}</div>
        <label class="switch-row box-panel-switch">
            <input type="checkbox" data-light-switch${light === "on" ? " checked" : ""}${switchDisabled ? " disabled" : ""}>
            <span class="switch-ui"></span>
            <span>补光灯</span>
        </label>
        <div class="box-panel-meta">${escapeHtml(formatLatestCommand())}</div>
        ${online ? "" : '<div class="box-panel-hint">设备离线，无法下发指令</div>'}
    `;
}

function bindPanelEvents(panel, newDevice, online, device) {
    const closeButton = panel.querySelector(".box-panel-close");
    if (closeButton) closeButton.addEventListener("click", closePanel);

    panel.onpointerdown = () => {
        panelDragging = true;
    };
    const releaseDrag = () => {
        panelDragging = false;
    };
    panel.onpointerup = releaseDrag;
    panel.onpointercancel = releaseDrag;

    if (newDevice) {
        const name = panelOpenActuator;
        const commandName = COMMAND_NAMES[name];
        const paramKey = name === "led" ? "brightness" : "speed";
        const speedKey = name === "led" ? "led_brightness" : `${name}_speed`;
        const reportedSpeed = clamp(Number(device[speedKey]) || 0, 0, 100);
        const slider = panel.querySelector("[data-panel-slider]");

        panel.querySelectorAll("[data-mode]").forEach((button) => {
            button.addEventListener("click", () => {
                if (!online) return;
                const mode = button.dataset.mode;
                const params = { mode };
                if (mode === "manual") {
                    params[paramKey] = slider
                        ? clamp(Number(slider.value) || 0, 0, 100)
                        : reportedSpeed;
                }
                sendCommand(commandName, params);
            });
        });

        if (slider) {
            slider.addEventListener("input", () => {
                const readout = panel.querySelector("[data-panel-speed]");
                if (readout) readout.textContent = `${clamp(Number(slider.value) || 0, 0, 100)}%`;
            });
            slider.addEventListener("change", () => {
                if (!online) return;
                const value = clamp(Number(slider.value) || 0, 0, 100);
                sendCommand(commandName, { mode: "manual", [paramKey]: value });
            });
        }
        return;
    }

    panel.querySelectorAll("[data-legacy-mode]").forEach((button) => {
        button.addEventListener("click", () => {
            if (!online) return;
            sendCommand("set_mode", { mode: button.dataset.legacyMode });
        });
    });

    const lightSwitch = panel.querySelector("[data-light-switch]");
    if (lightSwitch) {
        lightSwitch.addEventListener("change", () => {
            if (!online) return;
            sendCommand("set_light", { state: lightSwitch.checked ? "on" : "off" });
        });
    }
}

function updatePanelAnchor() {
    const panel = document.getElementById("box-panel");
    const wrap = document.getElementById("box-canvas-wrap");
    if (!panel || panel.hidden || !panelOpenActuator || !sceneParts || !camera) return;
    if (!panelVector || !panelProjected || !wrap) return;

    const hitMap = {
        led: sceneParts.lamp.hit,
        fan: sceneParts.fan.hit,
        pump: sceneParts.pump.hit,
    };
    const target = hitMap[panelOpenActuator];
    if (!target) return;

    target.getWorldPosition(panelVector);
    panelVector.y += 0.25;
    panelProjected.copy(panelVector).project(camera);

    const rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const px = (panelProjected.x * 0.5 + 0.5) * rect.width;
    const py = (-panelProjected.y * 0.5 + 0.5) * rect.height;
    const panelW = panel.offsetWidth || 232;
    const panelH = panel.offsetHeight || 190;
    const margin = 12;

    const left = clamp(px - panelW / 2, margin, Math.max(margin, rect.width - panelW - margin));
    const top = clamp(py - panelH - 14, margin, Math.max(margin, rect.height - panelH - margin));
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
}

function updateScene(delta, time) {
    if (!sceneParts) return;

    const parts = sceneParts;
    const device = state.device || {};
    const online = state.connection === "online" && Boolean(state.device);
    const newDevice = isNewDevice(device);

    parts.fan.group.visible = newDevice;
    parts.pump.group.visible = newDevice;

    const brightness = newDevice
        ? clamp(Number(device.led_brightness) || 0, 0, 100)
        : (device.light_state === "on" ? 100 : 0);
    const lightRatio = brightness / 100;
    parts.lamp.light.intensity = lightRatio * 1.6;
    parts.lamp.barMat.emissiveIntensity = 0.05 + lightRatio * 1.25;

    const fanSpeed = newDevice ? clamp(Number(device.fan_speed) || 0, 0, 100) : 0;
    if (newDevice && online) {
        const fanRatio = fanSpeed / 100;
        if (fanSpeed > 0) parts.fan.blades.rotation.z += delta * fanRatio * 10;
        parts.fan.bladeMat.emissiveIntensity = 0.08 + fanRatio * 0.7;
    }

    const pumpSpeed = newDevice ? clamp(Number(device.pump_speed) || 0, 0, 100) : 0;
    const pumpRunning = newDevice && online && pumpSpeed > 0;
    if (!pumpRunning) {
        parts.pump.droplets.visible = false;
    } else {
        parts.pump.droplets.visible = true;
        const positions = parts.pump.droplets.geometry.attributes.position;
        const array = positions.array;
        const activeCount = Math.round((DROPLET_COUNT * pumpSpeed) / 100);
        parts.pump.dropletAttrs.forEach((drop, i) => {
            if (i >= activeCount) {
                array[i * 3 + 1] = -10;
                return;
            }
            drop.y -= drop.speed * delta;
            if (drop.y < BOX.SOIL_TOP + 0.02) {
                drop.y = 1.84;
                drop.x = -1.9 + (Math.random() - 0.5) * 0.2;
                drop.z = 0.55 + (Math.random() - 0.5) * 0.2;
            }
            array[i * 3] = drop.x;
            array[i * 3 + 1] = drop.y;
            array[i * 3 + 2] = drop.z;
        });
        positions.needsUpdate = true;
    }

    const soilRaw = online && state.realtime ? state.realtime.soil_humidity : null;
    const soilValue = soilRaw === null || soilRaw === undefined || soilRaw === "" ? NaN : Number(soilRaw);
    if (Number.isFinite(soilValue)) {
        parts.soilMat.color.copy(drySoilColor).lerp(wetSoilColor, clamp(soilValue, 0, 100) / 100);
    } else {
        parts.soilMat.color.setHex(0x4a3524);
    }

    updatePlants(time, newDevice && online ? fanSpeed : 0);

    const alertCount = online ? (state.alerts || []).length : 0;
    let statusColor = 0x5c6f60;
    if (online) statusColor = alertCount ? 0xff6d5e : 0x8fe388;
    parts.statusLight.material.color.setHex(statusColor);
    parts.statusLight.material.emissive.setHex(statusColor);
    if (!online) parts.statusLight.material.emissiveIntensity = 0.35;
    else if (alertCount) parts.statusLight.material.emissiveIntensity = 0.8 + Math.sin(time * 4) * 0.35;
    else parts.statusLight.material.emissiveIntensity = 0.65;
}

function animate() {
    if (!mounted) return;
    rafId = requestAnimationFrame(animate);

    const delta = Math.min(clock.getDelta(), 0.05);
    const time = clock.elapsedTime;

    updateScene(delta, time);

    controls.update();
    updatePanelAnchor();
    renderer.render(scene, camera);
}
