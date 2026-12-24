/* ═════════════════════════════════════════════
   农芯智联 · 园区三维沙盘
   深色夜间温室：玻璃棚体 / 苗床作物 / 流动灌溉 / 每棚独立数据
   ═════════════════════════════════════════════ */

(function () {
    "use strict";

    /* 与 config.js 的 API_BASE 保持一致，支持部署时用 window.AGRI_API_BASE 覆盖 */
    const API = (window.AGRI_API_BASE || "http://127.0.0.1:5000/api").replace(/\/$/, "");
    const AUTH_TOKEN_KEY = "agri_iot_auth_token";
    const SESSION_KEY = "agri_iot_session";
    const POLL_MS = 5000;
    let redirectingToLogin = false;

    const METRICS = [
        { key: "soil_humidity", label: "土壤湿度", unit: "%", decimals: 1 },
        { key: "env_temperature", label: "环境温度", unit: "°C", decimals: 1 },
        { key: "env_humidity", label: "环境湿度", unit: "%", decimals: 1 },
        { key: "brightness", label: "光照强度", unit: "%", decimals: 0 },
        { key: "co2_ppm", label: "CO₂ 浓度", unit: "ppm", decimals: 0 },
    ];

    const THRESHOLD_MAP = {
        soil_humidity: ["soil_humidity_min", "soil_humidity_max"],
        env_temperature: ["env_temp_min", "env_temp_max"],
        env_humidity: ["env_humidity_min", "env_humidity_max"],
        brightness: ["brightness_min", "brightness_max"],
        co2_ppm: ["co2_min", "co2_max"],
    };

    /* 棚体尺寸 */
    const HOUSE_W = 12;
    const HOUSE_L = 20;
    const WALL_H = 4.2;
    const RIDGE_H = 1.6;

    const BED_W = 3.5;
    const BED_L = 4.2;
    const BED_H = 0.6;
    const BED_COLS = 2;
    const BED_ROWS = 3;

    const GROW_CYCLE = 46;
    const GROW_PHASE = 34;

    /* 每株作物：7 片外叶 + 3 片心叶 */
    const LEAVES_OUTER = 7;
    const LEAVES_INNER = 3;
    const LEAVES = LEAVES_OUTER + LEAVES_INNER;

    /* 三棚，范围集中在棚区 */
    const HOUSES = [
        { name: "智能温室 A", x: -20, bound: true },
        { name: "智能温室 B", x: 0, bound: false },
        { name: "智能温室 C", x: 20, bound: false },
    ];

    /* 各棚相对基准的偏移，形成不同数值 */
    const OFFSETS = [
        { env_temperature: 0, env_humidity: 0, soil_humidity: 0, brightness: 0, co2_ppm: 0 },
        { env_temperature: 1.9, env_humidity: -6.5, soil_humidity: -9, brightness: 9, co2_ppm: 95 },
        { env_temperature: -1.4, env_humidity: 5.2, soil_humidity: 6, brightness: -13, co2_ppm: -70 },
    ];

    /* 无真实数据时的仿真基线 */
    const SIM_BASE = [
        { env_temperature: 24.6, env_humidity: 62, soil_humidity: 46, brightness: 68, co2_ppm: 780 },
        { env_temperature: 26.4, env_humidity: 55, soil_humidity: 37, brightness: 76, co2_ppm: 875 },
        { env_temperature: 23.1, env_humidity: 68, soil_humidity: 53, brightness: 58, co2_ppm: 705 },
    ];

    let mounted = false;
    let host = null;
    let renderer = null;
    let scene = null;
    let camera = null;
    let controls = null;
    let clock3d = null;
    let rafId = null;
    let pollTimer = null;
    let resizeObserver = null;
    let raycaster = null;
    let pointer = null;
    let houses = [];
    let pond = null;
    let pickTargets = [];
    let selected = 0;
    let frameCount = 0;

    let deviceId = "";
    let latest = null;
    let thresholds = null;
    let online = false;

    /* 每棚 irrigation 阀门（用户可开关） */
    let valves = [true, true, true];

    /* 每棚循环风扇开关 */
    let fans = [true, false, true];

    /* 每棚目标温度与当前模拟温度 */
    let targets = [24, 25, 23];
    let tempState = [NaN, NaN, NaN];

    /* 自动旋转：用户操作时暂停，空闲后恢复 */
    let autoRotateTimer = null;

    /* 键盘平移状态 */
    const keyState = { w: false, a: false, s: false, d: false, up: false, down: false, left: false, right: false };

    /* ── 工具 ─────────────────────────────────── */

    function roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    function fmt(value, decimals) {
        return Number.isFinite(value) ? value.toFixed(decimals) : "--";
    }

    function bedZ(row) {
        return -6.6 + row * 6.6;
    }

    function authHeaders() {
        const headers = {};
        const token = localStorage.getItem(AUTH_TOKEN_KEY) || "";
        if (token) headers["X-Auth-Token"] = token;
        return headers;
    }

    function clearSessionAndRedirect() {
        localStorage.removeItem(SESSION_KEY);
        localStorage.removeItem(AUTH_TOKEN_KEY);
        if (redirectingToLogin) return;
        redirectingToLogin = true;
        if (window.location.pathname.split("/").pop() !== "login.html") {
            window.location.replace("login.html");
        }
    }

    async function fetchData(path, params) {
        const url = new URL(API + path);
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== "") {
                url.searchParams.set(key, value);
            }
        });
        const response = await fetch(url.toString(), { headers: authHeaders() });
        const payload = await response.json().catch(() => ({}));
        if (response.status === 401) {
            clearSessionAndRedirect();
            throw new Error(payload.msg || "登录已过期，请重新登录");
        }
        if (!response.ok || payload.status !== "success") {
            throw new Error(payload.msg || "请求失败");
        }
        return payload.data;
    }

    /* ── 数据 ─────────────────────────────────── */

    async function loadData() {
        try {
            if (!deviceId) {
                const devices = await fetchData("/devices");
                const list = Array.isArray(devices) ? devices : devices.rows || [];
                if (list.length) deviceId = list[0].device_id;
            }

            if (!deviceId) {
                online = false;
                latest = null;
                renderSceneState();
                return;
            }

            const [realtime, status, threshold] = await Promise.all([
                fetchData("/data/realtime", { device_id: deviceId }).catch(() => null),
                fetchData("/device/status", { device_id: deviceId }).catch(() => null),
                fetchData("/threshold/get", { device_id: deviceId }).catch(() => null),
            ]);

            latest = realtime || null;
            thresholds = threshold || null;
            online = Boolean(status && status.online);

            renderSceneState();
        } catch (error) {
            online = false;
            latest = null;
            renderSceneState();
        }
    }

    /* 每棚独立数值：真实数据 + 偏移，或仿真基线 + 波动 */
    function metricsFor(index, time) {
        const out = {};

        if (latest) {
            const offset = OFFSETS[index] || OFFSETS[0];
            METRICS.forEach((metric) => {
                const base = Number(latest[metric.key]);
                if (!Number.isFinite(base)) {
                    out[metric.key] = NaN;
                    return;
                }
                const drift = Math.sin(time / 19 + index * 1.6) * (metric.key === "co2_ppm" ? 12 : 0.5);
                out[metric.key] = base + (offset[metric.key] || 0) + drift;
            });
            applyThermalControl(index, out);
            return out;
        }

        const sim = SIM_BASE[index] || SIM_BASE[0];
        METRICS.forEach((metric) => {
            const wave = Math.sin(time / 24 + index * 1.7) * (metric.key === "co2_ppm" ? 16 : 1.5);
            out[metric.key] = sim[metric.key] + wave;
        });
        applyThermalControl(index, out);
        return out;
    }

    /* 目标温度控制：当前温度逐步向设定值靠拢 */
    function applyThermalControl(index, values) {
        const target = targets[index];
        const current = Number(values.env_temperature);
        if (!Number.isFinite(current)) {
            tempState[index] = NaN;
            return;
        }
        if (!Number.isFinite(tempState[index])) tempState[index] = current;
        tempState[index] += (target - tempState[index]) * 0.3;
        values.env_temperature = tempState[index];
    }

    function exceededOf(values) {
        if (!values || !thresholds) return [];
        const out = [];
        METRICS.forEach((metric) => {
            const value = Number(values[metric.key]);
            if (!Number.isFinite(value)) return;
            const [minKey, maxKey] = THRESHOLD_MAP[metric.key];
            const min = Number(thresholds[minKey]);
            const max = Number(thresholds[maxKey]);
            if (Number.isFinite(min) && value < min) out.push(metric.key);
            else if (Number.isFinite(max) && value > max) out.push(metric.key);
        });
        return out;
    }

    function soilColorFor(humidity) {
        const dry = new THREE.Color(0x6f5638);
        const wet = new THREE.Color(0x2b1e12);
        const ratio = Number.isFinite(humidity) ? Math.min(100, Math.max(0, humidity)) / 100 : 0.45;
        return dry.clone().lerp(wet, ratio);
    }

    /* ── 场景 ─────────────────────────────────── */

    function buildSky() {
        scene.background = new THREE.Color(0x070d0a);
    }

    function buildLights() {
        scene.add(new THREE.HemisphereLight(0x9fd8b0, 0x0a1a12, 0.6));

        const moon = new THREE.DirectionalLight(0xc4ebcf, 1.0);
        moon.position.set(34, 52, 28);
        moon.castShadow = true;
        moon.shadow.mapSize.set(2048, 2048);
        moon.shadow.camera.left = -70;
        moon.shadow.camera.right = 70;
        moon.shadow.camera.top = 60;
        moon.shadow.camera.bottom = -60;
        moon.shadow.camera.near = 10;
        moon.shadow.camera.far = 180;
        moon.shadow.bias = -0.0009;
        scene.add(moon);

        const rim = new THREE.DirectionalLight(0x4fd8c4, 0.4);
        rim.position.set(-30, 22, -30);
        scene.add(rim);
    }

    function buildGround() {
        const grass = new THREE.Mesh(
            new THREE.PlaneGeometry(150, 100),
            new THREE.MeshStandardMaterial({ color: 0x0d1712, roughness: 1 })
        );
        grass.rotation.x = -Math.PI / 2;
        grass.receiveShadow = true;
        scene.add(grass);

        const patchMat = new THREE.MeshStandardMaterial({ color: 0x0a120e, roughness: 1 });
        for (let i = 0; i < 8; i += 1) {
            const patch = new THREE.Mesh(new THREE.CircleGeometry(3 + Math.random() * 5, 14), patchMat);
            patch.rotation.x = -Math.PI / 2;
            patch.position.set(-55 + Math.random() * 110, 0.012, -40 + Math.random() * 80);
            patch.receiveShadow = true;
            scene.add(patch);
        }

        /* 初版地面：绿色网格 + 中心光晕 */
        const grid = new THREE.GridHelper(150, 38, 0x2a4333, 0x17251c);
        grid.material.transparent = true;
        grid.material.opacity = 0.5;
        grid.position.y = 0.02;
        scene.add(grid);

        const halo = new THREE.Mesh(
            new THREE.RingGeometry(26, 40, 64),
            new THREE.MeshBasicMaterial({
                color: 0x8fe388,
                transparent: true,
                opacity: 0.06,
                side: THREE.DoubleSide,
            })
        );
        halo.rotation.x = -Math.PI / 2;
        halo.position.y = 0.03;
        scene.add(halo);

        const roadMat = new THREE.MeshStandardMaterial({ color: 0x14211a, roughness: 0.95 });
        [-13.5, 13.5].forEach((z) => {
            const road = new THREE.Mesh(new THREE.BoxGeometry(112, 0.1, 5.4), roadMat);
            road.position.set(0, 0.05, z);
            road.receiveShadow = true;
            scene.add(road);
        });

        const seamMat = new THREE.MeshBasicMaterial({ color: 0x2c4a36, transparent: true, opacity: 0.55 });
        for (let x = -54; x <= 54; x += 9) {
            const seam = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.02, 5.4), seamMat);
            seam.position.set(x, 0.11, 13.5);
            scene.add(seam);
        }
    }

    function buildTrees() {
        const trunkMat = new THREE.MeshStandardMaterial({ color: 0x2c2418, roughness: 0.95 });
        const crownMat = new THREE.MeshStandardMaterial({ color: 0x1f452e, roughness: 0.95 });
        const crownMat2 = new THREE.MeshStandardMaterial({ color: 0x183a27, roughness: 0.95 });

        const spots = [
            [-42, -18], [42, -18], [-42, 20], [42, 20],
            [-30, -24], [30, -24],
        ];

        spots.forEach(([x, z], index) => {
            const tree = new THREE.Group();

            const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.32, 2.4, 7), trunkMat);
            trunk.position.y = 1.2;
            trunk.castShadow = true;
            tree.add(trunk);

            const crown = new THREE.Mesh(
                new THREE.SphereGeometry(1.7 + (index % 3) * 0.25, 10, 8),
                index % 2 ? crownMat : crownMat2
            );
            crown.position.y = 3.3;
            crown.scale.y = 1.12;
            crown.castShadow = true;
            tree.add(crown);

            const crown2 = new THREE.Mesh(new THREE.SphereGeometry(1.15, 9, 7), crownMat2);
            crown2.position.set(0.5, 4.4, 0.3);
            crown2.castShadow = true;
            tree.add(crown2);

            tree.position.set(x, 0, z);
            scene.add(tree);
        });
    }

    function buildPond() {
        const group = new THREE.Group();
        group.position.set(-40, 0, 17);

        const deck = new THREE.Mesh(
            new THREE.BoxGeometry(11, 0.2, 8),
            new THREE.MeshStandardMaterial({ color: 0x2b352f, roughness: 0.95 })
        );
        deck.position.y = 0.1;
        deck.receiveShadow = true;
        group.add(deck);

        const basin = new THREE.Mesh(
            new THREE.BoxGeometry(8.6, 0.42, 5.8),
            new THREE.MeshStandardMaterial({ color: 0x1a2420, roughness: 0.9 })
        );
        basin.position.y = 0.21;
        group.add(basin);

        const waterMat = new THREE.MeshPhysicalMaterial({
            color: 0x2f7f96,
            transparent: true,
            opacity: 0.82,
            roughness: 0.08,
            metalness: 0.1,
        });
        const water = new THREE.Mesh(new THREE.BoxGeometry(8, 0.07, 5.2), waterMat);
        water.position.y = 0.45;
        group.add(water);

        const ripple = new THREE.Mesh(
            new THREE.RingGeometry(0.9, 1.25, 30),
            new THREE.MeshBasicMaterial({
                color: 0xa8e6ff,
                transparent: true,
                opacity: 0.35,
                side: THREE.DoubleSide,
            })
        );
        ripple.rotation.x = -Math.PI / 2;
        ripple.position.y = 0.49;
        group.add(ripple);

        return { group, water, waterMat, ripple };
    }

    /* ── 标牌 ─────────────────────────────────── */

    function createBadge(name) {
        const canvas = document.createElement("canvas");
        canvas.width = 512;
        canvas.height = 232;
        const ctx = canvas.getContext("2d");
        const texture = new THREE.CanvasTexture(canvas);
        texture.anisotropy = 4;

        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthTest: false,
            depthWrite: false,
        }));
        sprite.scale.set(10, 4.5, 1);

        function draw({ title, value, unit, statusText, tone }) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            roundRect(ctx, 6, 6, canvas.width - 12, canvas.height - 12, 26);
            ctx.fillStyle = "rgba(10,20,15,0.9)";
            ctx.fill();
            ctx.strokeStyle = tone;
            ctx.lineWidth = 3;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(46, 56, 9, 0, Math.PI * 2);
            ctx.fillStyle = tone;
            ctx.fill();

            ctx.fillStyle = "#e8f1e6";
            ctx.font = "700 38px 'Noto Sans SC', 'Microsoft YaHei', sans-serif";
            ctx.fillText(title, 70, 69);

            ctx.font = "700 54px 'JetBrains Mono', Consolas, monospace";
            ctx.fillStyle = tone;
            ctx.fillText(value, 40, 158);
            const valueWidth = ctx.measureText(value).width;

            ctx.font = "500 27px 'Noto Sans SC', sans-serif";
            ctx.fillStyle = "#8fa392";
            ctx.fillText(unit, 40 + valueWidth + 10, 156);

            ctx.font = "500 25px 'Noto Sans SC', sans-serif";
            ctx.fillStyle = "#8fa392";
            ctx.fillText(statusText, 40, 203);

            texture.needsUpdate = true;
        }

        return { sprite, draw };
    }

    /* ── 作物叶片 ─────────────────────────────── */

    /* 叶形几何：沿 +Y 生长，叶尖向外下垂、叶面微内凹，避免球体般的塑料感 */
    function createLeafGeometry() {
        const LENGTH = 0.62;
        const SEG_W = 4;
        const SEG_L = 7;
        const positions = [];
        const indices = [];

        for (let i = 0; i <= SEG_L; i += 1) {
            const t = i / SEG_L;
            const halfWidth = 0.175 * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.85)), 0.75);

            for (let j = 0; j <= SEG_W; j += 1) {
                const u = (j / SEG_W) * 2 - 1;
                positions.push(
                    u * halfWidth,
                    t * LENGTH,
                    0.5 * t * t - 0.13 * u * u
                );
            }
        }

        for (let i = 0; i < SEG_L; i += 1) {
            for (let j = 0; j < SEG_W; j += 1) {
                const a = i * (SEG_W + 1) + j;
                const b = a + 1;
                const c = a + SEG_W + 1;
                const d = c + 1;
                indices.push(a, b, c, b, d, c);
            }
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        geometry.setIndex(indices);
        geometry.computeVertexNormals();
        return geometry;
    }

    /* 单株叶片参数：外叶放射展开，心叶直立，逐叶随机化避免整齐假象 */
    function makeLeaves() {
        const leaves = [];

        for (let k = 0; k < LEAVES_OUTER; k += 1) {
            leaves.push({
                az: (k / LEAVES_OUTER) * Math.PI * 2 + (Math.random() - 0.5) * 0.42,
                tilt: 0.45 + Math.random() * 0.28,
                len: 0.72 + Math.random() * 0.22,
                lift: 0.05 + Math.random() * 0.05,
                tone: Math.random(),
            });
        }

        for (let k = 0; k < LEAVES_INNER; k += 1) {
            leaves.push({
                az: (k / LEAVES_INNER) * Math.PI * 2 + Math.random() * 0.6,
                tilt: 0.1 + Math.random() * 0.16,
                len: 0.4 + Math.random() * 0.14,
                lift: 0.15 + Math.random() * 0.06,
                tone: 0.7 + Math.random() * 0.3,
            });
        }

        return leaves;
    }

    /* ── 温室 ─────────────────────────────────── */

    function createHouse(config, index) {
        const group = new THREE.Group();
        group.position.set(config.x, 0, 0);

        const W = HOUSE_W;
        const L = HOUSE_L;
        const H = WALL_H;
        const RIDGE = RIDGE_H;
        const floorY = 0.3;

        /* 基座 */
        const plinth = new THREE.Mesh(
            new THREE.BoxGeometry(W + 1.2, 0.3, L + 1.2),
            new THREE.MeshStandardMaterial({ color: 0x16241b, roughness: 0.95 })
        );
        plinth.position.y = 0.15;
        plinth.receiveShadow = true;
        plinth.castShadow = true;
        group.add(plinth);

        /* 玻璃：不受光的薄色膜，避免高光与叠加把整片画面洗白 */
        const glassMat = new THREE.MeshBasicMaterial({
            color: 0x8fe388,
            transparent: true,
            opacity: 0.05,
            side: THREE.DoubleSide,
            depthWrite: false,
        });

        const wallFrontGeo = new THREE.PlaneGeometry(W, H);
        const wallSideGeo = new THREE.PlaneGeometry(L, H);

        const back = new THREE.Mesh(wallFrontGeo, glassMat);
        back.position.set(0, floorY + H / 2, -L / 2);
        group.add(back);

        const left = new THREE.Mesh(wallSideGeo, glassMat);
        left.rotation.y = Math.PI / 2;
        left.position.set(-W / 2, floorY + H / 2, 0);
        group.add(left);

        const right = new THREE.Mesh(wallSideGeo, glassMat);
        right.rotation.y = -Math.PI / 2;
        right.position.set(W / 2, floorY + H / 2, 0);
        group.add(right);

        const doorW = 2.4;
        const frontSideW = (W - doorW) / 2;
        [-1, 1].forEach((sign) => {
            const segment = new THREE.Mesh(new THREE.PlaneGeometry(frontSideW, H), glassMat);
            segment.position.set(sign * (doorW / 2 + frontSideW / 2), floorY + H / 2, L / 2);
            group.add(segment);
        });

        const lintel = new THREE.Mesh(new THREE.PlaneGeometry(doorW, H - 2.5), glassMat);
        lintel.position.set(0, floorY + 2.5 + (H - 2.5) / 2, L / 2);
        group.add(lintel);

        /* 钢架 */
        const frameMat = new THREE.MeshStandardMaterial({
            color: 0x5f8a6f,
            roughness: 0.45,
            metalness: 0.4,
        });

        const postGeo = new THREE.BoxGeometry(0.14, H, 0.14);
        [-L / 2, -L / 4, 0, L / 4, L / 2].forEach((z) => {
            [-1, 1].forEach((sign) => {
                const post = new THREE.Mesh(postGeo, frameMat);
                post.position.set(sign * W / 2, floorY + H / 2, z);
                post.castShadow = true;
                group.add(post);
            });
        });

        [-W / 4, W / 4].forEach((x) => {
            [-1, 1].forEach((sign) => {
                const post = new THREE.Mesh(postGeo, frameMat);
                post.position.set(x, floorY + H / 2, sign * L / 2);
                post.castShadow = true;
                group.add(post);
            });
        });

        const eavesGeo = new THREE.BoxGeometry(0.12, 0.12, L);
        [-1, 1].forEach((sign) => {
            const beam = new THREE.Mesh(eavesGeo, frameMat);
            beam.position.set(sign * W / 2, floorY + H, 0);
            group.add(beam);
        });

        const frontBeam = new THREE.Mesh(new THREE.BoxGeometry(W, 0.12, 0.12), frameMat);
        frontBeam.position.set(0, floorY + H, L / 2);
        group.add(frontBeam);

        const backBeam = frontBeam.clone();
        backBeam.position.z = -L / 2;
        group.add(backBeam);

        /* 双坡屋顶 */
        const slope = Math.hypot(W / 2, RIDGE);
        const roofAngle = Math.atan(RIDGE / (W / 2));
        const roofGeo = new THREE.BoxGeometry(slope, 0.08, L);

        [-1, 1].forEach((sign) => {
            const panel = new THREE.Mesh(roofGeo, glassMat);
            panel.position.set(sign * W / 4, floorY + H + RIDGE / 2, 0);
            panel.rotation.z = -sign * roofAngle;
            group.add(panel);
        });

        const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.14, L), frameMat);
        ridge.position.set(0, floorY + H + RIDGE, 0);
        group.add(ridge);

        const gableShape = new THREE.Shape();
        gableShape.moveTo(-W / 2, 0);
        gableShape.lineTo(W / 2, 0);
        gableShape.lineTo(0, RIDGE);
        gableShape.closePath();
        const gableGeo = new THREE.ShapeGeometry(gableShape);

        [-1, 1].forEach((sign) => {
            const gable = new THREE.Mesh(gableGeo, glassMat);
            gable.position.set(0, floorY + H, sign * L / 2);
            group.add(gable);
        });

        /* 门 */
        const door = new THREE.Mesh(
            new THREE.BoxGeometry(doorW - 0.3, 2.4, 0.07),
            new THREE.MeshStandardMaterial({
                color: 0x4a6b5a,
                transparent: true,
                opacity: 0.34,
                roughness: 0.18,
                metalness: 0.2,
            })
        );
        door.position.set(0, floorY + 1.2, L / 2);
        group.add(door);

        const doorFrameMat = new THREE.MeshStandardMaterial({ color: 0x4f7a62, roughness: 0.5, metalness: 0.3 });
        [-1, 1].forEach((sign) => {
            const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.5, 0.12), doorFrameMat);
            post.position.set(sign * doorW / 2, floorY + 1.25, L / 2);
            group.add(post);
        });
        const doorTop = new THREE.Mesh(new THREE.BoxGeometry(doorW, 0.12, 0.12), doorFrameMat);
        doorTop.position.set(0, floorY + 2.5, L / 2);
        group.add(doorTop);

        /* 棚内补光灯（绿色调，与初版一致，光域限制在棚内） */
        const growLightA = new THREE.PointLight(0x8fe388, 0.9, 10, 2);
        growLightA.position.set(-2.5, floorY + 3.2, -4);
        group.add(growLightA);

        const growLightB = new THREE.PointLight(0x8fe388, 0.9, 10, 2);
        growLightB.position.set(2.5, floorY + 3.2, 4);
        group.add(growLightB);

        const lampBar = new THREE.Mesh(
            new THREE.BoxGeometry(0.1, 0.1, L - 4),
            new THREE.MeshStandardMaterial({ color: 0x1d3a2a, emissive: 0x8fe388, emissiveIntensity: 0.9 })
        );
        lampBar.position.set(0, floorY + 3.4, 0);
        group.add(lampBar);

        /* 苗床 */
        const bedFrameMat = new THREE.MeshStandardMaterial({ color: 0x5a6b58, roughness: 0.85 });
        const bedSoilMat = new THREE.MeshStandardMaterial({ color: 0x4a3524, roughness: 1 });

        const plants = [];
        const plantPositions = [];
        const flowOrigins = [];

        for (let row = 0; row < BED_ROWS; row += 1) {
            const z = bedZ(row);

            for (let col = 0; col < BED_COLS; col += 1) {
                const x = col === 0 ? -2.7 : 2.7;

                const frame = new THREE.Mesh(new THREE.BoxGeometry(BED_W, BED_H, BED_L), bedFrameMat);
                frame.position.set(x, floorY + BED_H / 2, z);
                frame.castShadow = true;
                frame.receiveShadow = true;
                group.add(frame);

                const soil = new THREE.Mesh(
                    new THREE.BoxGeometry(BED_W - 0.26, 0.1, BED_L - 0.26),
                    bedSoilMat
                );
                soil.position.set(x, floorY + BED_H + 0.02, z);
                soil.receiveShadow = true;
                group.add(soil);

                /* 滴灌带 */
                const tape = new THREE.Mesh(
                    new THREE.BoxGeometry(BED_W - 0.6, 0.045, 0.09),
                    new THREE.MeshStandardMaterial({ color: 0x1f2724, roughness: 0.7 })
                );
                tape.position.set(x, floorY + BED_H + 0.11, z);
                group.add(tape);

                flowOrigins.push({ x, y: floorY + BED_H + 0.14, z });

                /* 植株位置：3 排 × 6 株 */
                for (let r = 0; r < 3; r += 1) {
                    for (let c = 0; c < 6; c += 1) {
                        plants.push({
                            x: x - BED_W / 2 + 0.55 + c * ((BED_W - 1.1) / 5),
                            y: floorY + BED_H + 0.08,
                            z: z - BED_L / 2 + 0.62 + r * ((BED_L - 1.24) / 2),
                            phase: Math.random() * GROW_CYCLE,
                            base: 0.85 + Math.random() * 0.25,
                            rot: Math.random() * Math.PI * 2,
                            leaves: makeLeaves(),
                        });
                    }
                }
            }
        }

        /* 作物：真实叶形几何 + 逐叶着色，整棚实例化渲染 */
        const leafGeo = createLeafGeometry();
        const leafMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            roughness: 0.66,
            metalness: 0.02,
            side: THREE.DoubleSide,
        });
        const leafCount = plants.length * LEAVES;
        const leafMesh = new THREE.InstancedMesh(leafGeo, leafMat, leafCount);
        leafMesh.castShadow = true;
        leafMesh.receiveShadow = true;
        leafMesh.frustumCulled = false;
        group.add(leafMesh);

        const leafColor = new THREE.Color();
        plants.forEach((plant, i) => {
            plant.leaves.forEach((leaf, k) => {
                const hue = 0.235 + leaf.tone * 0.055;
                const light = k < LEAVES_OUTER ? 0.22 + leaf.tone * 0.16 : 0.34 + leaf.tone * 0.14;
                leafColor.setHSL(hue, 0.4 + leaf.tone * 0.2, light);
                leafMesh.setColorAt(i * LEAVES + k, leafColor);
            });
        });
        if (leafMesh.instanceColor) leafMesh.instanceColor.needsUpdate = true;

        /* 循环风扇：后墙中央，可开关、叶片随开关转动 */
        const fanGroup = new THREE.Group();
        fanGroup.position.set(0, floorY + 3.0, -L / 2 + 0.24);

        const fanCasingMat = new THREE.MeshStandardMaterial({
            color: 0x3f5a4c,
            roughness: 0.5,
            metalness: 0.5,
        });

        const fanCasing = new THREE.Mesh(
            new THREE.CylinderGeometry(1.05, 1.05, 0.22, 22, 1, true),
            fanCasingMat
        );
        fanCasing.rotation.x = Math.PI / 2;
        group.add(fanCasing);

        const fanRing = new THREE.Mesh(new THREE.TorusGeometry(1.0, 0.055, 8, 26), fanCasingMat);
        group.add(fanRing);

        const fanHub = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.24, 0.32, 14), fanCasingMat);
        fanHub.rotation.x = Math.PI / 2;
        group.add(fanHub);

        const fanGrilleMat = new THREE.MeshBasicMaterial({
            color: 0x2c4a3a,
            transparent: true,
            opacity: 0.45,
        });
        [0.38, 0.68, 0.97].forEach((radius) => {
            const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.012, 6, 28), fanGrilleMat);
            ring.position.z = 0.14;
            group.add(ring);
        });

        const fanBlades = new THREE.Group();
        fanBlades.position.z = 0.1;
        group.add(fanBlades);

        const bladeMat = new THREE.MeshStandardMaterial({
            color: 0x9fb8a8,
            roughness: 0.38,
            metalness: 0.55,
            emissive: 0x1c3326,
            emissiveIntensity: 0.4,
        });
        for (let b = 0; b < 5; b += 1) {
            const blade = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.78, 0.03), bladeMat);
            blade.position.set(0, 0.5, 0);
            blade.rotation.y = 0.55;
            const pivot = new THREE.Group();
            pivot.rotation.z = (b / 5) * Math.PI * 2;
            pivot.add(blade);
            fanBlades.add(pivot);
        }

        group.add(fanGroup);

        /* 灌溉流动水：沿滴灌带移动的亮点 */
        const FLOW_COUNT = 36;
        const flowPositions = new Float32Array(FLOW_COUNT * 3);
        const flowSpeed = new Float32Array(FLOW_COUNT);
        const flowBase = [];

        for (let i = 0; i < FLOW_COUNT; i += 1) {
            const origin = flowOrigins[i % flowOrigins.length];
            flowBase.push(origin);
            flowPositions[i * 3] = origin.x + (Math.random() - 0.5) * (BED_W - 0.8);
            flowPositions[i * 3 + 1] = origin.y;
            flowPositions[i * 3 + 2] = origin.z + (Math.random() - 0.5) * BED_L;
            flowSpeed[i] = 0.8 + Math.random() * 0.7;
        }

        const flowGeo = new THREE.BufferGeometry();
        flowGeo.setAttribute("position", new THREE.BufferAttribute(flowPositions, 3));
        const flowMat = new THREE.PointsMaterial({
            color: 0x9fe4ff,
            size: 0.16,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
        });
        const flow = new THREE.Points(flowGeo, flowMat);
        group.add(flow);

        /* 喷头（阀门开启时喷淋） */
        const nozzleMat = new THREE.MeshStandardMaterial({ color: 0x49565a, roughness: 0.6, metalness: 0.4 });
        [-6.5, 0, 6.5].forEach((z) => {
            const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.26, 6), nozzleMat);
            nozzle.position.set(0, floorY + 3.15, z);
            group.add(nozzle);
        });

        const sprayCount = 40;
        const sprayPos = new Float32Array(sprayCount * 3);
        const spraySpeed = new Float32Array(sprayCount);
        for (let i = 0; i < sprayCount; i += 1) {
            sprayPos[i * 3] = -4.2 + Math.random() * 8.4;
            sprayPos[i * 3 + 1] = 1.2 + Math.random() * 1.8;
            sprayPos[i * 3 + 2] = -6 + Math.random() * 12;
            spraySpeed[i] = 1.6 + Math.random() * 1.2;
        }
        const sprayGeo = new THREE.BufferGeometry();
        sprayGeo.setAttribute("position", new THREE.BufferAttribute(sprayPos, 3));
        const sprayMat = new THREE.PointsMaterial({
            color: 0xbfe9ff,
            size: 0.1,
            transparent: true,
            opacity: 0.5,
            depthWrite: false,
        });
        const spray = new THREE.Points(sprayGeo, sprayMat);
        group.add(spray);

        /* 状态灯 */
        const warningLight = new THREE.Mesh(
            new THREE.SphereGeometry(0.2, 12, 10),
            new THREE.MeshStandardMaterial({
                color: 0x4caf50,
                emissive: 0x4caf50,
                emissiveIntensity: 0.8,
            })
        );
        warningLight.position.set(0, floorY + H + RIDGE + 0.35, -L / 2 + 1);
        group.add(warningLight);

        /* 标牌 */
        const badge = createBadge(config.name);
        badge.sprite.position.set(0, floorY + H + RIDGE + 3, 0);
        group.add(badge.sprite);

        /* 拾取盒 */
        const pickBox = new THREE.Mesh(
            new THREE.BoxGeometry(W, H + RIDGE, L),
            new THREE.MeshBasicMaterial({ visible: false })
        );
        pickBox.position.set(0, floorY + (H + RIDGE) / 2, 0);
        group.add(pickBox);

        group.userData = {
            index,
            config,
            plants,
            plantMesh: leafMesh,
            dummy: new THREE.Object3D(),
            qy: new THREE.Quaternion(),
            qx: new THREE.Quaternion(),
            axisX: new THREE.Vector3(1, 0, 0),
            axisY: new THREE.Vector3(0, 1, 0),
            warningLight,
            badge,
            bedSoilMat,
            fanBlades,
            bladeMat,
            flow,
            flowMat,
            flowGeo,
            flowPositions,
            flowSpeed,
            flowBase,
            flowCount: FLOW_COUNT,
            spray,
            sprayMat,
            sprayGeo,
            sprayPositions: sprayPos,
            spraySpeeds: spraySpeed,
            sprayCount,
            growLightA,
            growLightB,
            lampBar,
            hitBox: pickBox,
        };

        return group;
    }

    /* ── 状态 ─────────────────────────────────── */

    const TONE_HEX = { live: 0x4caf50, warn: 0xd9534f, idle: 0x7d8b84 };
    const TONE_CSS = { live: "#6fd47a", warn: "#ff6d5e", idle: "#8fa392" };

    function setHouseState(house, tone, statusText, value, unit) {
        const data = house.userData;
        const color = TONE_HEX[tone] || TONE_HEX.idle;

        data.warningLight.material.color.setHex(color);
        data.warningLight.material.emissive.setHex(color);

        data.badge.draw({
            title: data.config.name,
            value,
            unit,
            statusText,
            tone: TONE_CSS[tone] || TONE_CSS.idle,
        });
    }

    function renderSceneState() {
        if (!houses.length) return;

        const time = performance.now() / 1000;
        const soilTexts = [];

        houses.forEach((house, index) => {
            const data = house.userData;
            const values = metricsFor(index, time);
            const exceeded = exceededOf(values);
            const soil = Number(values.soil_humidity);

            data.bedSoilMat.color.copy(soilColorFor(soil));

            /* 灌溉可见性 */
            const valveOpen = valves[index];
            data.flowMat.opacity = valveOpen ? 0.9 : 0;
            data.sprayMat.opacity = valveOpen ? 0.5 : 0;

            /* 风扇关闭时叶片熄灭，静止 */
            data.bladeMat.emissiveIntensity = fans[index] ? 0.55 : 0.08;

            /* 补光灯亮度随光照数据 */
            const brightness = Number(values.brightness);
            const lightPower = Number.isFinite(brightness)
                ? Math.max(0.3, 0.95 - brightness / 130)
                : 0.7;
            data.growLightA.intensity = lightPower;
            data.growLightB.intensity = lightPower;

            let tone = "live";
            let statusText = "运行正常";
            if (exceeded.length) {
                tone = "warn";
                statusText = `越限 · ${exceeded.map((key) => METRICS.find((m) => m.key === key).label).join(" / ")}`;
            }
            if (!valveOpen) {
                statusText = "灌溉关闭";
            }

            const temperature = Number(values.env_temperature);
            setHouseState(house, tone, statusText, fmt(temperature, 1), "°C");

            /* 温控灯条：偏冷加热为橙、偏热降温为蓝、接近目标为绿 */
            const delta = temperature - targets[index];
            const lampColor = delta < -0.4 ? 0xff9a5c : delta > 0.4 ? 0x6fd3ff : 0x8fe388;
            data.lampBar.material.emissive.setHex(lampColor);
            data.growLightA.color.setHex(lampColor);
            data.growLightB.color.setHex(lampColor);

            soilTexts.push({ values, exceeded });
        });

        /* HUD 与指标卡显示当前选中棚 */
        const active = soilTexts[selected] || soilTexts[0];
        renderHud(active, selected);
        renderMetricCards(active);
        renderSwitches(soilTexts);
        renderThermo();
    }

    function renderHud(active, index) {
        const hud = document.getElementById("park-hud");
        if (!hud) return;

        const values = active.values;
        const exceeded = active.exceeded;
        const name = HOUSES[index] ? HOUSES[index].name : "园区";
        const tone = exceeded.length ? "warn" : "live";
        const statusText = exceeded.length ? `越限 ${exceeded.length} 项` : "运行正常";
        const valve = valves[index] ? "开启" : "关闭";
        const fan = fans[index] ? "运行" : "停止";

        hud.innerHTML = `
            <div class="park-hud-head">
                <i class="legend-dot is-${tone}"></i>
                <strong>${name}</strong>
            </div>
            <div class="park-hud-body">
                <span>温度 ${fmt(Number(values.env_temperature), 1)} °C</span>
                <span>目标 ${targets[index].toFixed(1)} °C</span>
                <span>湿度 ${fmt(Number(values.env_humidity), 1)} %</span>
                <span>土壤 ${fmt(Number(values.soil_humidity), 1)} %</span>
                <span>灌溉阀门 ${valve}</span>
                <span>循环风扇 ${fan}</span>
            </div>
        `;
    }

    function renderMetricCards(active) {
        const container = document.getElementById("park-metrics");
        if (!container) return;

        container.innerHTML = METRICS.map((metric) => {
            const value = Number(active.values[metric.key]);
            const isWarn = active.exceeded.includes(metric.key);
            const stateText = isWarn ? "越限" : "正常";
            return `
                <article class="park-metric ${isWarn ? "is-warn" : ""}">
                    <span class="park-metric-label">${metric.label}</span>
                    <strong class="park-metric-value">${fmt(value, metric.decimals)}<em>${metric.unit}</em></strong>
                    <i class="park-metric-state">${stateText}</i>
                </article>
            `;
        }).join("");
    }

    /* 灌溉阀门 / 风扇开关 */
    function renderSwitches(houseStates) {
        const container = document.getElementById("park-switches");
        if (!container) return;

        const rows = [];

        HOUSES.forEach((house, index) => {
            const state = houseStates[index] || { exceeded: [] };
            const on = valves[index];
            const fanOn = fans[index];
            const dry = state.exceeded.includes("soil_humidity");
            const label = house.name.replace("智能温室 ", "");

            rows.push(`
                <button type="button" class="park-switch ${on ? "is-on" : ""} ${dry ? "is-dry" : ""}"
                        data-house="${index}" data-kind="valve" aria-pressed="${on}">
                    <span class="park-switch-dot"></span>
                    <span class="park-switch-label">${label} 灌溉</span>
                    <span class="park-switch-state">${on ? "开" : "关"}</span>
                </button>
                <button type="button" class="park-switch ${fanOn ? "is-on" : ""}"
                        data-house="${index}" data-kind="fan" aria-pressed="${fanOn}">
                    <span class="park-switch-dot"></span>
                    <span class="park-switch-label">${label} 风扇</span>
                    <span class="park-switch-state">${fanOn ? "开" : "关"}</span>
                </button>
            `);
        });

        container.innerHTML = rows.join("");

        container.querySelectorAll(".park-switch").forEach((button) => {
            button.addEventListener("click", () => {
                const index = Number(button.dataset.house);
                if (button.dataset.kind === "fan") {
                    fans[index] = !fans[index];
                } else {
                    valves[index] = !valves[index];
                }
                selected = index;
                renderSceneState();
            });
        });
    }

    /* 目标温度控制面板 */
    function renderThermo() {
        const container = document.getElementById("park-thermo");
        if (!container) return;

        const index = selected;
        const target = targets[index];
        const current = tempState[index];
        const label = HOUSES[index].name.replace("智能温室 ", "");
        const delta = Number.isFinite(current) ? current - target : NaN;
        const mode = !Number.isFinite(delta) ? "待机" : delta < -0.4 ? "加热中" : delta > 0.4 ? "降温中" : "恒温";

        container.innerHTML = `
            <div class="park-thermo-head">
                <span>${label} 目标温度</span>
                <strong>${target.toFixed(1)}<em>°C</em></strong>
                <i class="park-thermo-mode">${mode}</i>
            </div>
            <div class="park-thermo-row">
                <button type="button" data-step="-0.5" aria-label="降低目标温度">−</button>
                <span>当前 ${Number.isFinite(current) ? current.toFixed(1) : "--"} °C</span>
                <button type="button" data-step="0.5" aria-label="提高目标温度">+</button>
            </div>
        `;

        container.querySelectorAll("button[data-step]").forEach((button) => {
            button.addEventListener("click", () => {
                const step = Number(button.dataset.step);
                targets[selected] = Math.min(35, Math.max(15, targets[selected] + step));
                renderSceneState();
            });
        });
    }

    /* ── 动画 ─────────────────────────────────── */

    function updatePlants(time) {
        houses.forEach((house) => {
            const data = house.userData;
            const dummy = data.dummy;
            const leafMesh = data.plantMesh;

            data.plants.forEach((plant, i) => {
                const local = (time + plant.phase) % GROW_CYCLE;
                const raw = local < GROW_PHASE ? local / GROW_PHASE : 1;
                const eased = 1 - Math.pow(1 - raw, 3);
                const grow = 0.26 + 0.74 * eased;
                const scale = plant.base * grow;
                const sway = Math.sin(time * 0.65 + plant.phase * 0.7) * 0.035;

                plant.leaves.forEach((leaf, k) => {
                    const az = plant.rot + leaf.az;
                    const tilt = leaf.tilt * (1 - 0.28 * grow) + sway;
                    const outward = 0.06 * scale;

                    dummy.position.set(
                        plant.x + Math.cos(az) * outward,
                        plant.y + leaf.lift * scale,
                        plant.z + Math.sin(az) * outward
                    );

                    data.qy.setFromAxisAngle(data.axisY, Math.PI / 2 - az);
                    data.qx.setFromAxisAngle(data.axisX, tilt);
                    dummy.quaternion.copy(data.qy).multiply(data.qx);
                    dummy.scale.setScalar(scale * leaf.len * 1.2);
                    dummy.updateMatrix();
                    leafMesh.setMatrixAt(i * LEAVES + k, dummy.matrix);
                });
            });

            leafMesh.instanceMatrix.needsUpdate = true;
        });
    }

    function updateWater(delta) {
        houses.forEach((house, index) => {
            const data = house.userData;
            if (!valves[index]) return;

            /* 滴灌带内的流动水 */
            const positions = data.flowPositions;
            for (let i = 0; i < data.flowCount; i += 1) {
                const zIndex = i * 3 + 2;
                positions[zIndex] += data.flowSpeed[i] * delta * 1.6;

                const origin = data.flowBase[i];
                if (positions[zIndex] > origin.z + BED_L / 2) {
                    positions[zIndex] = origin.z - BED_L / 2;
                    positions[i * 3] = origin.x + (Math.random() - 0.5) * (BED_W - 0.8);
                }
            }
            data.flowGeo.attributes.position.needsUpdate = true;

            /* 喷头落水 */
            const spray = data.sprayPositions;
            for (let i = 0; i < data.sprayCount; i += 1) {
                const yIndex = i * 3 + 1;
                spray[yIndex] -= data.spraySpeeds[i] * delta;

                if (spray[yIndex] < 1.0) {
                    spray[yIndex] = 3.1;
                    spray[i * 3] = -4.2 + Math.random() * 8.4;
                }
            }
            data.sprayGeo.attributes.position.needsUpdate = true;
        });
    }

    function updatePond(time) {
        if (!pond) return;
        const pulse = 1 + Math.sin(time * 0.8) * 0.14;
        pond.ripple.scale.set(pulse, pulse, 1);
        pond.ripple.material.opacity = 0.16 + (Math.sin(time * 0.8) + 1) * 0.1;
        pond.waterMat.opacity = 0.78 + Math.sin(time * 1.2) * 0.05;
    }

    /* ── 交互 ────────────────────────────────── */

    function bindPointer() {
        const canvas = renderer.domElement;

        canvas.addEventListener("pointermove", (event) => {
            const rect = canvas.getBoundingClientRect();
            pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

            raycaster.setFromCamera(pointer, camera);
            const hits = raycaster.intersectObjects(pickTargets, false);
            canvas.style.cursor = hits.length ? "pointer" : "grab";
        });

        canvas.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            canvas.style.cursor = "grabbing";
        });

        canvas.addEventListener("pointerup", (event) => {
            if (event.button !== 0) return;
            canvas.style.cursor = "grab";
        });

        canvas.addEventListener("click", () => {
            raycaster.setFromCamera(pointer, camera);
            const hits = raycaster.intersectObjects(pickTargets, false);
            if (!hits.length) return;

            const house = houses[hits[0].object.userData.houseIndex];
            if (!house) return;

            selected = house.userData.index;
            controls.target.set(house.position.x, 2.8, 0);
            renderSceneState();
        });
    }

    function blockContextMenu(event) {
        event.stopPropagation();
    }

    /* ── 键盘平移 ─────────────────────────────── */

    let keydownHandler = null;
    let keyupHandler = null;

    function bindKeyboard() {
        const mapping = {
            KeyW: "w", KeyA: "a", KeyS: "s", KeyD: "d",
            ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
        };

        keydownHandler = (event) => {
            const key = mapping[event.code];
            if (!key) return;
            keyState[key] = true;
            event.preventDefault();
        };

        keyupHandler = (event) => {
            const key = mapping[event.code];
            if (!key) return;
            keyState[key] = false;
        };

        window.addEventListener("keydown", keydownHandler);
        window.addEventListener("keyup", keyupHandler);
    }

    function unbindKeyboard() {
        if (keydownHandler) window.removeEventListener("keydown", keydownHandler);
        if (keyupHandler) window.removeEventListener("keyup", keyupHandler);
        keydownHandler = null;
        keyupHandler = null;
        Object.keys(keyState).forEach((key) => {
            keyState[key] = false;
        });
    }

    function applyKeyboardPan(delta) {
        const forward = new THREE.Vector3();
        camera.getWorldDirection(forward);
        forward.y = 0;
        if (forward.lengthSq() < 1e-6) return;
        forward.normalize();

        const right = new THREE.Vector3()
            .crossVectors(forward, new THREE.Vector3(0, 1, 0))
            .normalize();

        const move = new THREE.Vector3();
        if (keyState.w || keyState.up) move.add(forward);
        if (keyState.s || keyState.down) move.sub(forward);
        if (keyState.d || keyState.right) move.add(right);
        if (keyState.a || keyState.left) move.sub(right);

        if (move.lengthSq() === 0) return;

        /* 键盘移动同样暂停自动旋转，停手后恢复 */
        if (controls.autoRotate) {
            controls.autoRotate = false;
            if (autoRotateTimer) clearTimeout(autoRotateTimer);
            autoRotateTimer = setTimeout(() => {
                if (controls) controls.autoRotate = true;
            }, 7000);
        }

        move.normalize().multiplyScalar(18 * delta);
        camera.position.add(move);
        controls.target.add(move);
    }

    /* ── 生命周期 ────────────────────────────── */

    function resize() {
        if (!renderer || !host) return;
        const width = host.clientWidth;
        const height = host.clientHeight;
        if (!width || !height) return;

        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        renderer.setSize(width, height, false);
    }

    function animate() {
        rafId = requestAnimationFrame(animate);
        const delta = Math.min(clock3d.getDelta(), 0.05);
        const time = clock3d.elapsedTime;

        houses.forEach((house, index) => {
            const data = house.userData;
            data.warningLight.material.emissiveIntensity = 0.7 + Math.sin(time * 2.2 + index) * 0.25;

            /* 风扇开启时叶片旋转 */
            if (fans[index]) data.fanBlades.rotation.z += delta * 8.5;
        });

        /* 植物每两帧更新，降低开销 */
        frameCount += 1;
        if (frameCount % 2 === 0) updatePlants(time);
        updateWater(delta);
        updatePond(time);
        applyKeyboardPan(delta);

        controls.update();
        renderer.render(scene, camera);
    }

    function destroyScene() {
        if (!scene) return;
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
        if (renderer) {
            renderer.dispose();
            renderer.domElement.remove();
        }
        scene = null;
        renderer = null;
        camera = null;
        controls = null;
        houses = [];
        pickTargets = [];
    }

    function mount(element) {
        if (mounted) {
            resize();
            return;
        }
        if (!window.THREE) {
            element.innerHTML = '<p class="park-fallback">三维库加载失败，请检查网络后刷新。</p>';
            return;
        }

        host = element;
        host.innerHTML = "";

        renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.1;
        host.appendChild(renderer.domElement);

        clock3d = new THREE.Clock();

        scene = new THREE.Scene();
        scene.fog = new THREE.Fog(0x0a1613, 90, 200);

        /* 相机聚焦棚区 */
        camera = new THREE.PerspectiveCamera(42, 1, 0.5, 320);
        camera.position.set(30, 24, 34);

        buildSky();
        buildLights();
        buildGround();
        buildTrees();
        pond = buildPond();
        scene.add(pond.group);

        houses = HOUSES.map((config, index) => createHouse(config, index));
        houses.forEach((house) => {
            scene.add(house);
            house.userData.hitBox.userData.houseIndex = house.userData.index;
            pickTargets.push(house.userData.hitBox);
        });

        controls = new THREE.OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.dampingFactor = 0.08;
        controls.target.set(0, 2.6, 0);
        controls.minDistance = 12;
        controls.maxDistance = 120;
        controls.maxPolarAngle = Math.PI / 2.05;
        controls.enablePan = false;
        controls.screenSpacePanning = true;
        controls.panSpeed = 1.2;
        controls.rotateSpeed = 0.55;
        /* 加载后自动环绕展示，用户拖动即暂停，空闲 7 秒后恢复 */
        controls.autoRotate = true;
        controls.autoRotateSpeed = 0.55;
        controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: -1, RIGHT: -1 };
        controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };

        /* 右键留给浏览器菜单，不让 OrbitControls 拦截拖拽或阻止默认菜单 */
        host.addEventListener("contextmenu", blockContextMenu, true);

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

        bindKeyboard();

        raycaster = new THREE.Raycaster();
        pointer = new THREE.Vector2(-10, -10);

        bindPointer();
        resize();

        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(host);

        mounted = true;
        renderSceneState();
        animate();

        loadData();
        pollTimer = setInterval(loadData, POLL_MS);
    }

    function unmount() {
        if (!mounted) return;

        cancelAnimationFrame(rafId);
        rafId = null;
        clearInterval(pollTimer);
        pollTimer = null;

        if (autoRotateTimer) {
            clearTimeout(autoRotateTimer);
            autoRotateTimer = null;
        }

        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }

        unbindKeyboard();
        destroyScene();
        if (host) host.removeEventListener("contextmenu", blockContextMenu, true);
        if (host) host.innerHTML = "";
        host = null;
        mounted = false;
        deviceId = "";
        latest = null;
        thresholds = null;
        online = false;
        clock3d = null;
    }

    window.ParkScene = {
        mount,
        unmount,
        resize,
        isActive: () => mounted,
    };
})();
