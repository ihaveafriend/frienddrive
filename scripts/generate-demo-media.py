#!/usr/bin/env python3
"""Generate crisp local sample photos, posters, and short H.264 clips for FriendDrive demo mode."""

import json
import subprocess
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "assets" / "demo"
OUT.mkdir(parents=True, exist_ok=True)


def clamp_img(img):
    return np.clip(img, 0, 255)


def xy(h, w):
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    return x, y


def vertical(h, w, stops):
    """stops: list of (t, rgb tuple)."""
    y = np.linspace(0, 1, h, dtype=np.float32)
    cols = np.zeros((h, 3), dtype=np.float32)
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        c0 = np.array(c0, dtype=np.float32)
        c1 = np.array(c1, dtype=np.float32)
        mask = (y >= t0) & (y <= t1)
        if not np.any(mask):
            continue
        u = (y[mask] - t0) / max(t1 - t0, 1e-6)
        cols[mask] = (1 - u)[:, None] * c0 + u[:, None] * c1
    # fill edges
    cols[y < stops[0][0]] = np.array(stops[0][1], dtype=np.float32)
    cols[y > stops[-1][0]] = np.array(stops[-1][1], dtype=np.float32)
    return np.repeat(cols[:, None, :], w, axis=1)


def radial(h, w, cx, cy, radius, color, softness=0.08, power=1.0):
    x, y = xy(h, w)
    d = np.sqrt((x - cx) ** 2 + (y * (h / w) - cy) ** 2)
    a = np.clip(1 - d / radius, 0, 1) ** power
    edge = np.clip((radius - d) / max(softness, 1e-4), 0, 1)
    a = np.minimum(a, edge) if False else a
    return a[..., None], np.array(color, dtype=np.float32)


def paint_radial(img, cx, cy, radius, color, softness=0.05, alpha=1.0):
    h, w, _ = img.shape
    x, y = xy(h, w)
    # Keep circles round in pixel space.
    d = np.sqrt(((x - cx) * w) ** 2 + ((y - cy) * h) ** 2) / max(h, w)
    a = np.clip((radius - d) / max(softness, 1e-4), 0, 1)[..., None] * alpha
    col = np.array(color, dtype=np.float32)
    img[:] = img * (1 - a) + col * a


def add_noise(img, amp, seed):
    rng = np.random.default_rng(seed)
    img += rng.normal(0, amp, img.shape).astype(np.float32)


def vignette(img, amount=0.45, power=1.6):
    h, w, _ = img.shape
    y = np.linspace(-1, 1, h, dtype=np.float32)[:, None]
    x = np.linspace(-1, 1, w, dtype=np.float32)[None, :]
    d = np.sqrt(x ** 2 * 0.85 + y ** 2) ** power
    v = np.clip(1 - amount * np.clip(d, 0, 1.4), 0.15, 1)[..., None]
    img *= v


def shade_rect(img, x0, y0, x1, y1, color, alpha=1.0):
    h, w, _ = img.shape
    xa, xb = int(x0 * w), int(x1 * w)
    ya, yb = int(y0 * h), int(y1 * h)
    xa, xb = max(0, xa), min(w, xb)
    ya, yb = max(0, ya), min(h, yb)
    if xb <= xa or yb <= ya:
        return
    col = np.array(color, dtype=np.float32)
    region = img[ya:yb, xa:xb]
    img[ya:yb, xa:xb] = region * (1 - alpha) + col * alpha


def skyline(img, y_base, heights, color, gap=0.012):
    n = len(heights)
    span = 1.0 / n
    for i, height in enumerate(heights):
        shade_rect(
            img,
            i * span + gap * 0.2,
            y_base - height,
            (i + 1) * span - gap,
            y_base,
            color,
            1,
        )


def save_jpg(img, path, quality=3):
    rgb = np.clip(np.rint(img), 0, 255).astype(np.uint8)
    h, w, _ = rgb.shape
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-s",
            f"{w}x{h}",
            "-i",
            "-",
            "-q:v",
            str(quality),
            str(path),
        ],
        input=rgb.tobytes(),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=True,
    )


def finish(img, seed, noise=7, vig=0.38):
    add_noise(img, noise, seed)
    vignette(img, vig)
    return img


def scene_harbor(h, w):
    img = vertical(
        h,
        w,
        [
            (0.0, (14, 32, 78)),
            (0.38, (232, 126, 72)),
            (0.52, (255, 196, 120)),
            (0.64, (28, 58, 102)),
            (1.0, (6, 16, 38)),
        ],
    )
    paint_radial(img, 0.72, 0.46, 0.14, (255, 244, 220), 0.03, 1)
    paint_radial(img, 0.72, 0.46, 0.26, (255, 176, 96), 0.1, 0.4)
    paint_radial(img, 0.72, 0.72, 0.18, (255, 196, 140), 0.1, 0.28)
    return finish(img, 11, 6, 0.42)


def scene_cedar(h, w):
    img = vertical(h, w, [(0, (18, 42, 28)), (0.45, (46, 92, 48)), (1, (12, 28, 18))])
    paint_radial(img, 0.5, 0.08, 0.42, (210, 230, 170), 0.18, 0.55)
    for i, x in enumerate((0.18, 0.38, 0.62, 0.82)):
        shade_rect(img, x, 0.22 + (i % 2) * 0.04, x + 0.055, 1, (10, 32, 18), 0.85)
        paint_radial(img, x + 0.03, 0.28 + (i % 3) * 0.04, 0.16, (34, 110, 52), 0.08, 0.9)
    return finish(img, 12, 8, 0.5)


def scene_rain(h, w):
    img = vertical(h, w, [(0, (10, 16, 32)), (0.55, (18, 32, 58)), (1, (8, 10, 18))])
    rng = np.random.default_rng(13)
    for i in range(18):
        x = float(rng.random())
        y = float(rng.random() * 0.7)
        color = (255, 186, 92) if i % 3 == 0 else (120, 190, 255)
        shade_rect(img, x, y, min(1, x + 0.035), min(0.58, y + 0.045), color, 0.9)
        if y < 0.5:
            shade_rect(img, x + 0.008, y + 0.05, x + 0.02, min(0.6, y + 0.22), color, 0.16)
    skyline(img, 0.86, [0.18, 0.34, 0.22, 0.48, 0.28, 0.4, 0.16, 0.3], (6, 8, 16))
    return finish(img, 13, 5, 0.35)


def scene_bowl(h, w):
    img = vertical(h, w, [(0, (92, 48, 36)), (0.4, (214, 164, 124)), (1, (120, 72, 48))])
    paint_radial(img, 0.5, 0.56, 0.28, (246, 228, 206), 0.04, 1)
    paint_radial(img, 0.5, 0.56, 0.16, (168, 64, 42), 0.03, 1)
    paint_radial(img, 0.42, 0.5, 0.05, (255, 244, 230), 0.02, 0.7)
    shade_rect(img, 0.18, 0.78, 0.82, 0.84, (90, 48, 32), 0.45)
    return finish(img, 14, 5, 0.4)


def scene_snow(h, w):
    img = vertical(h, w, [(0, (186, 208, 224)), (0.42, (236, 242, 246)), (1, (150, 176, 196))])
    paint_radial(img, 0.3, 0.62, 0.38, (255, 255, 255), 0.08, 1)
    paint_radial(img, 0.72, 0.7, 0.46, (214, 228, 238), 0.1, 1)
    paint_radial(img, 0.78, 0.22, 0.08, (255, 252, 240), 0.02, 1)
    shade_rect(img, 0.0, 0.72, 1, 0.78, (255, 255, 255), 0.35)
    return finish(img, 15, 4, 0.25)


def scene_neon(h, w):
    img = vertical(h, w, [(0, (18, 6, 32)), (0.5, (48, 8, 42)), (1, (6, 8, 18))])
    paint_radial(img, 0.28, 0.48, 0.22, (255, 48, 120), 0.08, 0.75)
    paint_radial(img, 0.7, 0.42, 0.2, (40, 220, 255), 0.08, 0.7)
    shade_rect(img, 0.46, 0.0, 0.54, 1, (10, 6, 16), 0.78)
    shade_rect(img, 0.1, 0.62, 0.9, 0.66, (255, 80, 160), 0.55)
    shade_rect(img, 0.15, 0.7, 0.86, 0.735, (80, 240, 255), 0.4)
    return finish(img, 16, 6, 0.48)


def scene_desert(h, w):
    img = vertical(
        h,
        w,
        [(0, (92, 140, 196)), (0.42, (244, 176, 110)), (0.62, (214, 132, 72)), (1, (120, 64, 36))],
    )
    paint_radial(img, 0.74, 0.3, 0.1, (255, 244, 210), 0.02, 1)
    paint_radial(img, 0.22, 0.62, 0.34, (232, 164, 96), 0.1, 1)
    paint_radial(img, 0.62, 0.7, 0.4, (186, 104, 58), 0.1, 1)
    shade_rect(img, 0.48, 0.58, 0.515, 1, (70, 42, 28), 0.7)
    return finish(img, 17, 5, 0.32)


def scene_glass(h, w):
    img = vertical(h, w, [(0, (214, 228, 236)), (0.45, (168, 196, 214)), (1, (232, 236, 238))])
    for i, x in enumerate((0.12, 0.34, 0.56, 0.76)):
        shade_rect(img, x, 0.18, x + 0.16, 0.92, (236, 244, 248), 0.72)
        shade_rect(img, x + 0.02, 0.24, x + 0.14, 0.86, (120, 170, 196), 0.28)
        for k in range(6):
            yy = 0.28 + k * 0.09
            shade_rect(img, x + 0.03, yy, x + 0.13, yy + 0.012, (255, 255, 255), 0.8)
    return finish(img, 18, 3, 0.18)


def scene_coffee(h, w):
    img = vertical(h, w, [(0, (64, 42, 32)), (1, (36, 24, 18))])
    paint_radial(img, 0.5, 0.5, 0.34, (232, 214, 196), 0.03, 1)
    paint_radial(img, 0.5, 0.5, 0.26, (92, 58, 36), 0.02, 1)
    paint_radial(img, 0.5, 0.5, 0.12, (214, 168, 120), 0.04, 0.95)
    paint_radial(img, 0.44, 0.46, 0.04, (255, 248, 240), 0.02, 0.8)
    return finish(img, 19, 4, 0.36)


def scene_ocean(h, w):
    img = vertical(
        h,
        w,
        [(0, (10, 90, 120)), (0.35, (16, 150, 156)), (0.6, (196, 236, 230)), (1, (8, 70, 96))],
    )
    x, y = xy(h, w)
    wave = np.sin((x * 18) + (y * 6)) * 0.5 + 0.5
    band = np.clip(1 - np.abs(y - (0.48 + 0.04 * np.sin(x * 10))) * 18, 0, 1)
    img += band[..., None] * wave[..., None] * np.array([40, 50, 40], dtype=np.float32)
    band2 = np.clip(1 - np.abs(y - (0.66 + 0.03 * np.sin(x * 14 + 1))) * 16, 0, 1)
    img += band2[..., None] * np.array([180, 220, 210], dtype=np.float32) * 0.45
    return finish(img, 20, 5, 0.3)


def scene_gate(h, w):
    img = vertical(h, w, [(0, (28, 16, 18)), (0.55, (72, 24, 28)), (1, (16, 10, 12))])
    paint_radial(img, 0.5, 0.34, 0.22, (214, 48, 42), 0.04, 1)
    shade_rect(img, 0.18, 0.42, 0.28, 1, (48, 12, 14), 1)
    shade_rect(img, 0.72, 0.42, 0.82, 1, (48, 12, 14), 1)
    shade_rect(img, 0.16, 0.4, 0.84, 0.5, (160, 32, 30), 1)
    return finish(img, 21, 5, 0.4)


def scene_studio(h, w):
    img = vertical(h, w, [(0, (214, 214, 216)), (1, (150, 150, 154))])
    paint_radial(img, 0.5, 0.42, 0.3, (255, 252, 246), 0.08, 0.85)
    paint_radial(img, 0.5, 0.72, 0.22, (40, 40, 44), 0.05, 0.9)
    shade_rect(img, 0.0, 0.78, 1, 1, (48, 48, 52), 0.9)
    return finish(img, 22, 3, 0.22)


def scene_bicycle(h, w):
    img = vertical(h, w, [(0, (196, 198, 202)), (1, (120, 124, 130))])
    paint_radial(img, 0.34, 0.62, 0.16, (28, 30, 34), 0.02, 1)
    paint_radial(img, 0.34, 0.62, 0.07, (210, 212, 214), 0.02, 1)
    paint_radial(img, 0.68, 0.62, 0.16, (28, 30, 34), 0.02, 1)
    paint_radial(img, 0.68, 0.62, 0.07, (210, 212, 214), 0.02, 1)
    shade_rect(img, 0.36, 0.48, 0.66, 0.52, (242, 196, 24), 1)
    shade_rect(img, 0.48, 0.4, 0.52, 0.62, (242, 196, 24), 1)
    shade_rect(img, 0.0, 0.78, 1, 1, (70, 74, 80), 1)
    return finish(img, 23, 4, 0.28)


def scene_library(h, w):
    img = vertical(h, w, [(0, (92, 58, 36)), (1, (48, 28, 18))])
    rng = np.random.default_rng(24)
    for i in range(14):
        x0 = 0.06 + (i % 7) * 0.13
        y0 = 0.12 + (i // 7) * 0.42
        color = (
            int(rng.integers(140, 210)),
            int(rng.integers(70, 130)),
            int(rng.integers(40, 80)),
        )
        shade_rect(img, x0, y0, x0 + 0.1, y0 + 0.36, color, 0.95)
        shade_rect(img, x0, y0, x0 + 0.012, y0 + 0.36, (255, 236, 210), 0.7)
    return finish(img, 24, 5, 0.4)


def scene_rooftop(h, w):
    img = vertical(
        h,
        w,
        [(0, (48, 32, 92)), (0.45, (214, 96, 72)), (0.62, (255, 176, 96)), (1, (24, 18, 32))],
    )
    skyline(
        img,
        0.78,
        [0.16, 0.28, 0.2, 0.42, 0.24, 0.34, 0.18, 0.3, 0.22],
        (18, 12, 28),
    )
    paint_radial(img, 0.2, 0.48, 0.08, (255, 220, 170), 0.02, 1)
    return finish(img, 25, 5, 0.36)


def scene_greenhouse(h, w):
    img = vertical(h, w, [(0, (186, 214, 176)), (1, (48, 92, 58))])
    for i in range(5):
        x = 0.08 + i * 0.18
        shade_rect(img, x, 0.16, x + 0.008, 0.9, (232, 240, 220), 0.8)
    for i in range(6):
        y = 0.18 + i * 0.12
        shade_rect(img, 0.06, y, 0.94, y + 0.008, (232, 240, 220), 0.75)
    paint_radial(img, 0.3, 0.7, 0.16, (40, 120, 52), 0.06, 0.8)
    paint_radial(img, 0.68, 0.62, 0.18, (24, 90, 48), 0.06, 0.85)
    paint_radial(img, 0.5, 0.4, 0.1, (170, 210, 90), 0.04, 0.7)
    return finish(img, 26, 5, 0.28)


def scene_iceland(h, w):
    img = vertical(
        h,
        w,
        [(0, (8, 16, 38)), (0.35, (20, 90, 70)), (0.55, (120, 230, 170)), (0.75, (16, 40, 48)), (1, (8, 12, 16))],
    )
    paint_radial(img, 0.5, 0.22, 0.4, (80, 255, 180), 0.16, 0.35)
    paint_radial(img, 0.3, 0.18, 0.25, (140, 180, 255), 0.1, 0.4)
    paint_radial(img, 0.18, 0.78, 0.32, (10, 22, 24), 0.1, 1)
    paint_radial(img, 0.72, 0.82, 0.38, (8, 16, 18), 0.12, 1)
    return finish(img, 27, 6, 0.4)


def scene_market(h, w):
    img = vertical(h, w, [(0, (42, 18, 16)), (0.4, (120, 36, 24)), (1, (28, 12, 10))])
    rng = np.random.default_rng(28)
    for i in range(9):
        x = 0.08 + i * 0.1
        color = [(255, 92, 48), (255, 196, 64), (255, 72, 96), (255, 150, 40)][i % 4]
        paint_radial(img, x, 0.32 + float(rng.random() * 0.08), 0.06, color, 0.02, 0.95)
        shade_rect(img, x - 0.004, 0.18, x + 0.004, 0.36, (255, 220, 160), 0.7)
    shade_rect(img, 0.0, 0.72, 1, 1, (36, 16, 12), 1)
    shade_rect(img, 0.05, 0.62, 0.95, 0.7, (90, 28, 18), 0.85)
    return finish(img, 28, 6, 0.42)


def scene_lecture(h, w):
    img = np.zeros((h, w, 3), dtype=np.float32)
    img[:] = (28, 36, 32)
    rng = np.random.default_rng(29)
    for i in range(16):
        y = 0.12 + i * 0.05
        x1 = 0.1 + float(rng.random() * 0.08)
        shade_rect(img, x1, y, 0.88 - float(rng.random() * 0.2), y + 0.012, (210, 230, 190), 0.75)
    shade_rect(img, 0.08, 0.08, 0.92, 0.1, (180, 200, 160), 0.5)
    return finish(img, 29, 4, 0.45)


def scene_studio_video(h, w):
    img = vertical(h, w, [(0, (230, 226, 220)), (1, (120, 116, 112))])
    shade_rect(img, 0.0, 0.62, 1, 1, (70, 64, 58), 1)
    paint_radial(img, 0.62, 0.42, 0.18, (255, 244, 230), 0.06, 0.9)
    shade_rect(img, 0.18, 0.28, 0.42, 0.7, (40, 44, 48), 1)
    shade_rect(img, 0.2, 0.3, 0.4, 0.66, (180, 196, 200), 0.35)
    return finish(img, 30, 3, 0.25)


def scene_contract(h, w):
    img = np.zeros((h, w, 3), dtype=np.float32)
    img[:] = (236, 232, 224)
    shade_rect(img, 0.12, 0.08, 0.88, 0.92, (252, 250, 246), 1)
    shade_rect(img, 0.2, 0.16, 0.62, 0.2, (40, 48, 64), 1)
    for i in range(12):
        y = 0.28 + i * 0.045
        shade_rect(img, 0.2, y, 0.78 if i % 4 else 0.55, y + 0.012, (180, 184, 190), 1)
    shade_rect(img, 0.2, 0.82, 0.42, 0.86, (40, 90, 170), 0.85)
    return finish(img, 31, 2, 0.12)


def scene_archive(h, w):
    img = vertical(h, w, [(0, (36, 42, 54)), (1, (16, 18, 24))])
    shade_rect(img, 0.18, 0.22, 0.82, 0.78, (58, 68, 86), 1)
    shade_rect(img, 0.18, 0.22, 0.82, 0.32, (92, 108, 136), 1)
    shade_rect(img, 0.42, 0.46, 0.58, 0.54, (230, 186, 84), 1)
    shade_rect(img, 0.46, 0.42, 0.54, 0.58, (230, 186, 84), 1)
    return finish(img, 32, 4, 0.35)


def scene_raw(h, w):
    img = vertical(h, w, [(0, (20, 22, 26)), (1, (8, 8, 10))])
    shade_rect(img, 0.28, 0.18, 0.72, 0.82, (28, 30, 34), 1)
    paint_radial(img, 0.5, 0.48, 0.16, (18, 18, 20), 0.02, 1)
    paint_radial(img, 0.5, 0.48, 0.1, (70, 78, 92), 0.03, 1)
    paint_radial(img, 0.46, 0.44, 0.03, (200, 220, 255), 0.015, 0.9)
    shade_rect(img, 0.34, 0.7, 0.66, 0.76, (200, 48, 42), 1)
    return finish(img, 33, 3, 0.4)


def scene_backup(h, w):
    img = vertical(h, w, [(0, (48, 56, 64)), (1, (22, 26, 30))])
    for i, y in enumerate((0.22, 0.4, 0.58)):
        shade_rect(img, 0.16, y, 0.84, y + 0.12, (210, 214, 218), 1)
        shade_rect(img, 0.2, y + 0.03, 0.72, y + 0.055, (90, 110, 130), 1)
        shade_rect(img, 0.74, y + 0.035, 0.8, y + 0.085, (40, 160, 96) if i < 2 else (200, 80, 60), 1)
    return finish(img, 34, 3, 0.3)


def scene_invoice(h, w):
    img = np.zeros((h, w, 3), dtype=np.float32)
    img[:] = (226, 232, 230)
    shade_rect(img, 0.14, 0.1, 0.86, 0.9, (248, 250, 248), 1)
    shade_rect(img, 0.14, 0.1, 0.86, 0.22, (16, 120, 96), 1)
    for i in range(8):
        y = 0.32 + i * 0.06
        shade_rect(img, 0.22, y, 0.78, y + 0.016, (190, 198, 196), 1)
    shade_rect(img, 0.22, 0.78, 0.48, 0.82, (16, 120, 96), 0.9)
    return finish(img, 35, 2, 0.1)


SCENES = {
    "harbor.jpg": (scene_harbor, (960, 960)),
    "cedar.jpg": (scene_cedar, (960, 960)),
    "rain.jpg": (scene_rain, (960, 960)),
    "bowl.jpg": (scene_bowl, (960, 960)),
    "snow.jpg": (scene_snow, (960, 960)),
    "neon.jpg": (scene_neon, (960, 960)),
    "desert.jpg": (scene_desert, (960, 960)),
    "glass.jpg": (scene_glass, (960, 960)),
    "coffee.jpg": (scene_coffee, (960, 960)),
    "ocean.jpg": (scene_ocean, (960, 960)),
    "gate.jpg": (scene_gate, (960, 960)),
    "studio.jpg": (scene_studio, (960, 960)),
    "bicycle.jpg": (scene_bicycle, (960, 960)),
    "library.jpg": (scene_library, (960, 960)),
    "rooftop.jpg": (scene_rooftop, (960, 960)),
    "greenhouse.jpg": (scene_greenhouse, (960, 960)),
    "poster-iceland.jpg": (scene_iceland, (1600, 900)),
    "poster-market.jpg": (scene_market, (1600, 900)),
    "poster-lecture.jpg": (scene_lecture, (1600, 900)),
    "poster-studio.jpg": (scene_studio_video, (1600, 900)),
    "doc-contract.jpg": (scene_contract, (960, 960)),
    "doc-archive.jpg": (scene_archive, (960, 960)),
    "doc-raw.jpg": (scene_raw, (960, 960)),
    "doc-backup.jpg": (scene_backup, (960, 960)),
    "doc-invoice.jpg": (scene_invoice, (960, 960)),
}

VIDEOS = [
    ("video-iceland.mp4", "poster-iceland.jpg", 8),
    ("video-market.mp4", "poster-market.jpg", 12),
    ("video-lecture.mp4", "poster-lecture.jpg", 10),
    ("video-studio.mp4", "poster-studio.jpg", 6),
]


def render_video(filename, poster, seconds):
    dest = OUT / filename
    src = OUT / poster
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loop",
            "1",
            "-framerate",
            "25",
            "-i",
            str(src),
            "-t",
            str(seconds),
            "-vf",
            f"scale=1600:-1,crop=1280:720:x='(in_w-1280)*t/{seconds}':y='(in_h-720)/2',format=yuv420p",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-an",
            str(dest),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        check=True,
    )
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            str(dest),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return int(round(float(probe.stdout.strip()) * 1000))


def main():
    for name, (fn, (w, h)) in SCENES.items():
        img = fn(h, w)
        save_jpg(img, OUT / name)
        print("image", name)
    manifest = {}
    for filename, poster, seconds in VIDEOS:
        manifest[filename] = render_video(filename, poster, seconds)
        print("video", filename, manifest[filename])
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print("wrote", OUT / "manifest.json")


if __name__ == "__main__":
    main()
