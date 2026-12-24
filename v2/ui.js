import { Drivetrain, SpeedFilter, DEFAULT_CAR, toC63, gearingFrom } from './drivetrain.js';
import { Dash } from './dash.js';
import { EngineAudio } from './engine-audio.js';
import { PhoneSensors } from './sensors.js';
import { SimCar, SimDriver, SimSensors, DEMO_LEGS } from './sim.js';
import { savePack, loadPack, parsePack, storedCars } from './pack-store.js';
import { CARS } from './cars.js';
import { IgnitionDetector } from './ignition.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const now = () => performance.now() / 1000;

// ---------------------------------------------------------------- saved state
// "burble" is a new setting: the old "crackle" value is not carried over.
const DEFAULTS = { volume: 80, bass: 4, burble: 35, delay: 180, gears: null, mount: null, keyfeel: 50, car: 'c63' };
// The first run picks up version 1's settings and calibration when it can see them.
let saved = { ...DEFAULTS };
try { saved = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('figo63-2') || localStorage.getItem('figo63') || '{}') }; } catch { /* defaults */ }
const save = () => localStorage.setItem('figo63-2', JSON.stringify(saved));

let cars = [], pack = null, ctx = null, audio = null, screen = 'home', session = null, wake = null;
const train = new Drivetrain();
const car = () => CARS[pack?.car] || CARS.c63;
const sim = (rpm, from = train.car) => toC63(rpm, from, pack.idle, car().redline, car().top);
const applyGears = () => train.setCar(saved.gears ? { kmhPer1000: saved.gears } : {});
applyGears();

function show(name) {
  screen = name;
  document.body.dataset.screen = name;
  document.querySelectorAll('.view').forEach((v) => { v.style.display = v.dataset.view === name ? 'block' : 'none'; });
}
function status(text = '', warn = false) {
  const s = $('status');
  if (s.textContent !== text) s.textContent = text;
  s.classList.toggle('warn', warn);
}

// ---------------------------------------------------------------- dash
const dash = new Dash($('dash'));
let painted = 0;
function paint(rpm, gear, kmh, load) {
  const t = now(); dash.paint({ rpm, gear, kmh, load, dt: Math.min(0.1, t - painted) }); painted = t;
}

// ---------------------------------------------------------------- sound
function audioSettings() {
  return { volume: (saved.volume / 100) ** 1.5, bass: saved.bass, burble: saved.burble / 100 };
}
/** Call from a tap: iOS will not start sound otherwise. */
function wakeAudio() {
  // Play like music, so the silent switch does not mute the engine.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  ctx.resume();
  if (!audio) audio = new EngineAudio(ctx, pack);
  audio.setSettings(audioSettings());
}
async function keepAwake() {
  try { wake = await navigator.wakeLock?.request('screen'); } catch { wake = null; }
  return !!wake;
}
document.addEventListener('visibilitychange', () => {
  if (!session || !audio) return;
  if (document.hidden) session.keepMount?.();
  if (document.hidden) audio.out.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
  else { ctx.resume(); audio.setSettings({}); keepAwake(); }
});

// ---------------------------------------------------------------- sessions
function begin(s) { end(); session = s; train.reset(); requestAnimationFrame(frame); keepAwake(); }
function end(shutting = false) {
  session?.stop?.(); session = null;
  if (!shutting) audio?.stop(); wake?.release?.(); wake = null;
  status(); dash.reset();
}
function frame() {
  if (!session) return;
  const s = session.tick(), silent = session.sound === false || session.engineOff;
  if (!silent) {
    if (ctx.state !== 'running' && !document.hidden) ctx.resume();
    audio.update(s.rpm, s.throttle);
  }
  paint(silent ? 0 : s.rpm, s.gear, s.kmh, silent ? 0 : s.throttle);
  requestAnimationFrame(frame);
}

/** Free revving, for the hold-to-rev button and the test controls. */
class FreeRev {
  constructor() { this.rpm = pack.idle; this.throttle = 0; this.t = now(); }
  step(pressed) {
    const t = now(), dt = Math.min(0.1, t - this.t); this.t = t;
    const goal = pressed ? car().redline * 0.94 : pack.idle;
    this.rpm += (goal - this.rpm) * (1 - Math.exp(-dt / (pressed ? 0.45 : 0.6)));
    this.throttle += ((pressed ? 0.9 : 0) - this.throttle) * (1 - Math.exp(-dt / 0.05));
    return this;
  }
}

class DriveSession {
  /** byKey: stay silent until the phone feels the engine crank. */
  constructor(byKey = false) {
    this.engineOff = byKey; this.ignition = byKey ? new IgnitionDetector(saved.keyfeel / 100) : null;
    this.filter = new SpeedFilter(); this.free = new FreeRev(); this.problems = new Set(); this.last = now(); this.lastMotion = -9;
    this.sensors = new PhoneSensors({
      memory: saved.mount,
      onMotion: (t, a, grade) => { this.lastMotion = t; this.advance(t, a, grade); },
      onGps: (t, v) => { this.problems.delete('gps'); this.filter.gps(t, v); },
      onProblem: (p) => this.problems.add(p),
      onShake: (dt, a) => {
        const event = this.ignition?.motion(dt, a, this.filter.v * 3.6 < 3);
        if (event === 'start') this.fire();
        else if (event === 'stop') this.cut();
      },
    });
    this.ready = this.sensors.start();
  }
  fire() {
    this.engineOff = false; this.free = new FreeRev(); train.reset(); audio.start();
    if (this.ignition) this.ignition.running = true;
    $('fire').hidden = true;
  }
  cut() { this.engineOff = true; audio.shutOff(); $('fire').hidden = false; }
  stop() { this.sensors.stop(); this.keepMount(); }
  keepMount() { const m = this.sensors.finder.remember(); if (m) { saved.mount = m; save(); } }
  advance(t, a, grade) {
    const dt = Math.min(0.1, t - this.last); this.last = t;
    if (dt <= 0) return;
    this.filter.motion(t, a);
    train.step(dt, this.filter.v, this.filter.a, grade, saved.delay / 1000);
  }
  tick() {
    const t = now();
    // Without motion data, run on GPS alone.
    if (t - this.lastMotion > 0.3) this.advance(t, null, 0);
    const kmh = this.filter.v * 3.6, moving = kmh > 5;
    $('rev').disabled = moving || this.filter.gpsAge > 5;
    if (moving) this.revving = false;
    this.say(moving);
    $('rev').disabled ||= this.engineOff;
    const free = this.free.step(this.revving);
    if (!moving && (this.revving || free.rpm > pack.idle * 1.15) && train.mode === 'idle') {
      return { rpm: free.rpm, throttle: free.throttle, gear: 'N', kmh };
    }
    return { rpm: sim(train.rpm), throttle: train.throttle, gear: train.mode === 'idle' ? 'N' : train.gear, kmh };
  }
  say(moving) {
    const p = this.problems;
    if (this.engineOff) {
      if (p.has('motion')) status('No motion access, so the key cannot be felt. Tap Start now.', true);
      else status('Turn the key');
    } else if (p.has('location')) status('Location is off for this app. Allow it in Settings, Privacy, Location Services.', true);
    else if (p.has('motion')) status('No motion access, so revs follow GPS only and will lag.', true);
    else if (this.filter.gpsAge > 5) status('Waiting for GPS');
    else if (!this.sensors.finder.forward) status(moving ? 'Learning how the phone is mounted' : 'Ready. Drive off normally.');
    else status(saved.gears ? '' : 'Using guessed gearing. Calibrate for accurate revs.');
  }
}

class PlaySession {
  constructor() { this.car = new SimCar(); this.last = now(); this.sensors = new SimSensors({ noise: 0.3 }); this.filter = new SpeedFilter(); }
  startDemo() {
    this.car = new SimCar(); this.driver = new SimDriver(this.car, DEMO_LEGS, { shiftRpm: 4300 });
    this.sensors = new SimSensors({ noise: 0.3 }); this.filter = new SpeedFilter(); train.reset(); train.setCar({});
  }
  stop() { applyGears(); }
  tick() {
    const t = now(); let left = Math.min(0.1, t - this.last); this.last = t;
    while (left > 0) {
      const dt = Math.min(1 / 60, left); left -= dt;
      if (this.driver) {
        this.driver.step(dt);
        const r = this.sensors.read(this.car);
        this.filter.motion(this.car.t, r.accel);
        if (r.gps !== null) this.filter.gps(this.car.t, r.gps);
        train.step(dt, this.filter.v, this.filter.a);
      } else {
        this.car.throttle = $('throttle').value / 100; this.car.brake = $('brake').value / 100;
        this.car.step(dt);
      }
    }
    const kmh = this.car.v * 3.6;
    if (this.driver) {
      status(`Demo: guessing gear ${train.gear}, really in ${this.car.gear}`);
      if (this.car.t > DEMO_LEGS.reduce((a, l) => a + l[0], 0)) { this.driver = null; this.car = new SimCar(); status('Demo finished'); }
      return { rpm: sim(train.rpm), throttle: train.throttle, gear: train.mode === 'idle' ? 'N' : train.gear, kmh };
    }
    return { rpm: sim(clamp(this.car.rpm, 800, 6200), DEFAULT_CAR), throttle: this.car.clutch > 0 ? 0 : this.car.throttle, gear: this.car.gear, kmh };
  }
}

// ---------------------------------------------------------------- calibration
const TARGET = [3000, 3000, 3000, 2500, 2500];
const NAMES = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];

class CalibrationSession {
  constructor() {
    this.sound = false; this.readings = [null, null, null, null, null]; this.i = 0; this.recent = []; this.kmh = 0; this.since = now();
    this.sensors = new PhoneSensors({ onMotion() {}, onGps: (t, v) => this.gps(t, v * 3.6), onProblem: (p) => { if (p !== 'motion') status(p === 'location' ? 'Location is off for this app.' : 'Waiting for GPS', true); } });
    this.sensors.start();
    this.prompt();
  }
  stop() { this.sensors.stop(); window.speechSynthesis?.cancel(); }
  say(text) {
    $('calText').textContent = text;
    try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.rate = 0.95; speechSynthesis.speak(u); } catch { /* text only */ }
  }
  prompt() {
    this.since = now(); this.recent = [];
    $('calTitle').textContent = `${NAMES[this.i]} gear`;
    this.say(`${NAMES[this.i]} gear. Hold ${TARGET[this.i]} r p m.`.replace('r p m', 'on the rev counter'));
    this.paintGears();
  }
  paintGears() {
    $('calGears').innerHTML = this.readings.map((r, i) => `<li class="${r ? 'ok' : i === this.i ? 'now' : ''}"><b>${i + 1}</b>${r ? Math.round(r.kmh) + ' km/h' : TARGET[i]}</li>`).join('');
  }
  gps(t, kmh) {
    status(); this.kmh = kmh;
    this.recent.push([t, kmh]);
    this.recent = this.recent.filter((r) => t - r[0] <= 4.5);
    const vs = this.recent.map((r) => r[1]);
    const expect = DEFAULT_CAR.kmhPer1000[this.i] * TARGET[this.i] / 1000;
    const mean = vs.reduce((a, b) => a + b, 0) / vs.length;
    const steady = vs.length >= 4 && t - this.recent[0][0] >= 3 && Math.max(...vs) - Math.min(...vs) < 2;
    if (steady && mean > expect * 0.72 && mean < expect * 1.35 && t - this.since > 4) {
      this.readings[this.i] = { kmh: mean, rpm: TARGET[this.i] };
      this.next();
    } else if (t - this.since > 45) this.prompt();
  }
  next() {
    if (this.i < 4) { this.i++; this.prompt(); return; }
    this.finish();
  }
  finish() {
    const got = this.readings.filter(Boolean).length, gears = got ? gearingFrom(this.readings) : null;
    this.i = 5; this.paintGears();
    $('calTitle').textContent = gears ? 'Calibrated' : 'Not calibrated';
    const text = gears ? `Done. ${got} of 5 gears measured.` : got ? 'Those readings do not fit together. Please try again.' : 'No gears were measured.';
    if (gears) { saved.gears = gears; save(); applyGears(); }
    const s = this; end(); s.sound = false;
    $('calText').textContent = text;
    try { speechSynthesis.speak(new SpeechSynthesisUtterance(text)); } catch { /* text only */ }
    calButtons(false);
  }
  tick() { return { rpm: 0, throttle: 0, gear: Math.min(5, this.i + 1), kmh: this.kmh }; }
}
function calButtons(running) { $('calGo').hidden = running; $('calSkip').hidden = !running; $('calDone').textContent = running ? 'Stop' : 'Back'; }
function openCalibration() {
  show('calibrate'); calButtons(false);
  $('calTitle').textContent = 'Teach it your gearbox';
  $('calText').textContent = 'Find an open road and let a passenger hold the phone. A voice names a gear and revs. Hold that until it calls the next one. Fifth needs about 85 km/h. Stay within the limit and skip any gear you need to.';
  $('calGears').innerHTML = (saved.gears || DEFAULT_CAR.kmhPer1000).map((k, i) => `<li class="${saved.gears ? 'ok' : ''}"><b>${i + 1}</b>${TARGET[i]}</li>`).join('');
}

// ---------------------------------------------------------------- buttons
function usePack(parsed) {
  end(); ctx?.close(); ctx = audio = null;
  pack = parsed; dash.setCar(pack.car);
}
function paintCars() {
  $('cars').hidden = cars.length < 2;
  $('cars').replaceChildren(...cars.map((id) => {
    const b = document.createElement('button');
    b.className = id === pack?.car ? 'btn main' : 'btn';
    b.textContent = CARS[id].name;
    b.addEventListener('click', () => chooseCar(id));
    return b;
  }));
}
async function chooseCar(id) {
  try {
    const buffer = await loadPack(id);
    if (buffer) { usePack(parsePack(buffer)); saved.car = id; save(); }
  } catch (err) { status(err.message || 'Could not load that car.', true); }
  paintCars();
}
async function takePack(e) {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  status('Loading sound');
  try {
    const buffer = await file.arrayBuffer();
    const parsed = parsePack(buffer);
    if (!CARS[parsed.car]) throw new Error('This pack is for a car this version does not know.');
    await savePack(buffer);
    usePack(parsed); saved.car = parsed.car; save();
    cars = Object.keys(CARS).filter((id) => id === parsed.car || cars.includes(id));
    paintCars(); ready(); show('home'); status(`${CARS[parsed.car].name} loaded`);
  } catch (err) { status(err.message || 'Could not read that file.', true); }
}
// In Safari on the phone, offer the Home Screen first: the installed app keeps its own files.
let inSafari = navigator.standalone === false && 'ontouchend' in document;
function ready() { $('install').hidden = !inSafari; $('needPack').hidden = inSafari || !!pack; $('havePack').hidden = inSafari || !pack; }
$('skipInstall').addEventListener('click', () => { inSafari = false; ready(); });

$('packFile').addEventListener('change', takePack);
$('packFile2').addEventListener('change', takePack);
$('packFile3').addEventListener('change', takePack);
$('drive').addEventListener('click', () => { wakeAudio(); begin(new DriveSession()); audio.start(); $('fire').hidden = true; show('drive'); });
$('arm').addEventListener('click', () => { wakeAudio(); begin(new DriveSession(true)); $('fire').hidden = false; show('drive'); });
$('fire').addEventListener('click', () => session?.fire?.());
$('play').addEventListener('click', () => { wakeAudio(); begin(new PlaySession()); audio.start(); show('play'); $('throttle').value = $('brake').value = 0; });
$('demo').addEventListener('click', () => session?.startDemo());
$('up').addEventListener('click', () => { const c = session?.car; if (c && !session.driver && c.gear < 5) c.shift(c.gear + 1); });
$('down').addEventListener('click', () => { const c = session?.car; if (c && !session.driver && c.gear > 1) c.shift(c.gear - 1); });
document.querySelectorAll('[data-stop]').forEach((b) => b.addEventListener('click', () => {
  const sounding = session && !session.engineOff && audio;
  if (sounding) audio.shutOff();
  end(!!sounding); show('home');
}));

const rev = $('rev'), hold = (on) => (e) => { e.preventDefault(); if (session) session.revving = on && !rev.disabled; };
rev.addEventListener('pointerdown', hold(true));
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) rev.addEventListener(ev, hold(false));
rev.addEventListener('contextmenu', (e) => e.preventDefault());

$('calibrate').addEventListener('click', openCalibration);
$('calGo').addEventListener('click', () => { calButtons(true); begin(new CalibrationSession()); });
$('calSkip').addEventListener('click', () => session?.next?.());
$('calDone').addEventListener('click', () => { if (session) { end(); openCalibration(); } else show('home'); });

const FORMAT = { volume: (v) => `${v}%`, bass: (v) => `${v > 0 ? '+' : ''}${v} dB`, burble: (v) => `${v}%`, delay: (v) => `${v} ms`, keyfeel: (v) => `${v}%` };
for (const key of Object.keys(FORMAT)) {
  const input = $(key), out = input.nextElementSibling;
  input.value = saved[key]; out.textContent = FORMAT[key](saved[key]);
  input.addEventListener('input', () => { saved[key] = +input.value; out.textContent = FORMAT[key](saved[key]); save(); audio?.setSettings(audioSettings()); });
}
$('openSettings').addEventListener('click', () => show('settings'));
$('closeSettings').addEventListener('click', () => show('home'));
$('resetGears').addEventListener('click', () => { saved.gears = null; save(); applyGears(); status('Back to guessed gearing'); });

// ---------------------------------------------------------------- start
show('home'); end();
storedCars().then(async (ids) => {
  cars = Object.keys(CARS).filter((id) => ids.includes(id));
  if (cars.length) await chooseCar(cars.includes(saved.car) ? saved.car : cars[0]);
}).catch(() => status('This browser is blocking storage, so the sound pack cannot be kept.', true)).finally(ready);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
