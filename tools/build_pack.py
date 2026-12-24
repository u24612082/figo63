"""Cut seamless C63 loops from the recordings and write build/c63.pack.

Pack layout: b"C63P", uint32 header length, JSON header, then 16-bit mono PCM.
PCM keeps the loop points exact; AAC padding would click at every join.

usage: build_pack.py            build the pack
       build_pack.py --check    verify an existing pack
"""
import json
import os
import struct
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import soundfile as sf

import enginekit as ek

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SRC = os.environ.get("C63_SRC", os.path.join(ROOT, "audio-src"))
OUT = os.path.join(ROOT, "build", "c63.pack")
SR = 48000
ORDERS = [1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 8, 12]
WEIGHTS = [.4, .6, .4, 1, .5, 1.5, .5, .6, .5, 1, 1, .5, 1.2, .8]

# (file, start s, end s, lowest rpm, highest rpm): sections by what the car is doing
IDLE = [("t3_ext.wav", 8, 16.8, 1000, 1400)]
IDLE_ONBOARD = [("t1_onboard.wav", 8, 17.5, 1000, 1400), ("t1_onboard.wav", 70, 77, 1000, 1400)]
CRUISE = [("t1_onboard.wav", 20, 33, 1300, 2300), ("t1_onboard.wav", 50, 62, 1100, 1800),
          ("t1_onboard.wav", 79, 97, 1200, 2500), ("t1_onboard.wav", 97, 121, 1700, 2500),
          ("t1_onboard.wav", 121, 146, 1700, 2500), ("t1_onboard.wav", 157, 170, 1200, 2700)]
PULL = [("t3_ext.wav", 17.2, 22, 1500, 5300), ("t3_ext.wav", 44, 47.9, 1800, 7200),
        ("t3_ext.wav", 48.2, 50.3, 4500, 7000), ("t3_ext.wav", 50.6, 54.7, 4400, 6600),
        ("t3_ext.wav", 55.0, 57.5, 4200, 5400), ("t3_ext.wav", 96.0, 97.8, 1900, 3600)]
LIFT = [("t3_ext.wav", 57.7, 60.5, 3600, 5200), ("t3_ext.wav", 34.6, 37.6, 1500, 5000),
        ("t3_ext.wav", 99.2, 101.9, 1000, 3200), ("t3_ext.wav", 86.7, 88.3, 3200, 4700)]
ALL = IDLE + IDLE_ONBOARD + CRUISE + PULL + LIFT


def track(sec):
    name, t0, t1, lo, hi = sec
    path = os.path.join(SRC, name)
    x = ek.load(path, t0, t1, sr=SR, mono=False)[:, 0]
    y = ek.load(path, t0, t1, sr=8000, mono=False)[:, 0]
    t, rpm = ek.track_rpm(y, lo, hi, ORDERS, WEIGHTS, sr=8000, nfft=2048,
                          hop=80, fmax=1200, max_jump=.03)
    return sec, (ek.highpass(x, 25), t, rpm)


def make_loop(job):
    kind, r0, seconds, delta, pieces = job
    y = ek.gather(pieces, r0, delta=delta, min_cycles=3)
    if y is None or len(y) < 6 * 120 / r0 * SR:
        return kind, r0, None, None
    takes = [ek.cycle_loop(y, r0, seconds, rng=np.random.default_rng(int(r0) + s)) for s in range(4)]
    loop, info = min(takes, key=lambda t: ek.seam_score(t[0]) - t[1]["corr_mean"])
    info["material"] = len(y) / SR
    return kind, r0, loop, info


# ---- tone: loops are circular, so an FFT gain curve keeps them seamless ----

BANDS = np.geomspace(30, 16000, 28)


def tone(loop):
    p = np.abs(np.fft.rfft(loop)) ** 2
    f = np.fft.rfftfreq(len(loop), 1 / SR)
    lv = np.array([10 * np.log10(p[(f >= a) & (f < b)].mean() + 1e-20)
                   if ((f >= a) & (f < b)).any() else np.nan
                   for a, b in zip(BANDS[:-1], BANDS[1:])])
    i = np.arange(len(lv))
    lv = np.interp(i, i[~np.isnan(lv)], lv[~np.isnan(lv)])
    lv = np.convolve(np.pad(lv, 2, "edge"), [.1, .2, .4, .2, .1], "valid")
    return lv - lv[4:20].mean()


def apply_tone(loop, db):
    f = np.fft.rfftfreq(len(loop), 1 / SR)
    c = np.sqrt(BANDS[:-1] * BANDS[1:])
    g = np.interp(np.log(np.maximum(f, 1)), np.log(c), db)
    return np.fft.irfft(np.fft.rfft(loop) * 10 ** (g / 20), len(loop))


def normalise(x, db=-20.0):
    x = x * 10 ** (db / 20) / np.sqrt(np.mean(x ** 2))
    peak = np.abs(x).max()
    return x * min(1.0, 0.89 / peak)


def build():
    with ProcessPoolExecutor(6) as pool:
        tr = dict(pool.map(track, ALL))
        get = lambda secs: [tr[s] for s in secs]
        jobs = [("idle", 1175, 2.4, .03, get(IDLE)), ("idle_onboard", 1175, 2.4, .03, get(IDLE_ONBOARD))]
        jobs += [("on", r, 2.0, .04, get(CRUISE)) for r in (1500, 1800, 2100)]
        jobs += [("ref", 2250, 1.4, .10, get(PULL))]
        jobs += [("on", r, 1.6, .09, get(PULL)) for r in (2600, 3100)]
        jobs += [("on", r, 1.6, .06, get(PULL)) for r in (3700, 4300, 4900, 5500, 6100)]
        jobs += [("off", r, 1.6, .09, get(LIFT)) for r in (3000, 3700, 4400)]
        made = {}
        for kind, r, loop, info in pool.map(make_loop, jobs):
            if loop is None:
                print(f"  {kind:13s}{r:5d}  NOT ENOUGH MATERIAL")
                continue
            print(f"  {kind:13s}{r:5d}  from {info['material']:5.2f}s real audio, cycle match {info['corr_mean']:.2f}")
            made[kind, r] = (loop, info["rpm"])

    # The onboard mic sits in the engine bay. Shift its tone to the exhaust mic's,
    # using the two speeds that both mics captured (idle and about 2,200 rpm).
    lim = lambda d: np.clip(d, -14, 14)
    d_idle = lim(tone(made["idle", 1175][0]) - tone(made["idle_onboard", 1175][0]))
    d_low = lim(tone(made["ref", 2250][0]) - tone(made["on", 2100][0]))
    for r in (1500, 1800, 2100):
        w = np.log(r / 1175) / np.log(2100 / 1175)
        loop, rpm = made["on", r]
        made["on", r] = (apply_tone(loop, d_idle * (1 - w) + d_low * w), rpm)

    # Only 3,000 to 4,400 rpm has enough clean lift-off audio. Elsewhere, reuse the
    # real on-throttle loop with the measured on-to-off tone change applied.
    low = lim(tone(made["off", 3000][0]) - tone(made["on", 3100][0]))
    high = lim(tone(made["off", 4400][0]) - tone(made["on", 4300][0]))
    for r in (1500, 1800, 2100, 2600, 4900, 5500, 6100):
        loop, rpm = made["on", r]
        made["off", r] = (apply_tone(loop, low if r < 3000 else high), rpm)

    # Ease tone jumps between neighbours so crossfades do not sound like switches.
    for kind in ("on", "off"):
        rs = sorted(r for k, r in made if k == kind)
        tones = {r: tone(made[kind, r][0]) for r in rs}
        for i, r in enumerate(rs):
            near = [tones[q] for q in rs[max(0, i - 1):i + 2]]
            loop, rpm = made[kind, r]
            made[kind, r] = (apply_tone(loop, 0.5 * (np.mean(near, axis=0) - tones[r])), rpm)

    entries, blobs, at = [], [], 0

    def add(kind, rpm, x):
        nonlocal at
        pcm = np.round(np.clip(x, -1, 1) * 32767).astype("<i2")
        entries.append({"kind": kind, "rpm": round(rpm, 2), "offset": at, "samples": len(pcm)})
        blobs.append(pcm.tobytes())
        at += len(pcm)

    for (kind, r), (loop, rpm) in sorted(made.items()):
        if kind in ("idle", "on", "off"):
            add(kind, rpm, normalise(loop))
    start = ek.load(os.path.join(SRC, "t3_ext.wav"), 2.6, 6.6, sr=SR, mono=False)[:, 0]
    n = int(.8 * SR)
    start[-n:] *= np.cos(np.linspace(0, np.pi / 2, n)) ** 2
    start[:240] *= np.linspace(0, 1, 240)
    add("start", 0, start / np.abs(start).max() * .8)

    write_pack(OUT, {"version": 1, "name": "Mercedes C63 AMG W204 (M156 6.2 V8)", "sampleRate": SR,
                     "credit": "Pole Position Production, Sonniss GDC 2020 bundle", "entries": entries}, blobs)


def write_pack(path, head, blobs):
    head = json.dumps(head).encode()
    head += b" " * (-(len(head) + 8) % 4)
    with open(path, "wb") as f:
        f.write(b"C63P" + struct.pack("<I", len(head)) + head + b"".join(blobs))
    print(f"wrote {os.path.normpath(path)} ({os.path.getsize(path) / 1e6:.1f} MB)")


# ---------------------------------------------------------------- checks

def read_pack(path=OUT):
    raw = open(path, "rb").read()
    assert raw[:4] == b"C63P"
    n = struct.unpack("<I", raw[4:8])[0]
    head = json.loads(raw[8:8 + n])
    pcm = np.frombuffer(raw[8 + n:], "<i2") / 32768
    return head, [(e, pcm[e["offset"]:e["offset"] + e["samples"]]) for e in head["entries"]]


def comb_rpm(x, guess, cycle=120):
    """rpm from the spacing of the harmonics, near the label or at 1/2 or 2x.

    cycle is 120 for half orders, or 60 for a flat-plane V8, which only has whole ones.
    """
    y = np.tile(x, 3)
    s = np.log(np.abs(np.fft.rfft(y * np.hanning(len(y)))) + 1e-6)
    f = np.fft.rfftfreq(len(y), 1 / SR)
    cand = guess * np.concatenate([np.linspace(.92, 1.08, 321), np.linspace(.48, .52, 81), np.linspace(1.96, 2.04, 81)])
    k = np.arange(3, 25)
    def score(r):
        on = np.interp(k * r / cycle, f, s).mean()
        return on - np.interp((k + .5) * r / cycle, f, s).mean()
    return cand[int(np.argmax([score(r) for r in cand]))]


def check(path=OUT, cycle=120):
    head, items = read_pack(path)
    bad = 0
    print(f"{'kind':6}{'label':>7}{'measured':>10}{'seam':>7}{'peak':>7}{'rms dB':>8}")
    for e, x in items:
        if e["kind"] in ("start", "stop", "burble") or e["kind"].endswith(".side"):
            continue
        r = comb_rpm(x, e["rpm"], cycle)
        seam, peak = ek.seam_score(x), np.abs(x).max()
        ok = abs(r / e["rpm"] - 1) < .02 and seam < 1.8 and peak < .95
        bad += not ok
        print(f"{e['kind']:6}{e['rpm']:7.0f}{r:10.0f}{seam:7.2f}{peak:7.2f}{ek.rms_db(x):8.1f}  {'ok' if ok else 'FAIL'}")
    for kind in ("on", "off"):
        rs = sorted(e["rpm"] for e, _ in items if e["kind"] in (kind, "idle"))
        print(kind, "largest gap between loops: x%.2f" % max(b / a for a, b in zip(rs, rs[1:])))
    sys.exit(bool(bad))


if __name__ == "__main__":
    check() if "--check" in sys.argv else build()
