# File Description: Pillow-based Swiss poster lettering, printed hardware faceplates, and packed RGBA texture atlas rasterizer for Cinema films.
# Inputs and outputs: JSON atlas specification on stdin/file -> packed atlas.raw RGBA pixels and atlas.json metadata.
# Used by: backend/cinema/craft/atlas.ts.

import json
import random
import sys
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

# Pillow 9.1 moved resampling constants to Image.Resampling, and Pillow 10 removed Image.LANCZOS.
LANCZOS = Image.Resampling.LANCZOS if hasattr(Image, "Resampling") else Image.LANCZOS


# Loads and caches a TrueType font face at the requested point size and collection index.
@lru_cache(maxsize=64)
def load_font(font_path: str, size: int, index: int = 0) -> ImageFont.FreeTypeFont:
    try:
        return ImageFont.truetype(font_path, size, index=index)
    except OSError:
        return ImageFont.truetype(font_path, size, index=0)


# Renders a tight-tracked white-on-transparent line of lettering with geometric Delta glyph support.
def render_lettering(
    text: str, font_path: str, size: int, font_index: int = 0, tracking: float = -0.026, stroke: int = 0
) -> Image.Image:
    if "\u0394" in text:
        left, right = text.split("\u0394", 1)
        im_left = render_lettering(left.rstrip(), font_path, size, font_index, tracking, stroke) if left else None
        im_right = render_lettering(right, font_path, size, font_index, tracking, stroke)
        h = im_right.height
        start = (im_left.width + int(0.27 * h)) if im_left else 0
        w = int(0.94 * h)
        out = Image.new("RGBA", (start + w + im_right.width, h), (0, 0, 0, 0))
        draw = ImageDraw.Draw(out)
        if im_left:
            out.paste(im_left, (0, 0))
        draw.polygon([(start, h - 1), (start + w // 2, 0), (start + w, h - 1)], fill="white")
        draw.polygon(
            [
                (start + 0.29 * w, 0.805 * h),
                (start + w // 2, 0.335 * h),
                (start + 0.71 * w, 0.805 * h),
            ],
            fill=(0, 0, 0, 0),
        )
        out.paste(im_right, (start + w, 0))
        return out

    face = load_font(font_path, size, font_index)
    est_w = max(size * 2, int(face.getlength(text) * 1.65) + 2 * size)
    im = Image.new("RGBA", (est_w, int(size * 2.1)), (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)
    x = float(size // 4)
    y = float(size * 1.35)
    for ch in text:
        draw.text((x, y), ch, font=face, fill="white", anchor="ls", stroke_width=stroke)
        x += face.getlength(ch) + size * tracking
    bbox = im.getbbox()
    if bbox is None:
        return Image.new("RGBA", (4, 4), (0, 0, 0, 0))
    return im.crop(bbox)


# Fits a rendered line of lettering inside a target rectangle while preserving aspect ratio.
def place_text(
    canvas: Image.Image,
    text: str,
    x: int,
    y: int,
    w: int,
    h: int,
    color: str,
    font_path: str,
    font_index: int = 0,
    tracking: float = -0.026,
    stroke: int = 0,
    align: float = 0.0,
) -> None:
    pt = min(260, max(54, int(h * 1.55)))
    glyph = render_lettering(text, font_path, pt, font_index, tracking, stroke)
    scale = min(w / max(1, glyph.width), h / max(1, glyph.height))
    tw = max(1, round(glyph.width * scale))
    th = max(1, round(glyph.height * scale))
    resized = glyph.resize((tw, th), LANCZOS)
    px = round(x + (w - tw) * align)
    py = round(y + (h - th) * 0.5)
    canvas.paste(color, (px, py, px + tw, py + th), resized)


# Draws a deterministic barcode band for thermal receipts and hardware labels.
def draw_barcode(draw: ImageDraw.ImageDraw, x: int, y: int, w: int, h: int, color: str, seed: int) -> None:
    rng = random.Random(seed)
    cx = x
    end_x = x + w
    while cx < end_x:
        bar_w = rng.choice([3, 3, 4, 6, 9, 12])
        if cx + bar_w > end_x:
            break
        draw.rectangle((cx, y, cx + bar_w, y + h), fill=color)
        cx += bar_w + rng.choice([3, 5, 8])


# Renders a custom printed card item (receipt, cartridge faceplate, stamp, output card, or nameplate).
def render_card(item: dict, fonts: dict) -> Image.Image:
    w = int(item["width"])
    h = int(item["height"])
    bg = item.get("background")
    im = Image.new("RGBA", (w, h), bg if bg else (0, 0, 0, 0))
    draw = ImageDraw.Draw(im)

    for op in item.get("ops", []):
        kind = op["kind"]
        if kind == "rect":
            fill = op.get("fill")
            outline = op.get("outline")
            width = int(op.get("strokeWidth", 1))
            draw.rectangle(
                (op["x"], op["y"], op["x"] + op["w"], op["y"] + op["h"]), fill=fill, outline=outline, width=width
            )
        elif kind == "line":
            draw.line((op["x1"], op["y1"], op["x2"], op["y2"]), fill=op["color"], width=int(op.get("width", 4)))
        elif kind == "polygon":
            pts = [(float(p[0]), float(p[1])) for p in op["points"]]
            draw.polygon(pts, fill=op["fill"])
        elif kind == "barcode":
            draw_barcode(
                draw, int(op["x"]), int(op["y"]), int(op["w"]), int(op["h"]), op["color"], int(op.get("seed", 33))
            )
        elif kind == "text":
            role = op.get("role", "display")
            finfo = fonts[role]
            place_text(
                im,
                op["text"],
                int(op["x"]),
                int(op["y"]),
                int(op["w"]),
                int(op["h"]),
                op["color"],
                finfo["path"],
                int(finfo.get("index", 0)),
                float(op.get("tracking", finfo.get("tracking", -0.026))),
                int(op.get("stroke", finfo.get("stroke", 0))),
                float(op.get("align", 0.0)),
            )
    return im


# Packs rendered RGBA sprites into a non-overlapping shelf-packed texture atlas.
def build_atlas(spec: dict) -> None:
    atlas_w = int(spec["atlasWidth"])
    atlas_h = int(spec["atlasHeight"])
    fonts = spec["fonts"]
    art: dict[str, Image.Image] = {}

    for item in spec.get("texts", []):
        role = item.get("role", "display")
        finfo = fonts[role]
        im = render_lettering(
            item["text"],
            finfo["path"],
            int(item.get("size", 220)),
            int(finfo.get("index", 0)),
            float(item.get("tracking", finfo.get("tracking", -0.02))),
            int(item.get("stroke", finfo.get("stroke", 0))),
        )
        max_w = item.get("maxWidth")
        if max_w and im.width > int(max_w):
            nw = int(max_w)
            nh = max(1, round(nw * im.height / im.width))
            im = im.resize((nw, nh), LANCZOS)
        art[item["key"]] = im

    for card in spec.get("cards", []):
        art[card["key"]] = render_card(card, fonts)

    sheet = Image.new("RGBA", (atlas_w, atlas_h), (0, 0, 0, 0))
    entries: dict[str, dict[str, int]] = {}
    x = 4
    y = 4
    row_h = 0

    for key, im in sorted(art.items(), key=lambda pair: (-pair[1].height, pair[0])):
        if x + im.width + 4 > atlas_w:
            x = 4
            y += row_h + 6
            row_h = 0
        if y + im.height + 4 > atlas_h:
            raise ValueError(f"Atlas overflow ({atlas_w}x{atlas_h}) while packing '{key}' at y={y}")
        sheet.paste(im, (x, y))
        entries[key] = {"x": x, "y": y, "w": im.width, "h": im.height}
        row_h = max(row_h, im.height)
        x += im.width + 6

    with open(spec["rawPath"], "wb") as f:
        f.write(sheet.tobytes())
    meta = {"width": atlas_w, "height": atlas_h, "entries": entries}
    with open(spec["metaPath"], "w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)


# Entry point reading the JSON build specification path from argv[1].
def main() -> None:
    if len(sys.argv) != 2:
        sys.stderr.write("Usage: atlas_rasterizer.py <spec.json>\n")
        sys.exit(2)
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        spec = json.load(f)
    build_atlas(spec)


if __name__ == "__main__":
    main()
