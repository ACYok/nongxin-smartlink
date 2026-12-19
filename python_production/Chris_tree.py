import math
import random
import pygame

# Merry Christmas - particle spiral Christmas tree
# Install: pip install pygame
# Run: python christmas_tree.py

WIDTH, HEIGHT = 1200, 800
FPS = 60
BACKGROUND = (2, 4, 12)

pygame.init()
screen = pygame.display.set_mode((WIDTH, HEIGHT))
pygame.display.set_caption("Merry Christmas - Particle Tree")
clock = pygame.time.Clock()

# Colors
ICE_BLUE = (150, 220, 255)
WHITE_BLUE = (215, 245, 255)
PURPLE = (170, 150, 255)
GOLD = (255, 220, 130)

# Particle tree geometry
TREE_CENTER_X = WIDTH * 0.52
TREE_TOP_Y = HEIGHT * 0.13
TREE_BOTTOM_Y = HEIGHT * 0.88
TREE_HEIGHT = TREE_BOTTOM_Y - TREE_TOP_Y
TREE_RADIUS = WIDTH * 0.27

particles = []
stars = []

def make_tree_particles():
    """Create a dense cone of tiny lights, with several spiral ribbons."""
    result = []

    # Main cone: many scattered points form the tree's glowing body.
    count = 8500
    for _ in range(count):
        y_ratio = random.random()  # 0 at top, 1 at bottom
        y = TREE_TOP_Y + y_ratio * TREE_HEIGHT
        radius = TREE_RADIUS * y_ratio
        angle = random.uniform(0, math.tau)
        # Slightly concentrate points around the outer silhouette and center.
        r = radius * (random.random() ** 0.72)
        x = TREE_CENTER_X + math.cos(angle) * r
        z = math.sin(angle) * r

        # Perspective-like brightness variation
        brightness = random.uniform(0.55, 1.0)
        size = random.choices([1, 2, 3], [0.58, 0.36, 0.06])[0]
        result.append({
            "x": x, "y": y, "z": z,
            "size": size,
            "brightness": brightness,
            "phase": random.uniform(0, math.tau),
            "kind": "body"
        })

    # Spiral garlands: winding ribbons wrapped around the cone.
    ribbon_count = 5
    for ribbon in range(ribbon_count):
        turns = 3.4 + ribbon * 0.18
        samples = 1500
        phase_offset = ribbon * math.tau / ribbon_count
        for i in range(samples):
            t = i / (samples - 1)
            y = TREE_TOP_Y + t * TREE_HEIGHT
            radius = TREE_RADIUS * t * (0.88 + 0.08 * math.sin(t * 8))
            angle = t * turns * math.tau + phase_offset
            # A small thickness makes each ribbon look like a particle band.
            jitter = random.gauss(0, 7 + 12 * t)
            x = TREE_CENTER_X + math.cos(angle) * (radius + jitter)
            z = math.sin(angle) * (radius + jitter)
            result.append({
                "x": x, "y": y + random.uniform(-3, 3), "z": z,
                "size": random.choice([1, 2, 2, 3]),
                "brightness": random.uniform(0.75, 1.0),
                "phase": random.uniform(0, math.tau),
                "kind": "ribbon"
            })

    # A bright little particle cluster at the top, like a glowing star.
    for _ in range(650):
        angle = random.uniform(0, math.tau)
        r = random.random() ** 0.6 * 28
        result.append({
            "x": TREE_CENTER_X + math.cos(angle) * r,
            "y": TREE_TOP_Y - 8 + math.sin(angle) * r * 0.75,
            "z": random.uniform(-20, 20),
            "size": random.choice([1, 2, 3]),
            "brightness": random.uniform(0.75, 1.0),
            "phase": random.uniform(0, math.tau),
            "kind": "top"
        })

    return result

def make_stars():
    result = []
    for _ in range(420):
        result.append({
            "x": random.randrange(WIDTH),
            "y": random.randrange(HEIGHT),
            "size": random.choice([1, 1, 1, 2]),
            "brightness": random.uniform(0.25, 1.0),
            "phase": random.uniform(0, math.tau)
        })
    # A few larger glowing stars
    for _ in range(16):
        result.append({
            "x": random.randrange(WIDTH),
            "y": random.randrange(HEIGHT),
            "size": random.choice([2, 3]),
            "brightness": random.uniform(0.7, 1.0),
            "phase": random.uniform(0, math.tau),
            "glow": True
        })
    return result

particles = make_tree_particles()
stars = make_stars()

def draw_glow(surface, x, y, color, radius):
    """Soft glow made from several translucent circles."""
    glow = pygame.Surface((radius * 4, radius * 4), pygame.SRCALPHA)
    cx = cy = radius * 2
    for r, alpha in ((radius * 1.8, 18), (radius * 1.25, 28), (radius * 0.7, 45)):
        pygame.draw.circle(glow, (*color, alpha), (cx, cy), max(1, int(r)))
    surface.blit(glow, (int(x - cx), int(y - cy)))

def draw_background(time_value):
    screen.fill(BACKGROUND)

    # Subtle dark-blue haze near the tree base
    haze = pygame.Surface((WIDTH, HEIGHT), pygame.SRCALPHA)
    pygame.draw.ellipse(
        haze, (20, 45, 90, 18),
        (TREE_CENTER_X - TREE_RADIUS * 1.35, TREE_BOTTOM_Y - 65,
         TREE_RADIUS * 2.7, 150)
    )
    screen.blit(haze, (0, 0))

    for star in stars:
        twinkle = 0.55 + 0.45 * math.sin(time_value * 1.7 + star["phase"])
        value = int(100 + 155 * star["brightness"] * twinkle)
        color = (value, min(255, value + 5), min(255, value + 18))
        x, y = int(star["x"]), int(star["y"])
        pygame.draw.circle(screen, color, (x, y), star["size"])
        if star.get("glow") and twinkle > 0.82:
            draw_glow(screen, x, y, WHITE_BLUE, 5)

def draw_tree(time_value):
    # Gentle rotation gives the particle cloud a dimensional shimmer.
    rotation = time_value * 0.12
    cos_a, sin_a = math.cos(rotation), math.sin(rotation)

    projected = []
    for p in particles:
        dx = p["x"] - TREE_CENTER_X
        dz = p["z"]
        rx = dx * cos_a - dz * sin_a
        rz = dx * sin_a + dz * cos_a

        # Simple perspective scale
        perspective = 1.0 + rz / 950.0
        x = TREE_CENTER_X + rx * perspective
        y = p["y"] + rz * 0.035

        twinkle = 0.68 + 0.32 * math.sin(time_value * 2.4 + p["phase"])
        brightness = max(0.18, min(1.0, p["brightness"] * twinkle))

        if p["kind"] == "ribbon":
            base = ICE_BLUE
        elif p["kind"] == "top":
            base = PURPLE if random.random() < 0.12 else WHITE_BLUE
        else:
            base = ICE_BLUE

        color = tuple(int(c * brightness) for c in base)
        projected.append((y, x, p["size"], color, p["kind"]))

    # Draw far/upper particles first for a natural depth effect.
    projected.sort(key=lambda item: item[0], reverse=True)

    for y, x, size, color, kind in projected:
        if -10 <= x <= WIDTH + 10 and -10 <= y <= HEIGHT + 10:
            pygame.draw.circle(screen, color, (int(x), int(y)), size)
            if kind == "top" and size >= 2:
                pygame.draw.circle(screen, (230, 240, 255), (int(x), int(y)), size + 1, 1)

def draw_title(time_value):
    font = pygame.font.SysFont("arial", 30, bold=True)
    text = font.render("Merry Christmas", True, (205, 230, 245))
    screen.blit(text, (35, 28))

    # A subtle glimmer under the title
    alpha = int(70 + 50 * math.sin(time_value * 1.5))
    line = pygame.Surface((250, 2), pygame.SRCALPHA)
    line.fill((140, 210, 255, alpha))
    screen.blit(line, (37, 67))

def main():
    running = True
    start_ticks = pygame.time.get_ticks()

    while running:
        clock.tick(FPS)
        for event in pygame.event.get():
            if event.type == pygame.QUIT:
                running = False
            elif event.type == pygame.KEYDOWN and event.key in (pygame.K_ESCAPE, pygame.K_q):
                running = False

        time_value = (pygame.time.get_ticks() - start_ticks) / 1000.0
        draw_background(time_value)
        draw_tree(time_value)
        draw_title(time_value)

        pygame.display.flip()

    pygame.quit()