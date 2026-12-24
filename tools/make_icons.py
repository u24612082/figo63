"""Draw the home-screen icon and the launch screens from SVG, using macOS's sips."""
import math
import os
import subprocess
import tempfile

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app")
WHITE, RED = "#f2f4f5", "#e3261b"


def at(deg, r):
    a = math.radians(deg)
    return f"{math.sin(a) * r:.2f} {-math.cos(a) * r:.2f}"


def rev(rpm):
    return -138 + rpm / 8000 * 274


def dial():
    """A plain rev counter, 400 units wide and centred on 0, 0."""
    s = ('<circle r="194" fill="#0c0d0f" stroke="#8d949b" stroke-width="6"/>'
         f'<circle r="164" fill="none" stroke="{WHITE}" stroke-width="13"/>'
         f'<path d="M{at(rev(7200), 143)}A143 143 0 0 1 {at(rev(8000), 143)}" fill="none" stroke="{RED}" stroke-width="30"/>'
         f'<circle r="78" fill="none" stroke="{RED}" stroke-width="3"/>')
    for r in range(0, 8001, 500):
        big = r % 1000 == 0
        s += f'<path d="M{at(rev(r), 160)}L{at(rev(r), 118 if big else 138)}" stroke="{WHITE}" stroke-width="{11 if big else 5}"/>'
    s += f'<g transform="rotate({rev(6300):.1f})"><path d="M-8 34L-4 -148H4L8 34Z" fill="#ff3b28"/></g>'
    return s + '<circle r="27" fill="#22262a" stroke="#4a5057" stroke-width="3"/>'


def draw(name, w, h, size):
    k = size / 400
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
           f'<rect width="{w}" height="{h}" fill="#08090a"/><g transform="translate({w / 2} {h / 2}) scale({k})">{dial()}</g></svg>')
    with tempfile.TemporaryDirectory() as d:
        src = os.path.join(d, "a.svg")
        with open(src, "w") as f:
            f.write(svg)
        subprocess.run(["sips", "-s", "format", "png", src, "--out", os.path.join(APP, name)], check=True, capture_output=True)


for n in (180, 512):
    draw(f"icon-{n}.png", n, n, n * .94)
# Launch screens for the iPhone 16 Pro, upright and sideways.
draw("splash-1206x2622.png", 1206, 2622, 620)
draw("splash-2622x1206.png", 2622, 1206, 620)
