#!/usr/bin/env python3
"""
Generate Cohort cross-platform desktop & web icon assets from flat vector SVGs.

Outputs:
  Windows:
    - workspace/frontend/src-tauri/icons/icon.ico          (32-bit RGBA PNG-in-ICO, 16..256px, optical small-size tuning)
    - workspace/frontend/src-tauri/icons/tray-icon.png     (32x32 RGBA high-contrast flat icon for dark/light taskbar)
  macOS:
    - workspace/frontend/src-tauri/icons/icon.icns         (Apple HIG 824/1024 squircle via iconutil)
    - workspace/frontend/src-tauri/icons/tray-iconTemplate.png     (22x22 monochrome alpha template)
    - workspace/frontend/src-tauri/icons/tray-iconTemplate@2x.png  (44x44 monochrome alpha template)
  Linux / Tauri shared:
    - workspace/frontend/src-tauri/icons/icon.png          (512x512 RGBA transparent rounded hexagon)
    - workspace/frontend/src-tauri/icons/32x32.png
    - workspace/frontend/src-tauri/icons/64x64.png
    - workspace/frontend/src-tauri/icons/128x128.png
    - workspace/frontend/src-tauri/icons/128x128@2x.png
  Web / In-App:
    - workspace/frontend/public/logo-color.png             (256x256 RGBA light-mode brand mark)
    - workspace/frontend/public/logo-color-dark.png        (256x256 RGBA dark-mode brand mark)
    - workspace/frontend/public/favicon-32x32.png          (32x32 RGBA)
    - workspace/frontend/public/favicon.ico                (16/32/48 RGBA)

Requirements:
  - Python 3 with Pillow (PIL)
  - Google Chrome (headless SVG rasterizer with transparent background support)
  - macOS `iconutil` (for building .icns)
"""

from __future__ import annotations

import base64
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
TAURI_ICONS = REPO_ROOT / "workspace" / "frontend" / "src-tauri" / "icons"
PUBLIC_DIR = REPO_ROOT / "workspace" / "frontend" / "public"

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    shutil.which("google-chrome") or "",
    shutil.which("chromium") or "",
]

# Rounded upright hexagon path on a 512x512 grid (transparent background, non-square)
HEX_PATH_LARGE = (
    "M 224 38 Q 256 20, 288 38 "
    "L 436 123 Q 468 142, 468 179 "
    "L 468 333 Q 468 370, 436 389 "
    "L 288 474 Q 256 492, 224 474 "
    "L 76 389 Q 44 370, 44 333 "
    "L 44 179 Q 44 142, 76 123 Z"
)

# Slightly fuller hex for <= 32px optical clarity
HEX_PATH_SMALL = (
    "M 222 26 Q 256 8, 290 26 "
    "L 448 118 Q 480 136, 480 174 "
    "L 480 338 Q 480 376, 448 394 "
    "L 290 486 Q 256 504, 222 486 "
    "L 64 394 Q 32 376, 32 338 "
    "L 32 174 Q 32 136, 64 118 Z"
)


def svg_cohort_flat(
    *,
    hex_fill: str = "#0F766E",
    top_node: str = "#FFFFFF",
    sub_node: str = "#5EEAD4",
    line_color: str = "#FFFFFF",
    small_optical: bool = False,
    outer_ring: str | None = None,
) -> str:
    hex_d = HEX_PATH_SMALL if small_optical else HEX_PATH_LARGE
    stroke_w = 28 if small_optical else 20
    top_r = 52 if small_optical else 45
    sub_r = 46 if small_optical else 39
    top_y = 166 if small_optical else 174
    sub_y = 320 if small_optical else 314
    sub_dx = 86 if small_optical else 82
    ring_attr = f' stroke="{outer_ring}" stroke-width="14"' if outer_ring else ""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <path d="{hex_d}" fill="{hex_fill}"{ring_attr}/>
  <path d="M 256 {top_y} L {256 - sub_dx} {sub_y} L {256 + sub_dx} {sub_y} Z"
        fill="none" stroke="{line_color}" stroke-width="{stroke_w}" stroke-linejoin="round"/>
  <circle cx="256" cy="{top_y}" r="{top_r}" fill="{top_node}"/>
  <circle cx="{256 - sub_dx}" cy="{sub_y}" r="{sub_r}" fill="{sub_node}"/>
  <circle cx="{256 + sub_dx}" cy="{sub_y}" r="{sub_r}" fill="{sub_node}"/>
</svg>"""


def svg_cohort_macos() -> str:
    """Apple HIG macOS Dock icon: 824/1024 squircle centered on 1024x1024 transparent canvas."""
    # On a 512x512 viewBox: 412x412 squircle at (50, 50) with rx=94 (~10% transparent margin).
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <filter id="mac-dock-shadow" x="-12%" y="-10%" width="124%" height="128%">
      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#0F172A" flood-opacity="0.18"/>
    </filter>
  </defs>
  <rect x="50" y="50" width="412" height="412" rx="94"
        fill="#FAF8F5" stroke="#E5E1DA" stroke-width="2"
        filter="url(#mac-dock-shadow)"/>
  <g transform="translate(88, 88) scale(0.65625)">
    <path d="{HEX_PATH_LARGE}" fill="#0F766E"/>
    <path d="M 256 174 L 174 314 L 338 314 Z"
          fill="none" stroke="#FFFFFF" stroke-width="20" stroke-linejoin="round"/>
    <circle cx="256" cy="174" r="45" fill="#FFFFFF"/>
    <circle cx="174" cy="314" r="39" fill="#5EEAD4"/>
    <circle cx="338" cy="314" r="39" fill="#5EEAD4"/>
  </g>
</svg>"""


def svg_cohort_tray_macos_template() -> str:
    """Monochrome black-and-alpha silhouette for macOS menu bar (auto-inverted by macOS)."""
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <mask id="triad-cutout">
      <rect width="512" height="512" fill="white"/>
      <path d="M 256 164 L 166 322 L 346 322 Z"
            fill="none" stroke="black" stroke-width="32" stroke-linejoin="round"/>
      <circle cx="256" cy="164" r="56" fill="black"/>
      <circle cx="166" cy="322" r="50" fill="black"/>
      <circle cx="346" cy="322" r="50" fill="black"/>
    </mask>
  </defs>
  <path d="{HEX_PATH_SMALL}" fill="#000000" mask="url(#triad-cutout)"/>
</svg>"""


def find_chrome() -> str:
    for candidate in CHROME_CANDIDATES:
        if candidate and Path(candidate).exists():
            return candidate
    raise RuntimeError("Google Chrome / Chromium not found; required for transparent SVG rendering.")


def render_svg_png(chrome: str, svg_text: str, out_png: Path, size: int, tmpdir: Path) -> None:
    """Render an SVG to a crisp RGBA PNG with transparent background via Headless Chrome."""
    svg_b64 = base64.b64encode(svg_text.encode("utf-8")).decode("ascii")
    html = f"""<!doctype html>
<html>
<head><meta charset="utf-8"/>
<style>
  html, body {{ margin: 0; padding: 0; width: {size}px; height: {size}px; background: transparent; overflow: hidden; }}
  img {{ width: {size}px; height: {size}px; display: block; }}
</style>
</head>
<body><img src="data:image/svg+xml;base64,{svg_b64}"/></body>
</html>"""
    html_file = tmpdir / f"{out_png.stem}_{size}.html"
    html_file.write_text(html, encoding="utf-8")
    subprocess.run(
        [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--default-background-color=00000000",
            "--force-device-scale-factor=1",
            f"--window-size={size},{size}",
            f"--screenshot={out_png}",
            f"file://{html_file}",
        ],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    # Verify exact dimensions & RGBA mode
    with Image.open(out_png) as im:
        rgba = im.convert("RGBA")
        if rgba.size != (size, size):
            rgba = rgba.resize((size, size), Image.Resampling.LANCZOS)
        rgba.save(out_png, format="PNG")


def write_png_ico(out_ico: Path, frames: list[tuple[int, bytes]]) -> None:
    """
    Pack 32-bit RGBA PNG images directly into a standard Windows .ico container.
    Modern Windows (Vista through Windows 11) natively decodes PNG-in-ICO frames
    with full 8-bit alpha transparency at every size (16..256px).
    """
    count = len(frames)
    header = struct.pack("<HHH", 0, 1, count)  # reserved=0, type=1 (ICO), count
    offset = 6 + 16 * count
    entries = []
    payloads = []
    for size, png_bytes in frames:
        dim = 0 if size >= 256 else size
        entry = struct.pack(
            "<BBBBHHII",
            dim,            # width (0 means 256)
            dim,            # height (0 means 256)
            0,              # color palette count
            0,              # reserved
            1,              # color planes
            32,             # bits per pixel (RGBA)
            len(png_bytes), # image data size
            offset,         # offset from start of file
        )
        entries.append(entry)
        payloads.append(png_bytes)
        offset += len(png_bytes)
    out_ico.write_bytes(header + b"".join(entries) + b"".join(payloads))


def build_all() -> None:
    chrome = find_chrome()
    TAURI_ICONS.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    svg_win_large = svg_cohort_flat(small_optical=False)
    svg_win_small = svg_cohort_flat(small_optical=True)
    svg_mac = svg_cohort_macos()
    svg_tray_win = svg_cohort_flat(
        hex_fill="#0D9488",
        top_node="#FFFFFF",
        sub_node="#CCFBF1",
        line_color="#FFFFFF",
        small_optical=True,
    )
    svg_tray_mac = svg_cohort_tray_macos_template()
    svg_logo_light = svg_cohort_flat(
        hex_fill="#0F766E",
        top_node="#FFFFFF",
        sub_node="#5EEAD4",
        line_color="#FFFFFF",
        small_optical=False,
    )
    svg_logo_dark = svg_cohort_flat(
        hex_fill="#14B8A6",
        top_node="#FFFFFF",
        sub_node="#CCFBF1",
        line_color="#FFFFFF",
        small_optical=False,
    )

    with tempfile.TemporaryDirectory(prefix="cohort-icons-") as tmp:
        tmpdir = Path(tmp)

        # 1. Windows icon.ico (32-bit RGBA PNG-in-ICO, 16..256px)
        ico_sizes = [16, 24, 32, 48, 64, 128, 256]
        ico_frames: list[tuple[int, bytes]] = []
        for s in ico_sizes:
            p = tmpdir / f"win_{s}.png"
            render_svg_png(chrome, svg_win_small if s <= 32 else svg_win_large, p, s, tmpdir)
            ico_frames.append((s, p.read_bytes()))
        write_png_ico(TAURI_ICONS / "icon.ico", ico_frames)

        # 2. Shared / Linux PNG icons (transparent rounded hexagon, never opaque square)
        for fname, size in [
            ("32x32.png", 32),
            ("64x64.png", 64),
            ("128x128.png", 128),
            ("128x128@2x.png", 256),
            ("icon.png", 512),
        ]:
            render_svg_png(
                chrome,
                svg_win_small if size <= 32 else svg_win_large,
                TAURI_ICONS / fname,
                size,
                tmpdir,
            )

        # 3. macOS icon.icns via iconutil (Apple HIG squircle)
        iconset = tmpdir / "Cohort.iconset"
        iconset.mkdir()
        mac_master = tmpdir / "mac_1024.png"
        render_svg_png(chrome, svg_mac, mac_master, 1024, tmpdir)
        with Image.open(mac_master) as master_im:
            mac_specs = [
                ("icon_16x16.png", 16),
                ("icon_16x16@2x.png", 32),
                ("icon_32x32.png", 32),
                ("icon_32x32@2x.png", 64),
                ("icon_128x128.png", 128),
                ("icon_128x128@2x.png", 256),
                ("icon_256x256.png", 256),
                ("icon_256x256@2x.png", 512),
                ("icon_512x512.png", 512),
                ("icon_512x512@2x.png", 1024),
            ]
            for name, s in mac_specs:
                resized = master_im if s == 1024 else master_im.resize((s, s), Image.Resampling.LANCZOS)
                resized.save(iconset / name, format="PNG")
        subprocess.run(
            ["iconutil", "-c", "icns", str(iconset), "-o", str(TAURI_ICONS / "icon.icns")],
            check=True,
        )

        # 4. System Tray Icons (Windows colored high-contrast + macOS monochrome template)
        render_svg_png(chrome, svg_tray_win, TAURI_ICONS / "tray-icon.png", 32, tmpdir)
        render_svg_png(chrome, svg_tray_mac, TAURI_ICONS / "tray-iconTemplate.png", 22, tmpdir)
        render_svg_png(chrome, svg_tray_mac, TAURI_ICONS / "tray-iconTemplate@2x.png", 44, tmpdir)

        # 5. Web & In-App Public Brand Assets
        render_svg_png(chrome, svg_logo_light, PUBLIC_DIR / "logo-color.png", 256, tmpdir)
        render_svg_png(chrome, svg_logo_dark, PUBLIC_DIR / "logo-color-dark.png", 256, tmpdir)
        render_svg_png(chrome, svg_win_small, PUBLIC_DIR / "favicon-32x32.png", 32, tmpdir)
        fav_frames = [(s, b) for s, b in ico_frames if s in (16, 32, 48)]
        write_png_ico(PUBLIC_DIR / "favicon.ico", fav_frames)

    print("Generated all Cohort icons successfully.")


if __name__ == "__main__":
    build_all()
