import { Drivetrain, SpeedFilter, DEFAULT_CAR, toC63, gearingFrom } from './drivetrain.js';
import { EngineAudio } from './engine-audio.js';
import { PhoneSensors } from './sensors.js';
import { SimCar, SimDriver, SimSensors, DEMO_LEGS } from './sim.js';
import { savePack, loadPack, parsePack } from './pack-store.js';

const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const now = () => performance.now() / 1000;

// ---------------------------------------------------------------- saved state
const DEFAULTS = { volume: 80, bass: 4, crackle: 60, delay: 180, gears: null, mount: null };
// The first run picks up version 1's settings and calibration when it can see them.
let saved = { ...DEFAULTS };
try { saved = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('figo63-2') || localStorage.getItem('figo63') || '{}') }; } catch { /* defaults */ }
const save = () => localStorage.setItem('figo63-2', JSON.stringify(saved));

let pack = null, ctx = null, audio = null, screen = 'home', session = null, wake = null;
const train = new Drivetrain();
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

// ---------------------------------------------------------------- dial
const MAX = 8000, SWEEP = 130;
const angle = (rpm) => -SWEEP + clamp(rpm, 0, MAX) / MAX * 2 * SWEEP;
(function drawDial() {
  const at = (deg, r) => { const a = deg * Math.PI / 180; return [Math.sin(a) * r, -Math.cos(a) * r].map((n) => n.toFixed(2)); };
  const arc = (a, b, r) => `M${at(a, r)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${at(b, r)}`;
  let h = '<circle r="196" fill="#14161a" stroke="#4a505a" stroke-width="3"/>';
  h += `<path d="${arc(angle(7000), angle(MAX), 180)}" stroke="#ff3b28" stroke-width="10" fill="none"/>`;
  for (let r = 0; r <= MAX; r += 250) {
    const major = r % 1000 === 0, d = angle(r), red = r >= 7000;
    h += `<path d="M${at(d, 186)}L${at(d, major ? 160 : r % 500 ? 176 : 169)}" stroke="${red ? '#ff3b28' : '#eef0f2'}" stroke-width="${major ? 4 : 1.6}"/>`;
    if (major) { const [x, y] = at(d, 133); h += `<text x="${x}" y="${y}" class="${red ? 'red' : ''}">${r / 1000}</text>`; }
  }
  h += '<text class="unit" y="-62">1/min x 1000</text>';
  h += '<g id="needle"><path d="M-5 22L-1.6 -172L1.6 -172L5 22Z" fill="#ff3b28"/><circle r="17" fill="#2a2e35" stroke="#4a505a" stroke-width="2"/></g>';
  $('dial').innerHTML = h;
})();
const needle = document.getElementById('needle');
let shown = 0;
function paint(rpm, gear, kmh, load) {
  shown += (rpm - shown) * 0.45;
  needle.setAttribute('transform', `rotate(${angle(shown).toFixed(2)})`);
  $('gear').textContent = gear;
  $('speed').textContent = Math.round(kmh);
  $('load').style.transform = `scaleX(${clamp(load, 0, 1).toFixed(3)})`;
}

// ---------------------------------------------------------------- sound
function audioSettings() {
  return { volume: (saved.volume / 100) ** 1.5, bass: saved.bass, crackle: saved.crackle / 100 };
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
function end() {
  session?.stop?.(); session = null;
  audio?.stop(); wake?.release?.(); wake = null;
  status(); paint(0, 'N', 0, 0); shown = 0; needle.setAttribute('transform', `rotate(${angle(0)})`);
}
function frame() {
  if (!session) return;
  const s = session.tick();
  if (session.sound !== false) {
    if (ctx.state !== 'running' && !document.hidden) ctx.resume();
    audio.update(s.rpm, s.throttle, s.event);
  }
  paint(session.sound === false ? 0 : s.rpm, s.gear, s.kmh, s.throttle);
  requestAnimationFrame(frame);
}

/** Free revving, for the hold-to-rev button and the test controls. */
class FreeRev {
  constructor() { this.rpm = pack.idle; this.throttle = 0; this.t = now(); }
  step(pressed) {
    const t = now(), dt = Math.min(0.1, t - this.t); this.t = t;
    const goal = pressed ? 6600 : pack.idle;
    this.rpm += (goal - this.rpm) * (1 - Math.exp(-dt / (pressed ? 0.45 : 0.6)));
    this.throttle += ((pressed ? 0.9 : 0) - this.throttle) * (1 - Math.exp(-dt / 0.05));
    return this;
  }
}

class DriveSession {
  constructor() {
    this.filter = new SpeedFilter(); this.free = new FreeRev(); this.problems = new Set(); this.last = now(); this.lastMotion = -9;
    this.event = null;
    this.sensors = new PhoneSensors({
      memory: saved.mount,
      onMotion: (t, a, grade) => { this.lastMotion = t; this.advance(t, a, grade); },
      onGps: (t, v) => { this.problems.delete('gps'); this.filter.gps(t, v); },
      onProblem: (p) => this.problems.add(p),
    });
    this.ready = this.sensors.start();
  }
  stop() { this.sensors.stop(); this.keepMount(); }
  keepMount() { const m = this.sensors.finder.remember(); if (m) { saved.mount = m; save(); } }
  advance(t, a, grade) {
    const dt = Math.min(0.1, t - this.last); this.last = t;
    if (dt <= 0) return;
    this.filter.motion(t, a);
    train.step(dt, this.filter.v, this.filter.a, grade, saved.delay / 1000);
    if (train.event) this.event = train.event;
  }
  tick() {
    const t = now();
    // Without motion data, run on GPS alone.
    if (t - this.lastMotion > 0.3) this.advance(t, null, 0);
    const kmh = this.filter.v * 3.6, moving = kmh > 5;
    $('rev').disabled = moving || this.filter.gpsAge > 5;
    if (moving) this.revving = false;
    this.say(moving);
    const event = this.event; this.event = null;
    const free = this.free.step(this.revving);
    if (!moving && (this.revving || free.rpm > pack.idle * 1.15) && train.mode === 'idle') {
      return { rpm: free.rpm, throttle: free.throttle, gear: 'N', kmh, event: null };
    }
    return { rpm: toC63(train.rpm, train.car, pack.idle), throttle: train.throttle, gear: train.mode === 'idle' ? 'N' : train.gear, kmh, event };
  }
  say(moving) {
    const p = this.problems;
    if (p.has('location')) status('Location is off for this app. Allow it in Settings, Privacy, Location Services.', true);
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
    let event = null;
    while (left > 0) {
      const dt = Math.min(1 / 60, left); left -= dt;
      const gear = this.car.gear;
      if (this.driver) {
        this.driver.step(dt);
        const r = this.sensors.read(this.car);
        this.filter.motion(this.car.t, r.accel);
        if (r.gps !== null) this.filter.gps(this.car.t, r.gps);
        train.step(dt, this.filter.v, this.filter.a);
        event = train.event || event;
      } else {
        this.car.throttle = $('throttle').value / 100; this.car.brake = $('brake').value / 100;
        this.car.step(dt);
        if (this.car.gear > gear) event = 'up';
      }
    }
    const kmh = this.car.v * 3.6;
    if (this.driver) {
      status(`Demo: guessing gear ${train.gear}, really in ${this.car.gear}`);
      if (this.car.t > DEMO_LEGS.reduce((a, l) => a + l[0], 0)) { this.driver = null; this.car = new SimCar(); status('Demo finished'); }
      return { rpm: toC63(train.rpm, train.car, pack.idle), throttle: train.throttle, gear: train.mode === 'idle' ? 'N' : train.gear, kmh, event };
    }
    return { rpm: toC63(clamp(this.car.rpm, 800, 6200), DEFAULT_CAR, pack.idle), throttle: this.car.clutch > 0 ? 0 : this.car.throttle, gear: this.car.gear, kmh, event };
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
async function takePack(e) {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  status('Loading sound');
  try {
    const buffer = await file.arrayBuffer();
    const parsed = parsePack(buffer);
    await savePack(buffer);
    pack = parsed; end(); ctx?.close(); ctx = audio = null;
    ready(); show('home'); status('Sound pack loaded');
  } catch (err) { status(err.message || 'Could not read that file.', true); }
}
function ready() { $('needPack').hidden = !!pack; $('havePack').hidden = !pack; }

$('packFile').addEventListener('change', takePack);
$('packFile2').addEventListener('change', takePack);
$('drive').addEventListener('click', () => { wakeAudio(); begin(new DriveSession()); audio.start(); show('drive'); });
$('play').addEventListener('click', () => { wakeAudio(); begin(new PlaySession()); audio.start(); show('play'); $('throttle').value = $('brake').value = 0; });
$('demo').addEventListener('click', () => session?.startDemo());
$('up').addEventListener('click', () => { const c = session?.car; if (c && !session.driver && c.gear < 5) c.shift(c.gear + 1); });
$('down').addEventListener('click', () => { const c = session?.car; if (c && !session.driver && c.gear > 1) c.shift(c.gear - 1); });
document.querySelectorAll('[data-stop]').forEach((b) => b.addEventListener('click', () => { end(); show('home'); }));

const rev = $('rev'), hold = (on) => (e) => { e.preventDefault(); if (session) session.revving = on && !rev.disabled; };
rev.addEventListener('pointerdown', hold(true));
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) rev.addEventListener(ev, hold(false));
rev.addEventListener('contextmenu', (e) => e.preventDefault());

$('calibrate').addEventListener('click', openCalibration);
$('calGo').addEventListener('click', () => { calButtons(true); begin(new CalibrationSession()); });
$('calSkip').addEventListener('click', () => session?.next?.());
$('calDone').addEventListener('click', () => { if (session) { end(); openCalibration(); } else show('home'); });

const FORMAT = { volume: (v) => `${v}%`, bass: (v) => `${v > 0 ? '+' : ''}${v} dB`, crackle: (v) => `${v}%`, delay: (v) => `${v} ms` };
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
loadPack().then((b) => { if (b) pack = parsePack(b); }).catch(() => status('This browser is blocking storage, so the sound pack cannot be kept.', true)).finally(ready);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
