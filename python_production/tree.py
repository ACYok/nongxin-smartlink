"""蓝白粒子圣诞树 —— 3D 螺旋光带 + 颗粒粒子，镜头顺时针环绕（pygame）。

所有几何体都在世界坐标里（树基座 y=0），每帧只转动相机方位角，
再经过透视投影得到近大远小的立体感：螺旋带前后交错，远侧更暗。
螺旋带主体是连续的细光带，颗粒感由撒在带上的粒子提供。
"""

import argparse
import math
import os
import random
import sys

try:
    import pygame
except ImportError:
    print("缺少依赖，请先运行: python -m pip install pygame-ce")
    sys.exit(1)

WIDTH, HEIGHT = 960, 720
FPS = 60

# ---- 场景尺寸（世界单位）----
TREE_HEIGHT = 6.0
TREE_BASE_RADIUS = 1.95
SPIRAL_TURNS = 6.0
STRAND_COUNT = 3
RIBBON_STEPS = 400          # 每根螺旋带的采样段数
RIBBON_WIDTH = 0.085         # 带的粗细（世界单位）
SPLASH_RADIUS = 4.4

# ---- 相机 ----
CAM_DIST = 12.0
CAM_HEIGHT = 3.9
CAM_TARGET_Y = 2.45
CAM_ORBIT_SPEED = 0.24      # rad/s，约 26 秒一圈
ORBIT_CLOCKWISE = True      # 俯视看镜头顺时针环绕
FOCAL = 920.0
FOG_DEPTH = 12.0
STAR_Y = TREE_HEIGHT + 0.16

_pitch = math.atan2(CAM_HEIGHT - CAM_TARGET_Y, CAM_DIST)
SIN_PITCH = math.sin(_pitch)
COS_PITCH = math.cos(_pitch)

# 由暗到亮的蓝白五档
PALETTE = [
    (70, 140, 235),
    (140, 200, 255),
    (196, 228, 255),
    (232, 245, 255),
    (255, 255, 255),
]
PALETTE_WEIGHTS = [1, 2, 4, 5, 3]

_glow_cache = {}


def pick_color_index():
    return random.choices(range(len(PALETTE)), weights=PALETTE_WEIGHTS, k=1)[0]


def glow_surface(radius, color_index, bucket):
    """预渲染径向渐变光斑（黑底，配合 BLEND_ADD 叠加出光晕）。"""
    key = (radius, color_index, bucket)
    surf = _glow_cache.get(key)
    if surf is not None:
        return surf
    size = radius * 2
    surf = pygame.Surface((size, size))
    surf.fill((0, 0, 0))
    color = PALETTE[color_index]
    intensity = bucket / 8
    for r in range(radius, 0, -1):
        f = 1 - r / radius
        k = f * f * intensity
        surf_c = (int(color[0] * k), int(color[1] * k), int(color[2] * k))
        pygame.draw.circle(surf, surf_c, (radius, radius), r)
    _glow_cache[key] = surf
    return surf


def cone_radius(h):
    """高度比例 h∈[0,1] 处的锥体半径。"""
    return TREE_BASE_RADIUS * (1.0 - h) ** 1.1


def build_ribbons():
    """锥面上的螺旋带：3 根错开的绕轴曲线，带一点不规则起伏。

    返回 [(点列表, 每段的亮度噪声), ...]，噪声让光带不是均匀的实心管。
    """
    ribbons = []
    for strand in range(STRAND_COUNT):
        offset = strand * math.tau / STRAND_COUNT + 0.4
        wob_a = random.uniform(0.0, math.tau)
        wob_b = random.uniform(0.0, math.tau)
        pts = []
        for i in range(RIBBON_STEPS + 1):
            h = i / RIBBON_STEPS
            theta = (
                offset
                + h * SPIRAL_TURNS * math.tau
                + 0.10 * math.sin(h * 27.0 + wob_a)
                + 0.035 * math.sin(h * 63.0 + wob_b)
            )
            r = cone_radius(h) * (1.0 + 0.045 * math.sin(h * 19.0 + wob_b))
            pts.append((math.cos(theta) * r, h * TREE_HEIGHT,
                        math.sin(theta) * r))
        # 沿带子的低频明暗起伏（用两条正弦相乘，比逐段随机更连贯）
        ph1 = random.uniform(0.0, math.tau)
        ph2 = random.uniform(0.0, math.tau)
        noise = []
        for i in range(RIBBON_STEPS + 1):
            a = 0.5 + 0.5 * math.sin(i * 0.045 + ph1)
            b = 0.6 + 0.4 * math.sin(i * 0.17 + ph2)
            # 两端淡出，避免螺旋带在基座和树顶露出突兀的断头
            edge = min(1.0, i / 26.0, (RIBBON_STEPS - i) / 16.0)
            noise.append((0.5 + 0.5 * a * b) * edge)
        ribbons.append((pts, noise))
    return ribbons


def build_ribbon_sparkles(ribbons, count):
    """沿着螺旋带撒粒子，形成颗粒感和毛边。"""
    parts = []
    strips = [pts for pts, _ in ribbons]
    for _ in range(count):
        pts = random.choice(strips)
        u = random.random() ** 1.25              # 下半段更密
        idx = min(RIBBON_STEPS - 1, int(u * RIBBON_STEPS))
        x0, y0, z0 = pts[idx]
        x1, y1, z1 = pts[idx + 1]
        f = random.random()
        jitter = 0.105 * (0.6 + 0.4 * (1.0 - idx / RIBBON_STEPS))
        big = random.random() < 0.05
        parts.append((
            x0 + (x1 - x0) * f + random.gauss(0.0, jitter),
            y0 + (y1 - y0) * f + random.gauss(0.0, jitter * 0.85),
            z0 + (z1 - z0) * f + random.gauss(0.0, jitter),
            pick_color_index(),
            random.uniform(0.13, 0.17) if big else random.uniform(0.05, 0.088),
            random.uniform(0.0, math.tau),
            random.uniform(0.7, 2.3),
            1.0 if big else random.uniform(0.5, 1.0),
        ))
    return parts


def build_inner_mist():
    """锥体内部的稀薄雾气，避免只有一层壳。"""
    parts = []
    for _ in range(110):
        h = random.random() ** 2.2
        radius = cone_radius(h) * 0.85 * random.random() ** 0.5
        theta = random.uniform(0.0, math.tau)
        parts.append((
            math.cos(theta) * radius,
            h * TREE_HEIGHT,
            math.sin(theta) * radius,
            pick_color_index(),
            random.uniform(0.03, 0.05),
            random.uniform(0.0, math.tau),
            random.uniform(0.4, 1.2),
            random.uniform(0.25, 0.55),
        ))
    return parts


def build_apex_ball():
    """树顶的光球。"""
    parts = []
    for _ in range(140):
        theta = random.uniform(0.0, math.tau)
        phi = math.acos(random.uniform(-1.0, 1.0))
        r = 0.22 * random.random() ** 0.5
        parts.append((
            r * math.sin(phi) * math.cos(theta),
            TREE_HEIGHT + 0.05 + r * math.cos(phi) * 1.3,
            r * math.sin(phi) * math.sin(theta),
            pick_color_index(),
            random.uniform(0.04, 0.07),
            random.uniform(0.0, math.tau),
            random.uniform(0.8, 2.4),
            random.uniform(0.6, 1.0),
        ))
    return parts


def build_splash_particles():
    """地面溅射：中心亮核 + 放射状碎点 + 贴地浮尘。"""
    parts = []
    for _ in range(200):
        rho = SPLASH_RADIUS * random.random() ** 1.5
        theta = random.uniform(0.0, math.tau)
        parts.append((
            math.cos(theta) * rho,
            random.gauss(0.0, 0.015),
            math.sin(theta) * rho,
            pick_color_index(),
            random.uniform(0.032, 0.06),
            random.uniform(0.0, math.tau),
            random.uniform(0.5, 1.8),
            random.uniform(0.5, 1.0),
        ))
    for _ in range(32):
        theta = random.uniform(0.0, math.tau)
        ct, st = math.cos(theta), math.sin(theta)
        for i in range(13):
            t = i / 12
            rho = 0.3 + (SPLASH_RADIUS - 0.3) * t ** 0.85
            jitter = random.gauss(0.0, 0.03 + 0.10 * t)
            parts.append((
                ct * rho - st * jitter,
                random.gauss(0.0, 0.012),
                st * rho + ct * jitter,
                pick_color_index(),
                random.uniform(0.028, 0.052),
                random.uniform(0.0, math.tau),
                random.uniform(0.5, 2.0),
                (1.0 - 0.5 * t) * random.uniform(0.55, 1.0),
            ))
    for _ in range(62):
        rho = SPLASH_RADIUS * random.random() ** 0.8
        theta = random.uniform(0.0, math.tau)
        parts.append((
            math.cos(theta) * rho,
            random.uniform(0.05, 0.55) * (1.0 - rho / SPLASH_RADIUS),
            math.sin(theta) * rho,
            pick_color_index(),
            random.uniform(0.025, 0.045),
            random.uniform(0.0, math.tau),
            random.uniform(0.4, 1.5),
            random.uniform(0.15, 0.35),
        ))
    return parts


def build_stars():
    stars = []
    for _ in range(140):
        stars.append((
            random.uniform(0, WIDTH),
            random.uniform(0, HEIGHT * 0.95),
            random.choice([2, 2, 3, 3, 4]),
            random.uniform(0.2, 0.9),
            random.uniform(0.0, math.tau),
            random.uniform(0.4, 1.4),
        ))
    return stars


def build_background():
    surf = pygame.Surface((WIDTH, HEIGHT))
    top = (2, 5, 14)
    bottom = (7, 16, 32)
    for y in range(HEIGHT):
        f = y / (HEIGHT - 1)
        color = tuple(int(top[i] + (bottom[i] - top[i]) * f) for i in range(3))
        pygame.draw.line(surf, color, (0, y), (WIDTH, y))
    # 树后方一团很淡的冷光，压住纯黑背景
    halo = pygame.Surface((WIDTH, HEIGHT))
    halo.fill((0, 0, 0))
    cx, cy = WIDTH * 0.5, HEIGHT * 0.42
    for r in range(360, 0, -6):
        k = (1 - r / 360) ** 3 * 0.055
        c = (int(70 * k), int(150 * k), int(240 * k))
        pygame.draw.circle(halo, c, (int(cx), int(cy)), r)
    surf.blit(halo, (0, 0), special_flags=pygame.BLEND_ADD)
    return surf


def build_floor_glow():
    w, h = 780, 210
    surf = pygame.Surface((w, h))
    surf.fill((0, 0, 0))
    cx, cy = w / 2, h / 2
    base = (60, 150, 255)
    for r in range(100, 0, -1):
        f = 1 - r / 100
        k = f * f * f * 0.16
        color = tuple(int(ch * k) for ch in base)
        pygame.draw.ellipse(
            surf, color, (cx - r * 3.7, cy - r * 0.8, r * 7.4, r * 1.6)
        )
    return surf


def build_grain(size):
    """屏幕空间颗粒遮罩：用 BLEND_MULT 乘到光带上，把连续光带打碎成颗粒状。"""
    w, h = size
    surf = pygame.Surface(size)
    surf.fill((255, 255, 255))
    for _ in range(w * h // 26):
        v = random.choice((105, 130, 160, 190, 215, 235))
        pygame.draw.circle(surf, (v, v, v),
                           (random.randrange(w), random.randrange(h)),
                           random.randint(1, 2))
    return surf


def build_star_sprite(size=160):
    """四角星：十字长光针 + 斜向短光针 + 中心光核（黑底，BLEND_ADD 叠加）。"""
    surf = pygame.Surface((size, size))
    surf.fill((0, 0, 0))
    c = size * 0.5
    rays = (
        (0.0, 0.5, 6.0), (math.pi, 0.5, 6.0),
        (math.pi * 0.5, 0.5, 6.0), (-math.pi * 0.5, 0.5, 6.0),
        (math.pi * 0.25, 0.27, 3.2), (math.pi * 0.75, 0.27, 3.2),
        (-math.pi * 0.25, 0.27, 3.2), (-math.pi * 0.75, 0.27, 3.2),
    )
    for angle, length, half_w in rays:
        dx, dy = math.cos(angle), math.sin(angle)
        px, py = -dy, dx
        for w_scale, l_scale, k in ((1.0, length, 0.09),
                                    (0.45, length * 0.93, 0.26),
                                    (0.18, length * 0.82, 0.6)):
            hw = half_w * w_scale
            ln = size * l_scale
            pygame.draw.polygon(
                surf, (int(255 * k), int(250 * k), int(255 * k)),
                ((c + px * hw, c + py * hw),
                 (c + dx * ln, c + dy * ln),
                 (c - px * hw, c - py * hw)),
            )
    core_r = size * 0.17
    for r in range(int(core_r), 0, -1):
        k = (1 - r / core_r) ** 0.9 * 0.95
        pygame.draw.circle(surf, (int(255 * k), int(252 * k), int(246 * k)),
                           (int(c), int(c)), r)
    return surf


def main():
    parser = argparse.ArgumentParser(description="蓝白粒子圣诞树（3D 环绕镜头）")
    parser.add_argument("--frames", type=int, help="无窗口渲染指定帧数后退出（用于验证）")
    parser.add_argument("--screenshot", help="把最后一帧保存为 PNG")
    parser.add_argument("--seed", type=int, default=None, help="随机种子")
    args = parser.parse_args()
    if args.seed is not None:
        random.seed(args.seed)
    if args.frames:
        os.environ.setdefault("SDL_VIDEODRIVER", "dummy")

    pygame.init()
    screen = pygame.display.set_mode((WIDTH, HEIGHT))
    pygame.display.set_caption("蓝白圣诞树")
    clock = pygame.time.Clock()

    background = build_background()
    floor_glow = build_floor_glow()
    floor_pos = (WIDTH // 2 - floor_glow.get_width() // 2, HEIGHT - 215)
    ribbons = build_ribbons()
    overlay = pygame.Surface((WIDTH // 2, HEIGHT // 2))
    bloom_surf = None

    particles = (
        build_ribbon_sparkles(ribbons, 1250)
        + build_inner_mist()
        + build_apex_ball()
        + build_splash_particles()
    )
    stars = build_stars()

    grain = build_grain((WIDTH // 2, HEIGHT // 2))
    star_img = build_star_sprite()
    star_half = star_img.get_width() // 2

    try:
        font = pygame.font.SysFont("arial", 44, bold=True)
    except Exception:
        font = pygame.font.Font(None, 48)
    text = font.render("Merry Christmas", True, (238, 247, 255))
    text.set_alpha(235)

    orbit_sign = -1.0 if ORBIT_CLOCKWISE else 1.0
    cx, cy = WIDTH * 0.5, HEIGHT * 0.5 + 14   # 整棵树下移一点，给星星留边
    BLUR_W, BLUR_H = WIDTH // 8, HEIGHT // 8
    HALF = 0.5
    blits = screen.blits
    draw_line = pygame.draw.line
    gs = glow_surface
    sin = math.sin

    t = 0.0
    paused = False
    frame = 0
    drawn_ms = 0.0

    running = True
    while running:
        dt = clock.tick(FPS) / 1000.0
        dt = min(dt, 0.05)

        for event in pygame.event.get():
            if event.type == pygame.QUIT:
                running = False
            elif event.type == pygame.KEYDOWN:
                if event.key == pygame.K_ESCAPE:
                    running = False
                elif event.key == pygame.K_SPACE:
                    paused = not paused
                    pygame.display.set_caption(
                        "蓝白圣诞树（已暂停）" if paused else "蓝白圣诞树"
                    )

        if not paused:
            t += dt
        started = pygame.time.get_ticks()

        yaw = orbit_sign * CAM_ORBIT_SPEED * t
        cos_yaw = math.cos(yaw)
        sin_yaw = math.sin(yaw)

        screen.blit(background, (0, 0))
        screen.blit(floor_glow, floor_pos, special_flags=pygame.BLEND_ADD)

        # 背景星：随镜头转动做轻微视差
        star_seq = []
        star_dx = math.degrees(yaw) * 0.5
        for sx0, sy0, radius, level, phase, rate in stars:
            sx = (sx0 - star_dx) % WIDTH
            twinkle = 0.45 + 0.55 * sin(t * rate + phase)
            bucket = max(1, min(8, round(level * twinkle * 8)))
            star_seq.append((
                gs(radius, 4, bucket),
                (int(sx - radius), int(sy0 - radius)),
                None,
                pygame.BLEND_ADD,
            ))
        blits(star_seq)

        # ---- 螺旋光带 ----
        overlay.fill((0, 0, 0))
        for pts, noise in ribbons:
            prev = None
            for i, (x, y, z) in enumerate(pts):
                xr = x * cos_yaw - z * sin_yaw
                zr = x * sin_yaw + z * cos_yaw
                fz = CAM_DIST - zr
                dy = y - CAM_HEIGHT
                depth = COS_PITCH * fz - SIN_PITCH * dy
                if depth < 0.8:
                    prev = None
                    continue
                inv = 1.0 / depth
                sx = (cx + FOCAL * xr * inv) * HALF
                sy = (cy - FOCAL * (COS_PITCH * dy + SIN_PITCH * fz) * inv) * HALF
                if prev is not None:
                    mid = (depth + prev[2]) * 0.5
                    fade = 1.85 - mid * 0.075      # 远侧更暗，近侧更亮
                    if fade > 1.0:
                        fade = 1.0
                    elif fade < 0.3:
                        fade = 0.3
                    n = noise[i]
                    if n < 0.16:
                        prev = (sx, sy, depth)
                        continue
                    f = fade * n
                    width = int(FOCAL * RIBBON_WIDTH / mid * HALF) + 1
                    if n > 0.85:
                        width += 1
                    if width > 5:
                        width = 5
                    if n > 0.45 and i & 1 == 0:
                        glow = f * 0.34
                        draw_line(
                            overlay,
                            (int(120 * glow), int(170 * glow), int(235 * glow)),
                            (prev[0], prev[1]), (sx, sy), width + 5,
                        )
                    color = (int(240 * f), int(250 * f), int(255 * f))
                    draw_line(overlay, color, (prev[0], prev[1]), (sx, sy), width)
                prev = (sx, sy, depth)
        overlay.blit(grain, (0, 0), special_flags=pygame.BLEND_MULT)
        screen.blit(pygame.transform.scale(overlay, (WIDTH, HEIGHT)), (0, 0),
                    special_flags=pygame.BLEND_ADD)
        # 低分辨率辉光，每两帧更新一次足够
        if frame % 5 == 0 or bloom_surf is None:
            small = pygame.transform.smoothscale(overlay, (BLUR_W, BLUR_H))
            bloom_surf = pygame.transform.smoothscale(small, (WIDTH, HEIGHT))
        screen.blit(bloom_surf, (0, 0), special_flags=pygame.BLEND_ADD)

        # ---- 粒子点缀 ----
        pixel_seq = []
        append = pixel_seq.append
        for x, y, z, color, size, phase, rate, level in particles:
            xr = x * cos_yaw - z * sin_yaw
            zr = x * sin_yaw + z * cos_yaw
            fz = CAM_DIST - zr
            dy = y - CAM_HEIGHT
            depth = COS_PITCH * fz - SIN_PITCH * dy
            if depth < 0.8:
                continue
            inv = 1.0 / depth
            sx = cx + FOCAL * xr * inv
            sy = cy - FOCAL * (COS_PITCH * dy + SIN_PITCH * fz) * inv
            if sx < -24 or sx > WIDTH + 24 or sy < -24 or sy > HEIGHT + 24:
                continue
            radius = int(FOCAL * size * inv)
            if radius < 3:
                radius = 3
            elif radius > 10:
                radius = 10
            twinkle = 0.5 + 0.5 * sin(t * rate + phase)
            fade = 1.0 + (FOG_DEPTH - depth) * 0.03
            if fade > 1.2:
                fade = 1.2
            elif fade < 0.7:
                fade = 0.7
            bucket = int(level * (0.2 + 0.8 * twinkle) * fade * 7) + 1
            if bucket > 8:
                bucket = 8
            append((
                gs(radius, color, bucket),
                (int(sx - radius), int(sy - radius)),
                None,
                pygame.BLEND_ADD,
            ))
        blits(pixel_seq)

        # ---- 树顶星星（树轴在画面中恒为 cx） ----
        breathe = 0.7 + 0.3 * sin(t * 1.6)
        apex_dy = STAR_Y - CAM_HEIGHT
        apex_depth = COS_PITCH * CAM_DIST - SIN_PITCH * apex_dy
        apex_sy = cy - FOCAL * (COS_PITCH * apex_dy + SIN_PITCH * CAM_DIST) / apex_depth
        halo_r = 78
        screen.blit(gs(halo_r, 4, max(1, int(2 + 6 * breathe))),
                    (int(cx - halo_r), int(apex_sy - halo_r)),
                    special_flags=pygame.BLEND_ADD)
        star_img.set_alpha(int(165 + 90 * breathe))
        screen.blit(star_img, (int(cx - star_half), int(apex_sy - star_half)),
                    special_flags=pygame.BLEND_ADD)

        screen.blit(text, (60, int(HEIGHT * 0.28)))
        pygame.display.flip()

        drawn_ms += pygame.time.get_ticks() - started
        frame += 1
        if args.frames and frame >= args.frames:
            running = False

    if args.screenshot:
        pygame.image.save(screen, args.screenshot)
        print(f"已保存截图: {args.screenshot}")
    if args.frames:
        print(f"渲染 {frame} 帧，平均绘制 {drawn_ms / max(frame, 1):.1f} ms/帧")

    pygame.quit()


if __name__ == "__main__":
    main()
