#!/usr/bin/env python3
"""Render the taste GitHub social preview (1280x640 PNG).

Editable source for docs/og-image.png. Re-run after changing copy or colours:
    python3 docs/og-image/render.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H = 1280, 640
OUT = Path(__file__).resolve().parent.parent / "og-image.png"
ROOT = Path(__file__).resolve().parents[2]
MONO = "/System/Library/Fonts/SFNSMono.ttf"
SANS = "/System/Library/Fonts/SFNS.ttf"
SERIF = "/System/Library/Fonts/NewYork.ttf"
COND = "/System/Library/Fonts/Supplemental/DIN Condensed Bold.ttf"
DIN = "/System/Library/Fonts/Supplemental/DIN Alternate Bold.ttf"
EMOJI = "/System/Library/Fonts/Apple Color Emoji.ttc"


def font(size, weight="Regular", path=MONO):
    f = ImageFont.truetype(path, size)
    if weight:
        try:
            f.set_variation_by_name(weight)
        except Exception:
            pass
    return f


def tint(c):
    c = c.lstrip("#")
    return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))


def tw(d, s, f):
    return d.textlength(s, font=f)


def rr(d, box, r, fill=None, outline=None, width=1):
    d.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)


def wrap(d, text, f, maxw):
    words, lines, cur = text.split(), [], ""
    for w in words:
        trial = (cur + " " + w).strip()
        if tw(d, trial, f) <= maxw or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def paste_rgba(img, path, box, mode="fit", radius=0):
    im = Image.open(path).convert("RGBA")
    bx1, by1, bx2, by2 = box
    bw, bh = bx2 - bx1, by2 - by1
    if mode == "stretch":
        im = im.resize((bw, bh), Image.LANCZOS)
    else:
        s = min(bw / im.width, bh / im.height)
        im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
        bx1 += (bw - im.width) // 2
        by1 += (bh - im.height) // 2
    if radius:
        mask = Image.new("L", im.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, im.width - 1, im.height - 1), radius=radius, fill=255)
        im.putalpha(mask)
    img.paste(im, (int(bx1), int(by1)), im)
    return (int(bx1), int(by1), int(bx1 + im.width), int(by1 + im.height))


def save(img):
    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT, "PNG", optimize=True)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes, {W}x{H})")

def main():
    BG, PANEL, LINE, INK, DIM = "#17130F", "#211C16", "#3A3128", "#F1E8D8", "#9C8F7C"
    GREEN, RED, GOLD, PAPER, PAPER_INK = "#7BD389", "#E4705E", "#E0B15C", "#F4ECDD", "#221D17"
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    d.text((64, 42), "taste", font=font(88, "Heavy"), fill=INK)
    d.text((66, 138), "Learned coding preferences, captured from real signals.", font=font(31, "Medium", SERIF), fill="#CFC2AF")
    d.text((1216, 62), "CAPTURE  \u2192  DISTILL  \u2192  INJECT  \u2192  SHARE", font=font(18, "Medium"), fill=DIM, anchor="ra")

    # ---- left: your revision -------------------------------------------
    x1, y1, x2, y2 = 64, 212, 566, 590
    rr(d, (x1, y1, x2, y2), 16, fill=PANEL, outline=LINE, width=2)
    d.text((x1 + 28, y1 + 24), "parser.ts", font=font(24, "Bold"), fill=INK)
    d.text((x1 + 164, y1 + 27), "\u00b7 revision", font=font(21), fill=DIM)
    d.text((x2 - 28, y1 + 27), "you rewrote the agent", font=font(18), fill=GOLD, anchor="ra")

    diffs = [
        ("-", "  // Parse the input string into tokens", RED, "#321D19"),
        ("-", "  if (input) {", RED, "#321D19"),
        ("+", "  if (!input) return [];", GREEN, "#1B2C20"),
    ]
    y = y1 + 86
    for sign, text, col, bgcol in diffs:
        rr(d, (x1 + 22, y - 8, x2 - 22, y + 36), 6, fill=bgcol)
        d.text((x1 + 34, y), sign, font=font(21, "Bold"), fill=col)
        d.text((x1 + 56, y), text, font=font(18, "Medium"), fill="#E9DFCF")
        y += 54
    d.text((x1 + 28, y + 26), "two signals in one edit:", font=font(21, "Medium", SANS), fill="#CFC2AF")
    d.text((x1 + 28, y + 60), "no restating comments  \u00b7  guard clauses", font=font(20, "Medium"), fill=GOLD)

    # arrow
    d.line((582, 400, 652, 400), fill=GOLD, width=4)
    d.polygon([(664, 400), (645, 388), (645, 412)], fill=GOLD)
    d.text((614, 370), "distill", font=font(18, "Medium"), fill=GOLD, anchor="mm")

    # ---- right: earned taste.md rule -----------------------------------
    rx1, ry1, rx2, ry2 = 676, 212, 1216, 590
    rr(d, (rx1, ry1, rx2, ry2), 16, fill=PAPER, outline="#D8CBB5", width=2)
    d.text((rx1 + 32, ry1 + 24), "taste.md", font=font(23, "Bold"), fill=PAPER_INK)
    d.text((rx2 - 32, ry1 + 27), "earned rule", font=font(19, "Medium"), fill="#4C7A55", anchor="ra")

    rule_f = font(31, "Bold", SERIF)
    y = ry1 + 76
    for line in ("Put tests next to the source file,", "not in a top-level tests/ dir"):
        d.text((rx1 + 32, y), line, font=rule_f, fill=PAPER_INK)
        y += 40
    d.text((rx1 + 32, y + 8), "<!-- taste {\"confirms\":4,\"contradicts\":0,", font=font(17), fill="#8B7C68")
    d.text((rx1 + 32, y + 32), "     \"sources\":[\"edit\",\"stated\"]} -->", font=font(17), fill="#8B7C68")

    # confidence meter
    by = ry2 - 96
    conf, floor = 0.67, 0.65
    d.text((rx1 + 32, by - 34), "confidence  0.67", font=font(20, "Bold"), fill=PAPER_INK)
    d.text((rx2 - 32, by - 32), "inject floor  0.65", font=font(19, "Medium"), fill="#6F6252", anchor="ra")
    bx1, bx2 = rx1 + 32, rx2 - 32
    bw = bx2 - bx1
    rr(d, (bx1, by, bx2, by + 18), 9, fill="#E4D9C6")
    rr(d, (bx1, by, bx1 + round(bw * conf), by + 18), 9, fill="#4F9B64")
    fx = bx1 + round(bw * floor)
    d.line((fx, by - 7, fx, by + 25), fill=PAPER_INK, width=3)
    d.text((rx1 + 32, ry2 - 48), "only rules above the floor enter the model\u2019s context", font=font(18, "Medium", SANS), fill="#6F6252")
    save(img)


if __name__ == "__main__":
    main()
