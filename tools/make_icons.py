"""Draw the home-screen icons: a red needle on a dark dial."""
import os
import subprocess

import numpy as np

APP = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "app")


def draw(n):
    s = 3 * n
    y, x = (np.mgrid[0:s, 0:s] + .5) / s * 2 - 1
    r, a = np.hypot(x, y), np.degrees(np.arctan2(x, -y))
    img = np.empty((s, s, 3)); img[:] = (11, 12, 14)
    img[r < .8] = (20, 22, 26)
    img[(r > .72) & (r < .8) & (np.abs(a) < 130)] = (238, 240, 242)
    img[(r > .72) & (r < .8) & (a > 85) & (a < 130)] = (255, 59, 40)
    for t in np.arange(-130, 131, 32.5):
        d = np.abs((a - t + 180) % 360 - 180)
        img[(r > .56) & (r < .74) & (d * r < 1.6)] = (238, 240, 242)
    t = np.radians(62)
    along, across = x * np.sin(t) - y * np.cos(t), x * np.cos(t) + y * np.sin(t)
    img[(along > -.14) & (along < .66) & (np.abs(across) < .055 - .04 * np.clip(along, 0, 1))] = (255, 59, 40)
    img[r < .12] = (42, 46, 53)
    return img.reshape(n, 3, n, 3, 3).mean(axis=(1, 3)).round().astype(np.uint8)


for n in (180, 512):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{n}x{n}",
                    "-i", "-", "-frames:v", "1", os.path.join(APP, f"icon-{n}.png")], input=draw(n).tobytes(), check=True)
