"""Build build/c63-v2.pack: a cleaner, brighter C63.

Below about 1 kHz every loop is the real W204 C63 (M156). The full-throttle C63 takes were
recorded from the roadside and have almost no treble, so the rasp above that comes from a
microphone at the exhaust of another naturally aspirated V8, lined up with the C63's firing
pulses and set to the brightness of a close-up SLS AMG, whose M159 is developed from the M156.

Loops are spliced from long stretches rather than blended from tiny grains, which blurred
version 1. Same file format as version 1, plus "side" entries that add stereo width.

usage: build_pack2.py [--check]
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import soundfile as sf
from scipy.signal import fftconvolve, hilbert

import build_pack as v1
import enginekit as ek
import orders as od

SR = 48000
OUT = os.path.join(v1.ROOT, "build", "c63-v2.pack")
SPLIT = 1000.0  # Hz: real C63 below, matched rasp above

T1, T3, V8 = "t1_onboard.wav", "t3_ext.wav", "srt8_exhaust.wav"
IDLE = [(T3, 8, 16.8, 1000, 1400), (T3, 106, 121.5, 1000, 1400)]
IDLE_MIC = [(T1, 8, 17.5, 1000, 1400), (T1, 70, 77, 1000, 1400)]
CRUISE = v1.CRUISE + [(T1, 171, 190, 1500, 2500), (T1, 190, 222, 1500, 2500), (T1, 235, 257, 1500, 2600)]
PULL, LIFT = v1.PULL, v1.LIFT

# Level of each band relative to everything below 1 kHz, in dB. Pulls sit a little
# under the SLS clip (about -7, -11, -18), which was recorded right at the tailpipe.
BRIGHT = {"on": (-8, -14, -23), "off": (-14, -22, -32)}
# The C63's own exhaust pops, in seconds into the exterior take, just after it lifts off. Each
# stands 9 to 22 dB above the car's sound either side, mostly between 150 and 1,000 Hz.
POPS = (22.833, 24.059, 24.703, 37.231, 37.709, 38.047, 86.291, 88.651)
BODY = [(25, 60), (60, 150), (150, 400), (400, 1000)]
HIGH = [(1000, 3000), (3000, 8000), (8000, 18000)]


def best_start(y, ref, at, span):
    """Where in y, near `at`, the audio best continues ref."""
    W = len(ref)
    lo, hi = max(0, at - span), min(len(y) - W, at + span)
    seg = y[lo:hi + W]
    if hi <= lo:
        return max(0, min(at, len(y) - W)), -1.0
    dots = fftconvolve(seg, ref[::-1], "valid")
    c2 = np.concatenate([[0], np.cumsum(seg ** 2)])
    c = dots / (np.sqrt((c2[W:] - c2[:-W]) * np.dot(ref, ref)) + 1e-12)
    i = int(np.argmax(c))
    return lo + i, float(c[i])


def splice(segs, r0, seconds, seed=0):
    """Seamless loop at r0 from the longest unbroken stretches available.

    Every join lands where the waveforms agree best, and fades over 1.5 engine cycles.
    """
    P = 120 / r0 * SR
    W, total = int(1.5 * P), int(round(seconds * SR / P)) * P
    rng = np.random.default_rng(seed)
    segs = [s / np.sqrt(np.mean(s ** 2)) for s in segs if len(s) > 5 * P + 2 * W]
    if not segs:
        return None
    up = np.sin(np.linspace(0, np.pi / 2, W)) ** 2
    order = list(range(len(segs)))
    out, joins, k = None, [], seed % len(order)
    while out is None or len(out) < total + W:
        y = segs[order[k % len(order)]]
        room = len(y) - 2 * W
        if out is None:
            s = int(rng.integers(0, max(1, min(room // 4, int(4 * P)))))
            out = y[s:].copy()
        else:
            at = int(rng.integers(int(P), max(int(P) + 1, room // 2)))
            s, c = best_start(y, out[-W:], at, int(.55 * P))
            joins.append(c)
            new = y[s:]
            out = np.concatenate([out[:-W], out[-W:] * (1 - up) + new[:W] * up, new[W:]])
        k += 1
    # Close the loop: find the end that runs best into the beginning.
    e, c = best_start(out, out[:W], int(total), int(.55 * P))
    joins.append(c)
    loop = out[:e].copy()
    loop[:W] = out[e:e + W] * (1 - up) + out[:W] * up
    return loop, min(joins), len(joins), r0


def fft_gain(x, gain_db):
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.fft.irfft(np.fft.rfft(x) * 10 ** (gain_db(f) / 20), len(x))


def crossover(x, high):
    """Fourth-order split in the frequency domain, so loops stay circular."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    lo = 1 / np.sqrt(1 + (f / SPLIT) ** 8)
    return np.fft.irfft(np.fft.rfft(x) * (np.sqrt(1 - lo ** 2) if high else lo), len(x))


def bands(x, edges):
    p = np.abs(np.fft.rfft(x)) ** 2 / len(x) ** 2
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.array([10 * np.log10(p[(f >= a) & (f < b)].sum() + 1e-20) for a, b in edges])


def set_bands(x, edges, want, limit):
    """Smooth EQ that brings each band to the wanted level."""
    d = np.clip(want - bands(x, edges), -limit, limit)
    c = np.log([np.sqrt(a * b) for a, b in edges])
    return fft_gain(x, lambda f: np.interp(np.log(np.maximum(f, 1)), c, d))


def match_orders(x, r0, want):
    """Move every half-order harmonic below the split to the level in `want` (dB)."""
    own, _ = od.profile([x], r0, 1100)
    n = min(len(own), len(want))
    d = want[:n] - own[:n]
    d = np.clip(d - np.median(d), -16, 16)
    f0 = np.arange(1, n + 1) * r0 / 120
    return fft_gain(x, lambda f: np.interp(f, f0, d))


def fit_length(x, n):
    pos = np.arange(n) * (len(x) / n)
    return np.interp(pos, np.arange(len(x) + 1), np.append(x, x[0]))


def slow_level(x, seconds=.12):
    """Loudness over time with the firing pulses smoothed out, wrapping round the loop."""
    F = np.fft.rfft(x ** 2)
    f = np.fft.rfftfreq(len(x), 1 / SR)
    return np.sqrt(np.maximum(np.fft.irfft(F * np.exp(-.5 * (f * seconds * 2) ** 2), len(x)), 1e-20))


def even_out(x, seconds=.12, peak=4):
    """Hold the rasp's brightness steady so the loop does not throb, and soften stray pops."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    X, out = np.fft.rfft(x), np.zeros(len(x))
    for a, b in HIGH[:-1] + [(HIGH[-1][0], SR)]:
        y = np.fft.irfft(X * ((f >= (a if a > SPLIT else 0)) & (f < b)), len(x))
        for _ in range(2):
            y = y / slow_level(y, seconds)
            y = peak * np.tanh(y / peak)
        out += y * np.sqrt(np.mean(np.fft.irfft(X * ((f >= (a if a > SPLIT else 0)) & (f < b)), len(x)) ** 2))
    return out


def align(high, body, r0):
    """Slide the rasp round so its pulses sit on the C63's."""
    def pulse(x):
        e = np.abs(hilbert(x))
        F = np.fft.rfft(e - e.mean())
        F[int(len(x) / SR * r0 / 60 * 9):] = 0
        return F
    c = np.fft.irfft(pulse(body) * np.conj(pulse(high)), len(body))
    return np.roll(high, int(np.argmax(c)))


def rising(tracked, up):
    """Keep only the parts where the revs climb (throttle) or fall (lift-off)."""
    out = []
    for x, t, r in tracked:
        slope = np.gradient(ek.sosfiltfilt(ek.butter(2, 1.5, fs=100, output="sos"), r), t)
        keep = slope > 60 if up else slope < -120
        e = np.flatnonzero(np.diff(np.concatenate([[0], keep.astype(np.int8), [0]])))
        for a, b in zip(e[::2], e[1::2] - 1):
            if t[b] - t[a] > .4:
                i, j = int(t[a] * SR), int(t[b] * SR)
                out.append((x[i:j], t[a:b + 1] - t[a], r[a:b + 1]))
    return out


def tracked(sec):
    """v1.track with its slow rpm analysis kept on disk."""
    name, a, b, lo, hi = sec
    path = os.path.join(v1.ROOT, "build", "tracks", f"{name}_{a:.1f}_{b:.1f}_{lo}_{hi}.npz")
    if os.path.exists(path):
        d = np.load(path)
        x = ek.load(os.path.join(v1.SRC, name), a, b, sr=SR, mono=False)[:, 0]
        return sec, (ek.highpass(x, 25), d["t"], d["rpm"])
    got = v1.track(sec)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    np.savez(path, t=got[1][1], rpm=got[1][2])
    return got


def cut(job):
    name, tracked, r, delta, seconds, seed = job
    segs = od.flat_segments(tracked, r, delta, 6)
    # When material is short there are many joins, so try several and keep the smoothest.
    takes = [splice(segs, r, seconds, seed + 10 * i) for i in range(12 if name[0] in ("body", "lift") else 4)]
    got = max((t for t in takes if t), key=lambda t: t[1], default=None)
    return name, (got and (*got, sum(map(len, segs)) / SR))


def build():
    n = sf.info(os.path.join(v1.SRC, V8)).duration
    ramps = [(V8, a, min(a + 20, n), 900, 6700) for a in np.arange(0, n - 4, 20)]
    with ProcessPoolExecutor(6) as pool:
        tr = dict(pool.map(tracked, IDLE + IDLE_MIC + CRUISE + PULL + LIFT + ramps))
        get = lambda secs: [tr[s] for s in secs]
        up, down = rising(get(ramps), True), rising(get(ramps), False)
        low = (1500, 1800, 2100, 2400)
        high = (2800, 3300, 3800, 4300, 4900, 5500, 6100)
        jobs = [(("idle", 1175), get(IDLE), 1175, .03, 4.0, 0), (("idlemic", 1175), get(IDLE_MIC), 1175, .03, 4.0, 0)]
        jobs += [(("body", r), get(CRUISE), r, .05, 3.5, 0) for r in low]
        jobs += [(("body", r), get(PULL), r, .09 if r < 3500 else .07, 2.2, 0) for r in high]
        jobs += [(("lift", r), get(LIFT), r, .08, 2.2, 0) for r in (3300, 3800, 4300)]
        for r in low + high:
            jobs += [(("rasp", r, s), up, r, .06, 3.0, s) for s in (0, 1)]
            jobs += [(("fall", r, s), down, r, .08, 2.5, s) for s in (0, 1)]
        got = dict(pool.map(cut, jobs))
    for k, g in got.items():
        if len(k) == 2 or k[2] == 0:
            print(f"  {str(k):22s}", "none" if not g else f"{g[4]:6.1f}s real audio, {g[2]} joins, worst join {g[1]:.2f}")

    # Body tone: ease the engine-bay takes towards the exhaust takes, below 1 kHz only.
    body = {r: got["body", r][0] for r in low + high}
    # 2,800 to 3,800 rpm has under two seconds of clean C63 audio, too little to loop well.
    # There, take the clean V8 and give each harmonic the level measured on the C63.
    for r in (2800, 3300, 3800):
        prints = [od.profile(od.flat_segments(get(PULL), q, .07), q, 1100)[0] for q in (r * .94, r, r * 1.06)]
        n = min(map(len, prints))
        want = np.mean([p[:n] - p[:n].max() for p in prints], axis=0)
        body[r] = match_orders(got["rasp", r, 0][0], r, want)
        after, _ = od.profile([body[r]], r, 1100)
        n = min(n, len(after), 16)
        before, _ = od.profile([got["rasp", r, 0][0]], r, 1100)
        near = lambda p: np.corrcoef(p[:n], want[:n])[0, 1]
        print(f"  {r} rpm harmonics vs real C63: {near(before):.2f} before matching, {near(after):.2f} after")
    ref = np.mean([bands(body[r], BODY) - 10 * np.log10(np.sum(10 ** (bands(body[r], BODY) / 10))) for r in (2800, 3300)], axis=0)
    out = {}

    def make(kind, r, b, rpm, rasp_name, want_body=None):
        b = crossover(b, False)
        b = fft_gain(b, lambda f: -30 * (f < 22) - 6 * ((f >= 22) & (f < 32)))
        if want_body is not None:
            total = 10 * np.log10(np.sum(10 ** (bands(b, BODY) / 10)))
            b = set_bands(b, BODY, total + want_body, 12)
        total = 10 * np.log10(np.sum(10 ** (bands(b, BODY) / 10)))
        layers = []
        for s in (0, 1):
            g = got.get((rasp_name, r, s)) or got["rasp", r, s]
            h = align(crossover(fit_length(g[0], len(b)) if abs(len(g[0]) / len(b) - 1) < .02 else relength(g[0], r, len(b)), True), b, r)
            # Lift-off is held steadier, so the other V8 adds no burble of its own.
            h = even_out(h, .05, 2.5) if kind == "off" else even_out(h)
            quiet = 4 * max(0, (2600 - r) / 1100)
            layers.append(set_bands(h, HIGH, total + np.array(BRIGHT[kind]) - quiet, 40))
        out[kind, r] = (b + (layers[0] + layers[1]) / np.sqrt(2), (layers[0] - layers[1]) / np.sqrt(2), rpm)

    for r in low + high:
        own = bands(body[r], BODY)
        own -= 10 * np.log10(np.sum(10 ** (own / 10)))
        target = own * .35 + ref * .65 if r in low else None
        if r in high:
            # The roadside takes lose bass as the car drives off, so give it back.
            target = own * .5 + np.array([-26, -11, -6, -3]) * .5
            target[1] = max(target[1], -13)
        make("on", r, body[r], got["body", r][3], "rasp", target)
        lift = got.get(("lift", r)) or got["body", r]
        soft = target if r in low else target - np.array([0, 0, 0, 2])
        make("off", r, lift[0], lift[3], "fall", soft)

    # Idle: real exterior C63 idle below 1 kHz, the C63's own engine-bay mic above it.
    b, m = got["idle", 1175][0], got["idlemic", 1175][0]
    b = crossover(b, False)
    total = 10 * np.log10(np.sum(10 ** (bands(b, BODY) / 10)))
    h = set_bands(even_out(align(crossover(relength(m, 1175, len(b)), True), b, 1175)), HIGH, total + np.array([-17, -25, -36]), 60)
    out["idle", 1175] = (b + h, 0 * h, got["idle", 1175][3])

    entries, blobs, at = [], [], 0

    def add(kind, rpm, x):
        nonlocal at
        pcm = np.round(np.clip(x, -1, 1) * 32767).astype("<i2")
        entries.append({"kind": kind, "rpm": round(float(rpm), 2), "offset": at, "samples": len(pcm)})
        blobs.append(pcm.tobytes())
        at += len(pcm)

    for (kind, r), (mid, side, rpm) in sorted(out.items()):
        g = 10 ** (-20 / 20) / np.sqrt(np.mean(mid ** 2))
        g *= min(1, .89 / (g * np.abs(mid).max()))
        add(kind, rpm, mid * g)
        if kind != "idle":
            add(kind + ".side", rpm, side * g)
    start = ek.load(os.path.join(v1.SRC, T1), 3.2, 7.4, sr=SR, mono=False)[:, 0]
    ext = ek.load(os.path.join(v1.SRC, T3), 2.6, 6.8, sr=SR, mono=False)[:, 0]
    start, ext = (ek.highpass(x / np.abs(x).max(), 25) for x in (start, ext))
    s = ext + .5 * ek.highpass(start, 1000)
    n = int(.8 * SR)
    s[-n:] *= np.cos(np.linspace(0, np.pi / 2, n)) ** 2
    s[:240] *= np.linspace(0, 1, 240)
    add("start", 0, s / np.abs(s).max() * .8)
    # Key off: the engine-bay take from the last moment of idle until it has stopped.
    off = ek.highpass(ek.load(os.path.join(v1.SRC, T1), 259.0, 262.6, sr=SR, mono=False)[:, 0], 25)
    off[:int(.05 * SR)] *= np.linspace(0, 1, int(.05 * SR))
    off[-SR:] *= np.cos(np.linspace(0, np.pi / 2, SR)) ** 2
    add("stop", 0, off / np.abs(off).max() * .7)
    for at_s in POPS:
        p = ek.highpass(ek.load(os.path.join(v1.SRC, T3), at_s - .06, at_s + .2, sr=SR, mono=False)[:, 0], 60)
        i = int(.02 * SR) + int(np.argmax(np.abs(p[int(.02 * SR):int(.1 * SR)])))
        p = p[i - int(.018 * SR):i + int(.13 * SR)]
        t = np.arange(len(p)) / SR
        p = p * np.sin(np.minimum(1, t / .015) * np.pi / 2) ** 2 * np.exp(-np.maximum(0, t - .045) / .03)
        p[-480:] *= np.linspace(1, 0, 480)
        add("burble", 0, p / np.abs(p).max() * .8)
    v1.write_pack(OUT, {"version": 2, "car": "c63", "name": "Mercedes C63 AMG W204 (M156 6.2 V8), version 2", "sampleRate": SR,
                        "idle": 900, "credit": "Pole Position Production, Sonniss GDC 2020 bundle",
                        "entries": entries}, blobs)


def relength(x, r0, n):
    """Repeat or trim a loop by whole engine cycles to n samples, keeping it seamless."""
    P = 120 / r0 * SR
    if len(x) < n:
        x = np.tile(x, int(np.ceil(n / len(x))) + 1)
    W = int(1.5 * P)
    x = np.concatenate([x, x[:3 * W]])
    e, _ = best_start(x, x[:W], n, int(.55 * P))
    up = np.sin(np.linspace(0, np.pi / 2, W)) ** 2
    y = x[:e].copy()
    y[:W] = x[e:e + W] * (1 - up) + x[:W] * up
    return fit_length(y, n)


if __name__ == "__main__":
    v1.check(OUT) if "--check" in sys.argv else build()
