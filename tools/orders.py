"""Measure and reshape the harmonic fingerprint of engine loops.

A four-stroke repeats every two crank turns, so everything periodic sits on
multiples of half an engine order. Which of those are strong is what makes one
V8 sound different from another.
"""
import numpy as np

import enginekit as ek

SR = 48000


def flat_segments(tracked, r0, delta, min_cycles=6):
    """Stretches within +-delta of r0, resampled to exactly r0. Longest first."""
    out = []
    for x, times, rpm in tracked:
        rs = ek.rpm_at_samples(times, rpm, len(x), SR)
        near = np.abs(rs / r0 - 1) <= delta
        e = np.flatnonzero(np.diff(np.concatenate([[0], near.astype(np.int8), [0]])))
        for a, b in zip(e[::2], e[1::2]):
            if b - a > min_cycles * 120 / r0 * SR:
                out.append(ek.flatten(x[a:b], rs[a:b], r0, SR))
    return sorted(out, key=len, reverse=True)


def profile(segs, r0, top=1600.0):
    """Power at each half order (index 0 is order 0.5) and in the gaps between, in dB."""
    P = 120 / r0 * SR
    n_h = int(top / (r0 / 120))
    acc, gap, weight = np.zeros(n_h), np.zeros(n_h), 0.0
    for y in segs:
        cyc = int(len(y) / P)
        n = int(round(cyc * P))
        if cyc < 6:
            continue
        s = np.abs(np.fft.rfft(y[:n] * np.hanning(n))) ** 2 / n
        k = np.arange(1, n_h + 1) * cyc
        w = max(1, cyc // 5)
        acc += np.array([s[i - w:i + w + 1].sum() for i in k])
        half = cyc // 2
        gap += np.array([s[i + half - w:i + half + w + 1].sum() for i in k])
        weight += 1
    if not weight:
        return None, None
    return 10 * np.log10(acc / weight + 1e-20), 10 * np.log10(gap / weight + 1e-20)
