# Figo63

Plays the sound of a V8 through a small car's speakers and follows how you drive. No OBD
reader: the phone's GPS and motion sensor work out speed, gear and throttle.

## Put it on an iPhone
1. Open the app's web address in **Safari**. Tap Share, then **Add to Home Screen**.
2. AirDrop `build/c63.pack` from the Mac to the iPhone and save it to Files.
3. Open Figo63 **from the home screen** and tap **Load sound pack**. Do this in the
   home-screen app, not in Safari: iOS stores their files separately.
4. Tap **Start engine** and allow motion and location.

## First drive
1. **Parked:** connect the car's Bluetooth, tap Start engine, use Hold to rev, set the volume.
   Keep it low enough to hear sirens and hooters.
2. **Mount the phone firmly.** In a loose cup holder the motion readings are useless. The
   app needs a pull-away or two to learn which way the phone faces, and remembers it.
3. **Calibrate** with a passenger holding the phone. Until then the gearing is a guess.
4. If the sound trails your foot, raise **Bluetooth delay** in Settings while parked.

## Limits
- The phone cannot feel the engine rev while parked. Hold to rev covers that.
- Keep the app on screen. Locking the phone or opening Maps stops the sound.
- After gentle cruising or braking the app can be one gear out until you next accelerate,
  because speed alone does not show which gear is engaged.
- Without GPS (tunnels, parking garages) speed drifts.
- Bluetooth lag is hidden by predicting ahead, not removed. An AUX cable is better.

## Build the sound pack
Needs Python 3 and about 160 MB of downloads.

    python3 -m venv .venv && .venv/bin/pip install numpy scipy soundfile
    python3 tools/fetch_sources.py
    .venv/bin/python tools/build_pack.py
    .venv/bin/python tools/build_pack.py --check

Throttle loops and the 3,000 to 4,400 rpm lift-off loops are cut straight from recordings.
Other lift-off loops reuse real throttle audio with a measured tone change. The idle was
recorded at 1,175 rpm and is pitched down to 850. Crackles are generated.

## Tests
    npm test

To try it on a computer: `python3 -m http.server -d app 8763`, then open
<http://localhost:8763>. Raise `VERSION` in `app/sw.js` whenever an app file changes.
