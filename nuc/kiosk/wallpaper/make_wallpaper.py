#!/usr/bin/env python3
"""Original Purdue NROTC (Navy & Marine Corps) wallpaper for the World Monitor wall.

All artwork is drawn here from basic shapes: a fouled anchor, crossed sabres,
a compass rose and a rope ring. No official university, Navy or Marine Corps
insignia is used. Colors follow Purdue's published palette (Boilermaker Gold
#CFB991, black, Steel #555960, Dust #EBD99F).
"""
import math
import sys
from PIL import ImageFont

W, H = 3840, 2160
CX, CY = W / 2, H / 2 - 70
GOLD, DUST, RUSH, STEEL, BLACK = "#CFB991", "#EBD99F", "#DAAA00", "#555960", "#000000"
ARCHIVO = "/usr/share/fonts/truetype/google-fonts/ofl/archivoblack/ArchivoBlack-Regular.ttf"

out = []
add = out.append


def arc_text(text, radius, size, top=True, spacing=0.0, fill=GOLD, family="Archivo Black"):
    """Lay text along a circle one glyph at a time (no textPath needed)."""
    font = ImageFont.truetype(ARCHIVO, size)
    widths = [font.getlength(c) + spacing * size for c in text]
    total = sum(widths) - spacing * size
    # angle (radians) each glyph advance subtends on the circle
    angles = [w / radius for w in widths]
    span = total / radius
    a = -span / 2
    for ch, w, da in zip(text, widths, angles):
        mid = a + (w - spacing * size) / 2 / radius
        deg = math.degrees(mid)
        if top:
            tf = f"translate({CX:.1f},{CY:.1f}) rotate({deg:.3f}) translate(0,{-radius:.1f})"
        else:
            tf = f"translate({CX:.1f},{CY:.1f}) rotate({-deg:.3f}) translate(0,{radius:.1f})"
        if ch != " ":
            add(f'<text transform="{tf}" text-anchor="middle" font-family="{family}" '
                f'font-size="{size}" fill="{fill}">{ch}</text>')
        a += da


def star(cx, cy, r, fill=GOLD, rot=-90):
    pts = []
    for i in range(10):
        rr = r if i % 2 == 0 else r * 0.42
        t = math.radians(rot + i * 36)
        pts.append(f"{cx + rr * math.cos(t):.1f},{cy + rr * math.sin(t):.1f}")
    add(f'<polygon points="{" ".join(pts)}" fill="{fill}"/>')


add(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
add(f'''<defs>
  <radialGradient id="bg" cx="50%" cy="46%" r="75%">
    <stop offset="0" stop-color="#1b1b1f"/><stop offset="0.55" stop-color="#0b0b0d"/><stop offset="1" stop-color="#000"/>
  </radialGradient>
  <radialGradient id="disc" cx="50%" cy="40%" r="60%">
    <stop offset="0" stop-color="#16181d"/><stop offset="1" stop-color="#050506"/>
  </radialGradient>
  <linearGradient id="gold" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="{DUST}"/><stop offset="0.5" stop-color="{GOLD}"/><stop offset="1" stop-color="#9c8558"/>
  </linearGradient>
  <linearGradient id="blade" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#e9ebee"/><stop offset="0.5" stop-color="#a7abb2"/><stop offset="1" stop-color="#6f737a"/>
  </linearGradient>
  <filter id="glow" x="-20%" y="-20%" width="140%" height="140%">
    <feGaussianBlur stdDeviation="18" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
  </filter>
</defs>''')
add(f'<rect width="{W}" height="{H}" fill="url(#bg)"/>')

# Faint graticule: a nod to the globe the wall watches.
add(f'<g fill="none" stroke="{GOLD}" stroke-opacity="0.07" stroke-width="2">')
R = 980
add(f'<circle cx="{CX}" cy="{CY}" r="{R}"/>')
for k in range(1, 6):
    add(f'<ellipse cx="{CX}" cy="{CY}" rx="{R * math.cos(math.radians(k * 15)):.1f}" ry="{R}"/>')
for lat in (-60, -40, -20, 0, 20, 40, 60):
    y = CY + R * math.sin(math.radians(lat))
    hw = R * math.cos(math.radians(lat))
    add(f'<line x1="{CX - hw:.1f}" y1="{y:.1f}" x2="{CX + hw:.1f}" y2="{y:.1f}"/>')
add('</g>')

# Rings
add(f'<circle cx="{CX}" cy="{CY}" r="640" fill="#000" stroke="url(#gold)" stroke-width="12"/>')
add(f'<circle cx="{CX}" cy="{CY}" r="400" fill="url(#disc)" stroke="url(#gold)" stroke-width="8"/>')
add(f'<circle cx="{CX}" cy="{CY}" r="548" fill="none" stroke="{GOLD}" stroke-opacity="0.55" stroke-width="3"/>')
# Rope ring: short slanted strokes between r=560 and r=620
rope = []
n = 180
for i in range(n):
    t = 2 * math.pi * i / n
    t2 = t + 2 * math.pi / n * 1.6
    r1, r2 = 566, 616
    x1, y1 = CX + r1 * math.cos(t), CY + r1 * math.sin(t)
    x2, y2 = CX + r2 * math.cos(t2), CY + r2 * math.sin(t2)
    rope.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}"/>')
add(f'<g stroke="url(#gold)" stroke-width="9" stroke-linecap="round">{"".join(rope)}</g>')

# Band text and stars
arc_text("PURDUE UNIVERSITY", 448, 84, top=True, spacing=0.10)
arc_text("NAVAL ROTC", 512, 70, top=False, spacing=0.22)
for side in (-1, 1):
    a = math.radians(90 - side * 61)
    star(CX + 476 * math.cos(a), CY + 476 * math.sin(a) - 4, 26)
    a = math.radians(90 - side * 74)
    star(CX + 476 * math.cos(a), CY + 476 * math.sin(a) - 2, 16, fill=DUST)
for side in (-1, 1):
    star(CX + side * 474, CY, 30)

# Compass rose behind everything in the disc
add(f'<g transform="translate({CX},{CY})" opacity="0.55">')
for k in range(8):
    L = 380 if k % 2 == 0 else 250
    w = 44 if k % 2 == 0 else 30
    ang = k * 45
    add(f'<g transform="rotate({ang})">'
        f'<polygon points="0,{-L} {w},0 0,0" fill="{GOLD}"/>'
        f'<polygon points="0,{-L} {-w},0 0,0" fill="#6b5f45"/></g>')
add('</g>')


def sabre(rot):
    add(f'<g transform="translate({CX},{CY}) rotate({rot})">')
    add('<path d="M -2 -372 Q 22 -120 14 228 L -12 228 Q -6 -120 -2 -372 Z" fill="url(#blade)"/>')
    add(f'<path d="M -46 228 Q 0 250 46 228 L 46 244 Q 0 268 -46 244 Z" fill="url(#gold)"/>')
    add(f'<rect x="-13" y="252" width="26" height="78" rx="9" fill="#111"/>')
    for yy in range(260, 330, 12):
        add(f'<line x1="-13" y1="{yy}" x2="13" y2="{yy + 7}" stroke="{GOLD}" stroke-width="4"/>')
    add(f'<circle cx="0" cy="342" r="17" fill="url(#gold)"/>')
    add('</g>')


sabre(-38)
sabre(38)

# Fouled anchor
add(f'<g transform="translate({CX},{CY})" filter="url(#glow)">')
g = 'url(#gold)'
add(f'<circle cx="0" cy="-258" r="30" fill="none" stroke="{g}" stroke-width="15"/>')
add(f'<path d="M -16 -226 L 16 -226 L 20 236 L -20 236 Z" fill="{g}"/>')
add(f'<rect x="-168" y="-206" width="336" height="26" rx="13" fill="{g}"/>')
add(f'<circle cx="-176" cy="-193" r="19" fill="{g}"/><circle cx="176" cy="-193" r="19" fill="{g}"/>')
add(f'<path d="M -205 112 Q -190 262 0 272 Q 190 262 205 112" fill="none" stroke="{g}" stroke-width="30" stroke-linecap="round"/>')
for s in (-1, 1):
    add(f'<polygon points="{s*205},52 {s*258},146 {s*205},126 {s*160},150" fill="{g}"/>')
add(f'<circle cx="0" cy="262" r="26" fill="{g}"/>')
# Rope: one loose drape from the ring, over the stock, once around the shank
# and off past a fluke (a classic fouled anchor, not a tight S-curve).
rope_path = ("M 26 -252 C 100 -262 158 -236 160 -194 C 162 -130 70 -70 0 -10 "
             "C -70 50 -150 70 -178 128 C -196 166 -186 196 -160 206")
add(f'<path d="{rope_path}" fill="none" stroke="#3d3422" stroke-width="22" stroke-linecap="round"/>')
add(f'<path d="{rope_path}" fill="none" stroke="#b39b6a" stroke-width="15" stroke-linecap="round"/>')
add(f'<path d="{rope_path}" fill="none" stroke="{DUST}" stroke-width="15" stroke-linecap="butt" stroke-dasharray="6 10"/>')
add('</g>')

# Caption: NAVY ★ MARINES over WORLD MONITOR. Widths are measured so the
# group sits on the emblem's centre line (SVG letter-spacing also trails the
# last glyph, which shifts text-anchor="middle" text off centre).
MONTSERRAT = "/usr/share/fonts/truetype/google-fonts/ofl/montserrat/Montserrat[wght].ttf"
INTER_LIGHT = "/usr/share/fonts/opentype/inter/Inter-Light.otf"


def spaced_width(path, size, text, spacing, weight=None):
    f = ImageFont.truetype(path, size)
    if weight is not None:
        f.set_variation_by_axes([weight])
    return sum(f.getlength(c) for c in text) + spacing * (len(text) - 1)


cap_size, cap_sp, gap, star_r = 62, 24, 60, 22
y1 = CY + 790
w_navy = spaced_width(MONTSERRAT, cap_size, "NAVY", cap_sp, 600)
w_mar = spaced_width(MONTSERRAT, cap_size, "MARINES", cap_sp, 600)
total = w_navy + gap + 2 * star_r + gap + w_mar
x0 = CX - total / 2
add(f'<text x="{x0:.1f}" y="{y1}" font-family="Montserrat" font-weight="600" '
    f'font-size="{cap_size}" letter-spacing="{cap_sp}" fill="{GOLD}">NAVY</text>')
star(x0 + w_navy + gap + star_r, y1 - cap_size * 0.36, star_r)
add(f'<text x="{x0 + w_navy + gap + 2 * star_r + gap:.1f}" y="{y1}" font-family="Montserrat" font-weight="600" '
    f'font-size="{cap_size}" letter-spacing="{cap_sp}" fill="{GOLD}">MARINES</text>')

wm_size, wm_sp = 34, 20
w_wm = spaced_width(INTER_LIGHT, wm_size, "WORLD MONITOR", wm_sp)
add(f'<text x="{CX - w_wm / 2:.1f}" y="{CY + 870}" font-family="Inter" font-weight="300" '
    f'font-size="{wm_size}" letter-spacing="{wm_sp}" fill="#80838a">WORLD MONITOR</text>')
add('</svg>')

open(sys.argv[1] if len(sys.argv) > 1 else "wallpaper.svg", "w").write("\n".join(out))
