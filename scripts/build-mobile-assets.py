#!/usr/bin/env python3
"""Generate KIVO iOS/Android icons and splash screens from public/kivo.svg."""

from __future__ import annotations

import math
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "public" / "kivo.svg"
IOS = ROOT / "ios" / "App" / "App" / "Assets.xcassets"
ANDROID_RES = ROOT / "android" / "app" / "src" / "main" / "res"
LOGO_COLORS = ((54, 92, 244), (32, 60, 201), (98, 135, 255))
SPLASH_BG = (247, 248, 251)


def render_svg() -> Image.Image:
    with tempfile.TemporaryDirectory(prefix="kivo-assets-") as temp:
        subprocess.run(
            ["qlmanage", "-t", "-s", "1024", "-o", temp, str(SVG)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        rendered = Image.open(Path(temp) / (SVG.name + ".png")).convert("RGB")
        return color_key(rendered)


def color_key(image: Image.Image) -> Image.Image:
    source = image.load()
    out = Image.new("RGBA", image.size, (0, 0, 0, 0))
    target = out.load()
    for y in range(image.height):
        for x in range(image.width):
            r, g, b = source[x, y]
            if r > 248 and g > 248 and b > 248:
                continue
            best_alpha = 0.0
            best_error = float("inf")
            best_color = LOGO_COLORS[0]
            for color in LOGO_COLORS:
                denominator = sum((255 - channel) ** 2 for channel in color)
                alpha = sum(
                    (255 - actual) * (255 - expected)
                    for actual, expected in zip((r, g, b), color)
                ) / denominator
                alpha = max(0.0, min(1.0, alpha))
                error = sum(
                    (actual - (alpha * expected + (1 - alpha) * 255)) ** 2
                    for actual, expected in zip((r, g, b), color)
                )
                if error < best_error:
                    best_error = error
                    best_alpha = alpha
                    best_color = color
            if best_alpha > 0.012:
                target[x, y] = (*best_color, round(best_alpha * 255))
    bbox = out.getbbox()
    if not bbox:
        raise RuntimeError("KIVO SVG rendered empty")
    left, top, right, bottom = bbox
    pad = 4
    return out.crop(
        (max(0, left - pad), max(0, top - pad), min(out.width, right + pad), min(out.height, bottom + pad))
    )


def fit_logo(master: Image.Image, height: int) -> Image.Image:
    width = max(1, round(master.width * height / master.height))
    return master.resize((width, height), Image.Resampling.LANCZOS)


def gradient(size: int) -> Image.Image:
    image = Image.new("RGBA", (size, size))
    pixels = image.load()
    top = (255, 255, 255)
    bottom = (239, 244, 255)
    for y in range(size):
        t = y / max(1, size - 1)
        color = tuple(round(a + (b - a) * t) for a, b in zip(top, bottom))
        for x in range(size):
            pixels[x, y] = (*color, 255)
    return image


def add_soft_glow(image: Image.Image, center: tuple[int, int], radius: int, strength: int = 34) -> None:
    glow = Image.new("RGBA", image.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(glow)
    cx, cy = center
    draw.ellipse((cx - radius, cy - radius, cx + radius, cy + radius), fill=(113, 146, 255, strength))
    glow = glow.filter(ImageFilter.GaussianBlur(radius * 0.42))
    image.alpha_composite(glow)


def place_logo(canvas: Image.Image, logo: Image.Image, center: tuple[int, int], shadow: bool = True) -> None:
    x = round(center[0] - logo.width / 2)
    y = round(center[1] - logo.height / 2)
    if shadow:
        alpha = logo.getchannel("A")
        shadow_alpha = alpha.point(lambda value: round(value * 0.24))
        shadow = Image.new("RGBA", logo.size, (39, 65, 150, 0))
        shadow.putalpha(shadow_alpha)
        layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        layer.alpha_composite(shadow, (x, y + max(2, round(logo.height * 0.055))))
        layer = layer.filter(ImageFilter.GaussianBlur(max(2, round(logo.height * 0.07))))
        canvas.alpha_composite(layer)
    canvas.alpha_composite(logo, (x, y))


def app_icon(master: Image.Image, size: int, ratio: float, shape: str = "square") -> Image.Image:
    canvas = gradient(size)
    add_soft_glow(canvas, (round(size * 0.5), round(size * 0.48)), round(size * 0.36), 26)
    logo = fit_logo(master, round(size * ratio))
    place_logo(canvas, logo, (round(size * 0.5), round(size * 0.5)))

    if shape != "square":
        mask = Image.new("L", (size, size), 0)
        draw = ImageDraw.Draw(mask)
        if shape == "circle":
            draw.ellipse((0, 0, size - 1, size - 1), fill=255)
        else:
            draw.rounded_rectangle((0, 0, size - 1, size - 1), radius=round(size * 0.225), fill=255)
        canvas.putalpha(mask)
    return canvas


def splash(master: Image.Image, width: int, height: int) -> Image.Image:
    canvas = Image.new("RGBA", (width, height), (*SPLASH_BG, 255))
    add_soft_glow(canvas, (width // 2, height // 2), round(min(width, height) * 0.42), 24)
    logo = fit_logo(master, round(min(width, height) * 0.255))
    place_logo(canvas, logo, (width // 2, height // 2))
    return canvas.convert("RGB")


def main() -> None:
    master = render_svg()

    icon_path = IOS / "AppIcon.appiconset" / "AppIcon-512@2x.png"
    app_icon(master, 1024, 0.61).convert("RGB").save(icon_path, optimize=True)

    splash_dir = IOS / "Splash.imageset"
    splash_image = splash(master, 2732, 2732)
    for name in ("splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"):
        splash_image.save(splash_dir / name, optimize=True)

    densities = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
    for density, scale in densities.items():
        directory = ANDROID_RES / f"mipmap-{density}"
        legacy = round(48 * scale)
        app_icon(master, legacy, 0.57, "rounded").save(directory / "ic_launcher.png", optimize=True)
        app_icon(master, legacy, 0.57, "circle").save(directory / "ic_launcher_round.png", optimize=True)

        foreground_size = round(108 * scale)
        foreground = Image.new("RGBA", (foreground_size, foreground_size), (0, 0, 0, 0))
        logo = fit_logo(master, round(44 * scale))
        place_logo(foreground, logo, (foreground_size // 2, foreground_size // 2), shadow=True)
        foreground.save(directory / "ic_launcher_foreground.png", optimize=True)

    color_file = ANDROID_RES / "values" / "ic_launcher_background.xml"
    color_file.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#F7F9FF</color>\n</resources>\n'
    )

    splash_files = [ANDROID_RES / "drawable" / "splash.png"]
    for path in sorted(ANDROID_RES.glob("drawable-*-*/splash.png")):
        splash_files.append(path)
    for path in splash_files:
        with Image.open(path) as current:
            size = current.size
        splash(master, *size).save(path, optimize=True)

    print(f"KIVO 앱 아이콘·스플래시 {1 + 3 + len(densities) * 3 + len(splash_files)}개 파일을 갱신했습니다.")


if __name__ == "__main__":
    main()
