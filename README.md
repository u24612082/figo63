# Figo63

Plays the sound of a V8 through a small car's speakers and follows how you drive. No OBD
reader: the phone's GPS and motion sensor work out speed, gear and throttle.

This is version 2, with fuller, brighter stereo sound. Version 1 is the git tag `v1`. The two
install as separate apps with separate sound packs, so you can keep both.

## Put it on an iPhone
1. Open the app's web address in **Safari**. Tap Share, then **Add to Home Screen**.
2. AirDrop `build/c63-v2.pack` from the Mac to the iPhone and save it to Files.
3. Open Figo63 II **from the home screen** and tap **Load sound pack**. Do this in the
   home-screen app, not in Safari: iOS stores their files separately.
4. Tap **Start engine** and allow motion and location.

The app turns with the phone. If it does not, switch off the iPhone's Portrait Orientation Lock
in Control Centre.

## First drive
1. **Parked:** connect the car's Bluetooth, tap Start engine, use Hold to rev, set the volume.
   Keep it low enough to hear sirens and hooters.
2. **Mount the phone firmly.** In a loose cup holder the motion readings are useless. The
   app needs a pull-away or two to learn which way the phone faces, and remembers it.
3. **Calibrate** with a passenger holding the phone. Until then the gearing is a guess.
4. If the sound trails your foot, raise **Bluetooth delay** in Settings while parked.

## The dash
Drawn after the W204 C63's cluster. Speed, gear and revs are live; the rev counter shows the C63's
revs, not the Ford's. The left needle shows throttle where the C63 shows fuel. The temperature
needle is for show, so keep using the car's own gauges.

## Limits
- The phone cannot feel the engine rev while parked. Hold to rev covers that.
- Keep the app on screen. Locking the phone or opening Maps stops the sound.
- After gentle cruising or braking the app can be one gear out until you next accelerate,
  because speed alone does not show which gear is engaged.
- Without GPS (tunnels, parking garages) speed drifts.
- Bluetooth lag is hidden by predicting ahead, not removed. An AUX cable is better.

## Build the sound pack
Needs Python 3 and about 310 MB of downloads.

    python3 -m venv .venv && .venv/bin/pip install numpy scipy soundfile
    python3 tools/fetch_sources.py
    .venv/bin/python tools/build_pack2.py
    .venv/bin/python tools/build_pack2.py --check

The free C63 recordings were made on board and from the roadside. The roadside ones have
almost nothing above 3 kHz, which is why version 1 sounds dull. Version 2 is a blend:

- **Below 1 kHz:** the C63, except at 2,800, 3,300 and 3,800 rpm. There is too little clean
  C63 audio there, so those loops are a Dodge Challenger V8 with every harmonic set to the
  level measured on the C63.
- **Above 1 kHz:** rasp from a microphone on that Challenger's exhaust, lined up with the
  C63's pulses and set to the brightness of a related AMG V8.
- **Idle and start-up:** all C63. The idle was recorded at 1,175 rpm and is pitched down to 900.
- **Burble:** the C63's own exhaust pops, one to three after lifting off a hard pull. Turn it down
  or off in Settings.

`tools/build_pack.py` still builds the version 1 pack.

## Tests
    npm test

To try it on a computer: `python3 -m http.server -d app 8763`, then open
<http://localhost:8763>. Raise `VERSION` in `app/sw.js` whenever an app file changes.

## Cars

| Pack | Car | What is real |
|---|---|---|
| `c63-v2.pack` | C63 (W204) | Start, shut-off, idle and pops; the upper rasp is blended (see Credits) |
| `huracan.pack` | Huracán LP610-4 | Start, shut-off, idle; loops from 1,700 to 6,000 rpm, lift-off mostly derived from them |
| `f488.pack` | 488 GTB (not Pista) | Loops from 1,300 to 3,750 rpm only; idle is low revs slowed; no starter or shut-off |

Add each pack with **Add car**. **Start with the key** stays silent until the phone, in a fixed
mount with the app open, feels the engine crank. If it misses or triggers by accident, change
**Key sensitivity** in Settings or use **Start now**.

Build the new packs with `python tools/build_pack3.py` (add `--check` to verify them).

