#!/usr/bin/env python3
"""Homey widget previews, 1024×1024, transparent, no text.

Shapes follow the live widgets: energy-flow icons for E3DC-HKW, the two
round controls for the wallbox, and the planner forms. Athom rejects
screenshots and lettering, so values are bars and icons only.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
SS = 3
ROOT = Path(__file__).resolve().parent

SUN = (224, 163, 37, 255)
SUN_DEEP = (168, 110, 18, 255)
GREEN = (122, 179, 27, 255)
GREEN_INK = (16, 32, 6, 255)
GRID = (91, 141, 239, 255)
GRID_EDGE = (61, 110, 196, 255)
BATT_BODY = (22, 48, 18, 255)
WB = (139, 108, 193, 255)
WB_DEEP = (109, 82, 168, 255)
CAR_DARK = (36, 24, 51, 255)
INK = (27, 36, 24, 255)


def rgba(color: tuple[int, int, int, int], alpha: int) -> tuple[int, int, int, int]:
    return color[0], color[1], color[2], alpha


class Canvas:
    def __init__(self, dark: bool) -> None:
        self.dark = dark
        self.img = Image.new("RGBA", (SIZE * SS, SIZE * SS), (0, 0, 0, 0))
        self.draw = ImageDraw.Draw(self.img)

    def n(self, value: float) -> int:
        return int(round(value * SS))

    def xy(self, x: float, y: float) -> tuple[int, int]:
        return self.n(x), self.n(y)

    def finish(self) -> Image.Image:
        return self.img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

    def paste(self, layer: Image.Image, x: int, y: int) -> None:
        if x >= 0 and y >= 0 and x + layer.width <= self.img.width and y + layer.height <= self.img.height:
            self.img.alpha_composite(layer, (x, y))
            return
        src_x = max(0, -x)
        src_y = max(0, -y)
        dst_x = max(0, x)
        dst_y = max(0, y)
        crop = layer.crop((src_x, src_y, layer.width, layer.height))
        if crop.width <= 0 or crop.height <= 0:
            return
        self.img.alpha_composite(crop, (dst_x, dst_y))

    def soft_ellipse(self, cx: float, cy: float, rx: float, ry: float, color: tuple[int, int, int, int], blur: float) -> None:
        pad = int(blur * SS) + 4
        w = self.n(rx * 2) + pad * 2
        h = self.n(ry * 2) + pad * 2
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(layer).ellipse((pad, pad, w - pad, h - pad), fill=color)
        layer = layer.filter(ImageFilter.GaussianBlur(max(1, int(blur * SS * 0.45))))
        self.paste(layer, self.n(cx - rx) - pad, self.n(cy - ry) - pad)

    def shadow_round(self, box: tuple[float, float, float, float], radius: float, blur: float = 18, alpha: int = 55, dy: float = 10) -> None:
        x0, y0, x1, y1 = box
        pad = self.n(blur) + 4
        w = self.n(x1 - x0) + pad * 2
        h = self.n(y1 - y0) + pad * 2
        layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        ImageDraw.Draw(layer).rounded_rectangle(
            (pad, pad, w - pad, h - pad),
            radius=self.n(radius),
            fill=(0, 0, 0, alpha),
        )
        layer = layer.filter(ImageFilter.GaussianBlur(max(1, int(blur * SS * 0.35))))
        self.paste(layer, self.n(x0) - pad, self.n(y0 + dy) - pad)

    def round(self, box: tuple[float, float, float, float], radius: float, fill=None, outline=None, width: float = 0) -> None:
        self.draw.rounded_rectangle(
            self.box4(box),
            radius=self.n(radius),
            fill=fill,
            outline=outline,
            width=self.n(width) if width else 0,
        )

    def box4(self, box: tuple[float, float, float, float]) -> tuple[int, int, int, int]:
        x0, y0, x1, y1 = box
        return self.n(x0), self.n(y0), self.n(x1), self.n(y1)

    def ellipse(self, cx: float, cy: float, rx: float, ry: float | None = None, fill=None, outline=None, width: float = 0) -> None:
        if ry is None:
            ry = rx
        self.draw.ellipse(
            (self.n(cx - rx), self.n(cy - ry), self.n(cx + rx), self.n(cy + ry)),
            fill=fill,
            outline=outline,
            width=self.n(width) if width else 0,
        )

    def line(self, p1: tuple[float, float], p2: tuple[float, float], fill, width: float) -> None:
        a = self.xy(*p1)
        b = self.xy(*p2)
        w = max(1, self.n(width))
        self.draw.line((*a, *b), fill=fill, width=w)
        r = w / 2
        self.draw.ellipse((a[0] - r, a[1] - r, a[0] + r, a[1] + r), fill=fill)
        self.draw.ellipse((b[0] - r, b[1] - r, b[0] + r, b[1] + r), fill=fill)

    def polygon(self, points: list[tuple[float, float]], fill=None, outline=None, width: float = 0) -> None:
        flat = [self.xy(x, y) for x, y in points]
        self.draw.polygon(flat, fill=fill, outline=outline)
        if outline and width:
            self.draw.line(flat + [flat[0]], fill=outline, width=max(1, self.n(width)), joint="curve")

    def card_fill(self) -> tuple[int, int, int, int]:
        return (44, 50, 46, 248) if self.dark else (255, 255, 255, 250)

    def card_line(self) -> tuple[int, int, int, int]:
        return (255, 255, 255, 36) if self.dark else (27, 36, 24, 34)

    def field_fill(self) -> tuple[int, int, int, int]:
        return (24, 32, 28, 255) if self.dark else (244, 246, 241, 255)

    def field_line(self) -> tuple[int, int, int, int]:
        return (255, 255, 255, 40) if self.dark else (27, 36, 24, 38)

    def muted(self) -> tuple[int, int, int, int]:
        return (244, 247, 242, 80) if self.dark else (27, 36, 24, 48)

    def track(self) -> tuple[int, int, int, int]:
        return (255, 255, 255, 32) if self.dark else (27, 36, 24, 22)

    def card(self, box: tuple[float, float, float, float], radius: float = 28) -> None:
        self.shadow_round(box, radius, blur=20, alpha=48 if self.dark else 42, dy=8)
        self.round(box, radius, fill=self.card_fill(), outline=self.card_line(), width=2)

    def field(self, box: tuple[float, float, float, float], radius: float = 16) -> None:
        self.round(box, radius, fill=self.field_fill(), outline=self.field_line(), width=2)

    def bar(self, x: float, y: float, w: float, h: float, color: tuple[int, int, int, int]) -> None:
        self.round((x, y, x + w, y + h), h / 2, fill=color)

    def chevron(self, x: float, y: float, color: tuple[int, int, int, int], s: float = 7) -> None:
        self.line((x, y - s * 0.2), (x + s, y + s * 0.55), color, 2.4)
        self.line((x + s, y + s * 0.55), (x + s * 2, y - s * 0.2), color, 2.4)


def flow_mapper():
    scale = (SIZE - 72) / 320
    off_x = 36
    off_y = (SIZE - 278 * scale) / 2

    def v(x: float, y: float) -> tuple[float, float]:
        return off_x + x * scale, off_y + y * scale

    return v, scale


def draw_sun(c: Canvas, cx: float, cy: float, r: float) -> None:
    for i in range(8):
        if i == 4:
            continue
        angle = math.radians(i * 45 - 90)
        c.line(
            (cx + math.cos(angle) * r * 1.18, cy + math.sin(angle) * r * 1.18),
            (cx + math.cos(angle) * r * 1.62, cy + math.sin(angle) * r * 1.62),
            SUN,
            max(7, r * 0.09),
        )
    c.ellipse(cx, cy, r, fill=SUN)
    c.ellipse(cx, cy, r * 0.78, fill=SUN_DEEP)


def draw_house(c: Canvas, v) -> None:
    body = [v(x, y) for x, y in (
        (124, 138), (134, 128), (148, 118), (160, 112), (172, 118), (186, 128), (196, 138),
        (196, 168), (190, 183), (130, 183), (124, 168),
    )]
    c.polygon(body, fill=GREEN)
    c.polygon(
        [v(x, y) for x, y in ((152, 156), (168, 156), (168, 183), (152, 183))],
        fill=(28, 42, 18, 200),
    )


def draw_bolt(c: Canvas, v) -> None:
    raw = [(23, 0), (8, 26), (16, 26), (5, 55), (29, 21), (17, 21)]
    points = []
    for px, py in raw:
        x = ((px - 5) * 2.1875) + 4.75 + 5.25
        y = (py * 1.3618) + 5.6 + 103
        points.append(v(x, y))
    c.polygon(points, fill=GRID, outline=GRID_EDGE, width=3.2)


def draw_battery_icon(c: Canvas, v, scale: float) -> None:
    body = (*v(257.5, 117), *v(257.5 + 52.5, 117 + 66.5))
    c.round(body, 10 * scale / 2.9, fill=BATT_BODY, outline=GREEN, width=3.4)
    cap = (*v(274.3, 108.6), *v(274.3 + 18.9, 108.6 + 10))
    c.round(cap, 3, fill=GREEN)
    inner = (263.1, 125.4, 263.1 + 41.3, 125.4 + 50.4)
    frac = 0.66
    top = inner[3] - (inner[3] - inner[1]) * frac
    charge = (*v(inner[0], top), *v(inner[2], inner[3]))
    c.round(charge, 6, fill=rgba(GREEN, 230))


def draw_car(c: Canvas, v, accent: tuple[int, int, int, int] = WB) -> None:
    body = [v(x, y) for x, y in (
        (128, 246), (138, 232), (160, 223), (182, 232), (192, 246),
        (196, 262), (186, 273), (134, 273), (124, 262),
    )]
    c.ellipse(*v(120, 248), 7 * (v(10, 0)[0] - v(0, 0)[0]) / 10, 5.5 * (v(0, 10)[1] - v(0, 0)[1]) / 10, fill=WB_DEEP)
    c.ellipse(*v(200, 248), 7 * (v(10, 0)[0] - v(0, 0)[0]) / 10, 5.5 * (v(0, 10)[1] - v(0, 0)[1]) / 10, fill=WB_DEEP)
    c.polygon(body, fill=accent)
    window = [v(x, y) for x, y in ((142, 236), (160, 228), (178, 236), (174, 248), (146, 248))]
    c.polygon(window, fill=rgba(CAR_DARK, 150))
    sx = v(10, 0)[0] - v(0, 0)[0]
    sy = v(0, 10)[1] - v(0, 0)[1]
    for hx in (136, 184):
        c.ellipse(*v(hx, 256), 8 * sx / 10, 4.6 * sy / 10, fill=SUN)
    c.round((*v(146, 262), *v(174, 268)), 2, fill=rgba(CAR_DARK, 140))
    for wx in (138, 182):
        c.ellipse(*v(wx, 273), 10 * sx / 10, 5.4 * sy / 10, fill=CAR_DARK)


def mini_car(
    c: Canvas,
    cx: float,
    cy: float,
    w: float,
    color: tuple[int, int, int, int],
    window: tuple[int, int, int, int] | None = None,
) -> None:
    h = w * 0.62
    body = [
        (cx - w * 0.42, cy - h * 0.05),
        (cx - w * 0.28, cy - h * 0.42),
        (cx, cy - h * 0.52),
        (cx + w * 0.28, cy - h * 0.42),
        (cx + w * 0.42, cy - h * 0.05),
        (cx + w * 0.46, cy + h * 0.28),
        (cx + w * 0.32, cy + h * 0.42),
        (cx - w * 0.32, cy + h * 0.42),
        (cx - w * 0.46, cy + h * 0.28),
    ]
    c.polygon(body, fill=color)
    c.polygon(
        [
            (cx - w * 0.20, cy - h * 0.30),
            (cx, cy - h * 0.42),
            (cx + w * 0.20, cy - h * 0.30),
            (cx + w * 0.16, cy - h * 0.02),
            (cx - w * 0.16, cy - h * 0.02),
        ],
        fill=window or rgba(CAR_DARK, 150),
    )
    c.ellipse(cx - w * 0.22, cy + h * 0.16, w * 0.08, w * 0.05, fill=SUN)
    c.ellipse(cx + w * 0.22, cy + h * 0.16, w * 0.08, w * 0.05, fill=SUN)
    wheel = (20, 16, 28, 230)
    c.ellipse(cx - w * 0.26, cy + h * 0.42, w * 0.11, w * 0.07, fill=wheel)
    c.ellipse(cx + w * 0.26, cy + h * 0.42, w * 0.11, w * 0.07, fill=wheel)


def mini_battery(c: Canvas, cx: float, cy: float, h: float, color: tuple[int, int, int, int]) -> None:
    w = h * 0.62
    c.round((cx - w / 2, cy - h * 0.38, cx + w / 2, cy + h * 0.48), h * 0.12, fill=rgba(color, 40), outline=color, width=3)
    c.round((cx - w * 0.22, cy - h * 0.50, cx + w * 0.22, cy - h * 0.36), 2, fill=color)
    c.round((cx - w * 0.34, cy - h * 0.02, cx + w * 0.34, cy + h * 0.36), h * 0.08, fill=color)


def mini_bolt(c: Canvas, cx: float, cy: float, h: float, color: tuple[int, int, int, int]) -> None:
    w = h * 0.62
    pts = [
        (cx + w * 0.08, cy - h * 0.48),
        (cx - w * 0.42, cy + h * 0.02),
        (cx - w * 0.02, cy + h * 0.02),
        (cx - w * 0.12, cy + h * 0.48),
        (cx + w * 0.46, cy - h * 0.06),
        (cx + w * 0.02, cy - h * 0.06),
    ]
    c.polygon(pts, fill=color)


def mini_sun(c: Canvas, cx: float, cy: float, r: float, color: tuple[int, int, int, int]) -> None:
    for i in range(8):
        angle = math.radians(i * 45 - 90)
        c.line(
            (cx + math.cos(angle) * r * 1.35, cy + math.sin(angle) * r * 1.35),
            (cx + math.cos(angle) * r * 2.05, cy + math.sin(angle) * r * 2.05),
            color,
            max(3.5, r * 0.28),
        )
    c.ellipse(cx, cy, r, fill=color)


def flow_line(c: Canvas, a: tuple[float, float], b: tuple[float, float], color, active: bool) -> None:
    c.line(a, b, rgba(color, 255 if active else 140), 13 if active else 7)
    if not active:
        return
    for t in (0.38, 0.72):
        x = a[0] + (b[0] - a[0]) * t
        y = a[1] + (b[1] - a[1]) * t
        c.ellipse(x, y, 8, fill=color)
        c.ellipse(x, y, 3.5, fill=(255, 255, 255, 230))


def generate_flow(dark: bool) -> Image.Image:
    c = Canvas(dark)
    v, scale = flow_mapper()
    sun_c = v(160, 42)
    sun_r = 30 * scale

    lines = [
        (v(160, 78), v(160, 112), SUN, True),
        (v(64, 140), v(122, 140), GRID, False),
        (v(122, 160), v(64, 160), GRID, True),
        (v(198, 140), v(254, 140), GREEN, False),
        (v(198, 160), v(254, 160), GREEN, True),
        (v(160, 186), v(160, 220), WB, True),
    ]
    for a, b, color, active in lines:
        if not active:
            flow_line(c, a, b, color, False)
    for a, b, color, active in lines:
        if active:
            flow_line(c, a, b, color, True)

    draw_bolt(c, v)
    draw_battery_icon(c, v, scale)
    draw_house(c, v)
    draw_car(c, v)
    c.soft_ellipse(sun_c[0], sun_c[1], sun_r * 1.15, sun_r * 1.15, rgba(SUN, 70), 10)
    draw_sun(c, sun_c[0], sun_c[1], sun_r)
    return c.finish()


def circle_button(c: Canvas, cx: float, cy: float, d: float, accent, icon) -> None:
    r = d / 2
    c.soft_ellipse(cx, cy + 8, r * 0.92, r * 0.72, (0, 0, 0, 60 if not c.dark else 90), 16)
    glow = rgba(accent, 70)
    c.soft_ellipse(cx, cy, r + 18, r + 18, glow, 14)
    fill = (32, 40, 36, 250) if c.dark else (255, 255, 255, 252)
    c.ellipse(cx, cy, r, fill=fill, outline=accent, width=8)
    icon_color = rgba(accent, 255) if not c.dark else (255, 244, 214, 255) if accent == SUN else (216, 245, 180, 255)
    if accent == SUN and c.dark:
        icon_color = (255, 231, 163, 255)
    icon(c, cx, cy, d * 0.22, icon_color)


def generate_wallbox(dark: bool) -> Image.Image:
    c = Canvas(dark)
    circle_button(c, 300, 248, 250, GREEN, mini_bolt)
    circle_button(c, 724, 248, 250, SUN, mini_sun)

    card = (64, 500, 960, 980)
    c.card(card, 32)
    track = (88, 540, 936, 640)
    c.round(track, 22, fill=c.track())
    active = (512, 552, 924, 628)
    c.round(active, 18, fill=GREEN)
    mini_battery(c, 250, 590, 56, rgba(GREEN, 230) if not c.dark else (210, 230, 180, 240))
    mini_car(c, 718, 590, 84, GREEN_INK, window=(255, 255, 255, 210))

    rows = [
        (700, GREEN, 0.62),
        (790, SUN, 0.78),
        (880, WB, 0.44),
    ]
    for y, color, frac in rows:
        c.ellipse(128, y + 18, 11, fill=color)
        c.bar(164, y + 8, 250, 16, c.muted())
        value_w = 80 + 360 * frac
        c.round((860 - value_w, y, 900, y + 36), 12, fill=rgba(color, 50 if c.dark else 36), outline=color, width=2.5)
    return c.finish()


def switch(c: Canvas, x: float, y: float, on: bool, color) -> None:
    w, h = 86, 48
    c.round((x, y, x + w, y + h), h / 2, fill=color if on else c.track(), outline=color if on else c.field_line(), width=2)
    knob = h / 2 - 5
    kx = x + w - h / 2 if on else x + h / 2
    c.ellipse(kx, y + h / 2, knob, fill=(255, 255, 255, 255))


def time_row(c: Canvas, x: float, y: float, w: float) -> None:
    h = 76
    gap = 12
    day = w * 0.48
    rest = (w - day - gap * 2) / 2
    boxes = [
        (x, y, x + day, y + h),
        (x + day + gap, y, x + day + gap + rest, y + h),
        (x + day + gap * 2 + rest, y, x + w, y + h),
    ]
    for i, box in enumerate(boxes):
        c.field(box, 16)
        c.bar(box[0] + 16, box[1] + h / 2 - 7, (box[2] - box[0]) * (0.42 if i == 0 else 0.34), 14, c.muted())
        if i == 0:
            c.chevron(box[2] - 36, box[1] + h / 2, c.muted(), 7)


def notice(c: Canvas, box, accent, icon) -> None:
    c.round(box, 18, fill=rgba(accent, 38 if not c.dark else 56), outline=rgba(accent, 120), width=2)
    c.round((box[0] + 8, box[1] + 14, box[0] + 16, box[3] - 14), 4, fill=accent)
    icon(c, box[0] + 58, (box[1] + box[3]) / 2, 46, accent)
    c.bar(box[0] + 100, box[1] + 28, 420, 14, rgba(accent, 150))
    c.bar(box[0] + 100, box[1] + 56, 280, 12, c.muted())


def plan_row(c: Canvas, box, accent, icon) -> None:
    c.card(box, 18)
    c.round((box[0] + 8, box[1] + 12, box[0] + 16, box[3] - 12), 4, fill=accent)
    icon(c, box[0] + 56, (box[1] + box[3]) / 2, 40, accent)
    c.bar(box[0] + 96, box[1] + 26, 360, 14, c.muted())
    c.bar(box[0] + 96, box[1] + 52, 220, 12, rgba(accent, 150))
    cx = box[2] - 40
    cy = (box[1] + box[3]) / 2
    c.ellipse(cx, cy, 16, fill=c.track(), outline=c.field_line(), width=2)
    c.line((cx - 6, cy - 6), (cx + 6, cy + 6), c.muted(), 2.4)
    c.line((cx + 6, cy - 6), (cx - 6, cy + 6), c.muted(), 2.4)


def add_button(c: Canvas, box) -> None:
    c.round(box, 18, fill=GREEN)
    cx = (box[0] + box[2]) / 2
    cy = (box[1] + box[3]) / 2
    c.round((cx - 18, cy - 4, cx + 18, cy + 4), 3, fill=GREEN_INK)
    c.round((cx - 4, cy - 18, cx + 4, cy + 18), 3, fill=GREEN_INK)


def generate_hkw_planner(dark: bool) -> Image.Image:
    c = Canvas(dark)
    notice(c, (48, 40, 976, 148), SUN, mini_battery)
    c.card((48, 168, 976, 742), 26)
    time_row(c, 80, 200, 864)
    time_row(c, 80, 296, 864)
    c.bar(80, 408, 220, 16, c.muted())
    switch(c, 858, 392, True, GREEN)
    mode = (80, 468, 944, 556)
    c.field(mode, 16)
    colors = [WB, GREEN, GRID, SUN]
    for i, color in enumerate(colors):
        cx = 150 + i * 78
        if color == GREEN:
            c.round((cx - 28, 486, cx + 28, 538), 14, fill=rgba(GREEN, 50), outline=GREEN, width=3)
        c.ellipse(cx, 512, 16, fill=color)
    c.chevron(888, 512, c.muted(), 8)
    power = (80, 576, 944, 664)
    c.field(power, 16)
    c.round((104, 598, 620, 642), 12, fill=c.track())
    c.round((104, 598, 360, 642), 12, fill=rgba(GREEN, 230))
    c.chevron(888, 620, c.muted(), 8)
    add_button(c, (48, 766, 976, 858))
    plan_row(c, (48, 882, 976, 984), GREEN, mini_battery)
    return c.finish()


def generate_wallbox_planner(dark: bool) -> Image.Image:
    c = Canvas(dark)
    notice(c, (56, 36, 968, 132), WB, lambda cv, x, y, h, color: mini_car(cv, x, y, h * 1.15, color))
    c.card((56, 152, 968, 730), 26)
    time_row(c, 84, 176, 856)
    time_row(c, 84, 264, 856)
    c.bar(84, 364, 180, 16, c.muted())
    switch(c, 842, 348, True, WB)

    c.field((84, 420, 940, 496), 16)
    mini_car(c, 136, 458, 42, WB)
    c.bar(174, 450, 240, 14, c.muted())
    c.chevron(884, 458, c.muted(), 8)

    c.field((84, 512, 940, 588), 16)
    for i in range(11):
        x = 112 + i * 66
        c.round((x, 532, x + 42, 568), 8, fill=WB if i == 6 else c.track())
    c.field((84, 604, 940, 688), 16)
    mini_battery(c, 128, 646, 40, GREEN)
    c.round((168, 628, 760, 664), 12, fill=c.track())
    c.round((168, 628, 620, 664), 12, fill=rgba(GREEN, 230))

    add_button(c, (56, 754, 968, 842))
    plan_row(c, (56, 866, 968, 968), WB, lambda cv, x, y, h, color: mini_car(cv, x, y, h * 1.1, color))
    return c.finish()


def main() -> None:
    outputs = {
        ROOT / "e3dc-hkw" / "preview-light.png": generate_flow(False),
        ROOT / "e3dc-hkw" / "preview-dark.png": generate_flow(True),
        ROOT / "wallbox" / "preview-light.png": generate_wallbox(False),
        ROOT / "wallbox" / "preview-dark.png": generate_wallbox(True),
        ROOT / "hkw-ladeplaner" / "preview-light.png": generate_hkw_planner(False),
        ROOT / "hkw-ladeplaner" / "preview-dark.png": generate_hkw_planner(True),
        ROOT / "wallbox-ladeplaner" / "preview-light.png": generate_wallbox_planner(False),
        ROOT / "wallbox-ladeplaner" / "preview-dark.png": generate_wallbox_planner(True),
    }
    for path, image in outputs.items():
        image.save(path, "PNG")
        print(f"Wrote {path} {image.size} {image.mode}")


if __name__ == "__main__":
    main()
