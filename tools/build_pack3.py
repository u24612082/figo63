"""Build build/huracan.pack and build/f488.pack from the Lamborghini and Ferrari recordings.

Every loop is the car's own audio: nothing is layered in from another engine. A rev band
with too little clean audio is left out, and the app pitches the neighbouring loop instead.

usage: build_pack3.py [--check]
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

import build_pack as v1
import build_pack2 as v2
import enginekit as ek
import orders as od

SR = 48000
H10, H12 = "huracan/t10_ext_bys.wav", "huracan/t12_start_idle_blips.wav"
F9 = "ferrari/t9_exhaust_steady.wav"
# Harmonics each engine is strong in, their weights, and the rev range to search.
V10 = ([2.5, 5, 7.5, 10, 12.5, 15], [.8, 1.5, .8, 1, .4, .5], 700, 8600)
# The 488 take never passes about 3,900 rpm. A wider search jumps to double the real speed.
V8 = ([2, 4, 6, 8, 10, 12], [1, 1.5, .6, .9, .3, .5], 800, 4300)

CARS = {
    "huracan": {
        "name": "Lamborghini Huracan LP610-4 (5.2 V10), 2014", "idle": 800, "engine": V10,
        # (file, start s, end s): the stretches to search for each kind of loop
        "on": [(H12, 3.6, 45), (H10, 0, 14), (H10, 122.5, 135.5)],
        "off": [(H12, 3.6, 47), (H10, 10, 17), (H10, 73, 90)],
        "idle_from": [(H12, 14, 22.5), (H12, 45, 48.8)], "idle_rpm": (800, .05),
        "rpm": {"on": (1300, 1700, 2100, 2600, 3100, 3700, 4400, 5200, 6000, 6700),
                "off": (1300, 1700, 2100, 2600, 3200, 3900, 4700, 5600)},
        "start": (H12, 3.3, 6.6), "stop": (H12, 48.6, 51.0),
    },
    "f488": {
        "name": "Ferrari 488 GTB (3.9 twin-turbo V8), 2016", "idle": 1000, "engine": V8,
        "on": [(F9, 0, 141)], "off": [(F9, 0, 141)],
        # The take never settles to idle: use its lowest revs, played a little slower.
        "idle_from": [(F9, 0, 1.4), (F9, 46.8, 48.8), (F9, 82.6, 84.2), (F9, 132.6, 134)], "idle_rpm": (1200, .12),
        "rpm": {"on": (1300, 1600, 2000, 2400, 2900, 3400, 3750),
                "off": (1300, 1600, 2000, 2500, 3100, 3650)},
        # No starter or shut-off was recorded: the start is a short real rise in revs.
        "start": (F9, 89.0, 91.4), "stop": None,
    },
}


def track(job):
    """Engine speed through a whole take."""
    name, (orders, weights, lo, hi) = job
    x = ek.load(os.path.join(v1.SRC, name), sr=SR, mono=False)[:, 0]
    y = ek.load(os.path.join(v1.SRC, name), sr=8000, mono=False)[:, 0]
    t, rpm = ek.track_rpm(y, lo, hi, orders, weights, sr=8000, nfft=2048, hop=80, fmax=1200, max_jump=.03)
    return name, (ek.highpass(x, 25), t, rpm)


def pieces(tracked, sections, kind):
    """The parts of those sections where the engine is pulling, lifting off or idling."""
    out = []
    for name, a, b in sections:
        x, t, rpm = tracked[name]
        smooth = ek.sosfiltfilt(ek.butter(2, 1.5, fs=100, output="sos"), rpm)
        slope = np.gradient(smooth, t)
        # Loudness of each tracking frame, to leave out the silences between passes.
        half = int(.1 * SR)
        power = np.concatenate([[0], np.cumsum(x ** 2)])
        at = (t * SR).astype(int)
        hi, lo = np.minimum(at + half, len(x)), np.maximum(at - half, 0)
        db = 10 * np.log10((power[hi] - power[lo]) / np.maximum(hi - lo, 1) + 1e-12)
        keep = (t >= a) & (t < b)
        if kind == "on":
            keep &= (slope > -80) & (db > np.percentile(db, 95) - 30)
        elif kind == "off":
            keep &= (slope < -150) & (db > np.percentile(db, 95) - 34)
        e = np.flatnonzero(np.diff(np.concatenate([[0], keep.astype(np.int8), [0]])))
        for i, j in zip(e[::2], e[1::2] - 1):
            if t[j] - t[i] > .15:
                out.append((x[int(t[i] * SR):int(t[j] * SR)], t[i:j + 1] - t[i], rpm[i:j + 1]))
    return out


def cut(job):
    key, parts, r, delta, seconds, least = job
    segs = od.flat_segments(parts, r, delta, 4)
    real = sum(map(len, segs)) / SR
    if real < least:
        return key, None, real
    takes = [v2.splice(segs, r, seconds, seed) for seed in range(12)]
    return key, max((t for t in takes if t), key=lambda t: t[1], default=None), real


def shot(car, rate, peak, fade_in=.01, fade_out=.6):
    name, a, b = car
    s = ek.highpass(ek.load(os.path.join(v1.SRC, name), a, b, sr=rate, mono=False)[:, 0], 25)
    n, m = int(fade_in * rate), int(fade_out * rate)
    s[:n] *= np.linspace(0, 1, n)
    s[-m:] *= np.cos(np.linspace(0, np.pi / 2, m)) ** 2
    return s / np.abs(s).max() * peak


def build(car_id, car, tracked, pool):
    jobs = []
    r, delta = car["idle_rpm"]
    jobs.append((("idle", r), pieces(tracked, car["idle_from"], "idle"), r, delta, 3.5, .5))
    for kind in ("on", "off"):
        parts = pieces(tracked, car[kind], kind)
        for r in car["rpm"][kind]:
            # The revs sweep quickly through the bottom of the range, so take a wider slice there.
            low = r < 2500
            jobs.append(((kind, r), parts, r, .16 if low else .07 if kind == "on" else .09, 2.2,
                         .35 if low else .4 if kind == "on" else 1.0))
    loops = {}
    print(car_id)
    for (kind, r), got, real in pool.map(cut, jobs):
        print(f"  {kind:5s}{r:5d}  {real:5.1f}s real audio" + (f", {got[2]} joins, worst {got[1]:.2f}" if got else "  LEFT OUT"))
        if got:
            loops[kind, r] = (got[0], got[3])
    # Lift-off is rarely recorded at every speed: a missing band uses the pulling loop, quieter.
    for (kind, r), (x, rpm) in list(loops.items()):
        if kind == "on" and not any(k == "off" and abs(q / r - 1) < .18 for k, q in loops):
            loops["off", r] = (v2.fft_gain(x, lambda f: -4 - 8 * np.clip(np.log2(np.maximum(f, 1) / 700) / 3, 0, 1)), rpm)
            print(f"  off  {r:5d}  made from the pulling loop")

    entries, blobs, at = [], [], 0

    def add(kind, rpm, x):
        nonlocal at
        pcm = np.round(np.clip(x, -1, 1) * 32767).astype("<i2")
        entries.append({"kind": kind, "rpm": round(float(rpm), 2), "offset": at, "samples": len(pcm)})
        blobs.append(pcm.tobytes())
        at += len(pcm)

    for (kind, r), (x, rpm) in sorted(loops.items()):
        add(kind, rpm, v1.normalise(x))
    add("start", 0, shot(car["start"], SR, .8))
    if car["stop"]:
        add("stop", 0, shot(car["stop"], SR, .7, .05, .8))
    v1.write_pack(os.path.join(v1.ROOT, "build", f"{car_id}.pack"),
                  {"version": 2, "car": car_id, "name": car["name"], "sampleRate": SR, "idle": car["idle"],
                   "credit": "Pole Position Production, Sonniss GDC bundles", "entries": entries}, blobs)


if __name__ == "__main__":
    if "--check" in sys.argv:
        bad = 0
        for c in CARS:
            print(c)
            try:
                v1.check(os.path.join(v1.ROOT, "build", f"{c}.pack"), 60 if c == "f488" else 120)
            except SystemExit as e:
                bad |= int(bool(e.code))
        sys.exit(bad)
    with ProcessPoolExecutor(6) as pool:
        takes = {s[0]: c["engine"] for c in CARS.values() for k in ("on", "off", "idle_from") for s in c[k]}
        tracked = dict(pool.map(track, takes.items()))
        for car_id, car in CARS.items():
            build(car_id, car, tracked, pool)
