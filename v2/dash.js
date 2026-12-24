// The instrument cluster, drawn after the W204 C63: twin gauge, speedo round a screen, rev counter.
// Other cars keep the layout and change the rev scale and lettering.
import { CARS } from './cars.js';

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const f1 = (n) => n.toFixed(1);
/** Point at `deg` clockwise from the top. */
const at = (deg, r, cx = 0, cy = 0) => { const a = deg * Math.PI / 180; return `${f1(cx + Math.sin(a) * r)} ${f1(cy - Math.cos(a) * r)}`; };
const arc = (a, b, r) => `M${at(a, r)}A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${at(b, r)}`;

// ---------------------------------------------------------------- lettering
// Wide, square strokes like the dial's own. Each glyph is [width, path] in a box 12 high.
const GLYPH = {
  0: [10, 'M2 0H8Q10 0 10 2V10Q10 12 8 12H2Q0 12 0 10V2Q0 0 2 0Z'], 1: [5, 'M0 2.5L4 0H5V12'],
  2: [10, 'M0 0H8Q10 0 10 2V4Q10 6 8 6H2Q0 6 0 8V12H10'], 3: [10, 'M0 0H8Q10 0 10 2V4Q10 6 8 6H3M8 6Q10 6 10 8V10Q10 12 8 12H0'],
  4: [10, 'M7.5 12V0L0 8.8H10'], 5: [10, 'M9.6 0H0V5.2H8Q10 5.2 10 7.2V10Q10 12 8 12H0'],
  6: [10, 'M9.4 0H2Q0 0 0 2V10Q0 12 2 12H8Q10 12 10 10V7.4Q10 5.4 8 5.4H0'], 7: [10, 'M0 0H10L4 12'],
  8: [10, 'M2 0H8Q10 0 10 2V4Q10 6 8 6H2Q0 6 0 4V2Q0 0 2 0ZM2 6H8Q10 6 10 8V10Q10 12 8 12H2Q0 12 0 10V8Q0 6 2 6Z'],
  9: [10, 'M.6 12H8Q10 12 10 10V2Q10 0 8 0H2Q0 0 0 2V4.6Q0 6.6 2 6.6H10'],
  A: [11, 'M0 12L5.5 0L11 12M2.2 8H8.8'], M: [12, 'M0 12V0L6 8L12 0V12'], G: [10, 'M10 0H2Q0 0 0 2V10Q0 12 2 12H10V6.4H6'],
  V: [10, 'M0 0L5 12L10 0'], N: [10, 'M0 12V0L10 12V0'], P: [10, 'M0 12V0H8Q10 0 10 2V5Q10 7 8 7H0'], U: [10, 'M0 0V10Q0 12 2 12H8Q10 12 10 10V0'],
  '.': [1, 'M.5 10.4V12.6'], '-': [5, 'M0 6H5'], '/': [6, 'M0 12L6 0'], ':': [1, 'M.5 2.6V4.6M.5 8V10'], ' ': [4, ''],
};
const GAP = 3.4;
/** Text centred on x, y. */
function text(s, x, y, size, { weight = 1.9, colour = '#f2f4f5', skew = 0, extra = '' } = {}) {
  let w = -GAP; for (const c of s) w += GLYPH[c][0] + GAP;
  let h = '', at = 0;
  for (const c of s) { if (GLYPH[c][1]) h += `<path transform="translate(${f1(at)})" d="${GLYPH[c][1]}"/>`; at += GLYPH[c][0] + GAP; }
  const k = size / 12;
  return `<g ${extra} transform="translate(${f1(x)} ${f1(y)}) skewX(${-skew}) scale(${k.toFixed(3)}) translate(${f1(-w / 2)} -6)" fill="none" stroke="${colour}" stroke-width="${weight}" stroke-linejoin="round">${h}</g>`;
}

// ---------------------------------------------------------------- shared parts
const RED = '#e3261b';
const defs = (id) => `<defs>
  <linearGradient id="${id}c" x1="0" y1="0" x2=".35" y2="1"><stop offset="0" stop-color="#fdfefe"/><stop offset=".22" stop-color="#8d949b"/><stop offset=".5" stop-color="#25282c"/><stop offset=".8" stop-color="#4c5157"/><stop offset="1" stop-color="#c3c8cd"/></linearGradient>
  <linearGradient id="${id}b" x1="0" y1="0" x2=".2" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#d5d8da"/><stop offset="1" stop-color="#a9aeb2"/></linearGradient>
  <radialGradient id="${id}t" cy=".38"><stop offset=".55" stop-color="#050607"/><stop offset=".9" stop-color="#15171a"/><stop offset="1" stop-color="#26292d"/></radialGradient>
  <radialGradient id="${id}f"><stop offset="0" stop-color="#17191c"/><stop offset="1" stop-color="#08090a"/></radialGradient>
  <linearGradient id="${id}n" x1="0" x2="1"><stop offset="0" stop-color="#ff5a45"/><stop offset=".5" stop-color="#e3261b"/><stop offset="1" stop-color="#8d120b"/></linearGradient>
  <linearGradient id="${id}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1019"/><stop offset=".55" stop-color="#172335"/><stop offset=".56" stop-color="#0b0f16"/><stop offset="1" stop-color="#05070a"/></linearGradient>
</defs>`;
// The deep tube with its chrome rim.
const tube = (id) => `<circle r="194" fill="url(#${id}t)" stroke="url(#${id}c)" stroke-width="7"/><circle r="188" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="5"/>`;
const tick = (d, r0, r1, w, colour = '#f2f4f5') => `<path d="M${at(d, r0)}L${at(d, r1)}" stroke="${colour}" stroke-width="${w}"/>`;
const svg = (id, label, body) => `<svg id="${id}" viewBox="-200 -200 400 400" role="img" aria-label="${label}">${body}</svg>`;

// ---------------------------------------------------------------- rev counter
const REV = (rpm, max) => -138 + clamp(rpm, 0, max) / max * 274;
function revs({ dialMax: max, redFrom, badge }) {
  let h = defs('r') + tube('r') + '<circle r="164" fill="url(#rf)"/><circle r="160" fill="none" stroke="url(#rb)" stroke-width="9"/>';
  h += `<path d="${arc(REV(redFrom, max), REV(max, max), 145)}" fill="none" stroke="${RED}" stroke-width="21"/><circle r="84" fill="none" stroke="${RED}" stroke-opacity=".75" stroke-width="1.6"/>`;
  for (let r = 0; r <= max; r += 200) {
    const major = r % 1000 === 0;
    h += tick(REV(r, max), 156, major ? 130 : 143, major ? 5 : 2);
    if (major) { const [x, y] = at(REV(r, max), 108).split(' ').map(Number); h += text(`${r / 1000}`, x, y, 19); }
  }
  h += text(badge[0], 24, 50, 13, { skew: 14, weight: 2.4 }) + text(badge[1], badge[1].length > 2 ? 68 : 62, 50, 13, { skew: 14, weight: 2.4 });
  h += '<text x="0" y="112" class="tiny">x1000 r/min</text>';
  h += '<g id="revNeedle"><path d="M-4.5 30L-2 -146H2L4.5 30Z" fill="url(#rn)"/></g><circle r="21" fill="#1b1e21" stroke="#3b4046" stroke-width="2"/>';
  return svg('tach', 'Revs', h);
}

// ---------------------------------------------------------------- speedometer
const KMH = (v) => -121 + clamp(v, 0, 320) / 320 * 242;
function speedo({ mark }) {
  let h = defs('s') + tube('s') + '<circle r="172" fill="#060708"/><circle r="156" fill="none" stroke="url(#sb)" stroke-width="28"/>';
  for (let v = 0; v <= 320; v += 5) h += tick(KMH(v), 170, v % 20 ? (v % 10 ? 160 : 150) : 142, v % 20 ? 1.8 : 4, '#0a0b0c');
  for (let v = 0; v <= 320; v += 20) {
    const [x, y] = at(KMH(v), v < 100 ? 123 : 118).split(' ').map(Number);
    h += text(`${v}`, x, y, v < 100 ? 11.5 : v % 40 ? 8 : 10.5, { weight: 2 });
  }
  h += '<circle r="98" fill="url(#ss)" stroke="#23272c" stroke-width="1.5"/>';
  h += text(mark, 0, 113, 11, { skew: 14, weight: 2.6 }) + '<text x="0" y="134" class="tiny">km/h</text>';
  // The screen: road speed, gear, shift prompt, gear row, clock.
  h += '<rect x="-40" y="-82" width="80" height="29" rx="5" fill="#ffffff" fill-opacity=".07" stroke="#8b96a5" stroke-opacity=".6"/><g id="digits"></g>';
  h += '<g id="bigGear"></g><g id="row"></g><g id="clock"></g>';
  h += `<g id="shiftUp" visibility="hidden"><rect x="42" y="-26" width="40" height="24" rx="4" fill="${RED}"/>${text('UP', 62, -14, 11, { weight: 2.6, colour: '#fff' })}</g>`;
  // Only the tip shows, as on the car, because the screen fills the middle.
  h += '<g id="speedNeedle"><path d="M-5 -101L-3 -166H3L5 -101Z" fill="url(#sn)" stroke="#5a0b06" stroke-width=".8"/></g>';
  return svg('speedo', 'Speed', h);
}

// ---------------------------------------------------------------- twin gauge
const LEFT = (x) => -128 + clamp(x, 0, 1) * 76, RIGHT = (c) => 128 - (clamp(c, 40, 120) - 40) / 80 * 76;
const PIVOT = 34;
/** Rotation that points a needle on an off-centre pivot at a mark on the ring. */
const aim = (deg, px) => { const [x, y] = at(deg, 146).split(' ').map(Number); return Math.atan2(x - px, -(y - 12)) * 180 / Math.PI; };
function twin() {
  let h = defs('t') + tube('t') + '<circle r="164" fill="url(#tf)"/><circle r="160" fill="none" stroke="url(#tb)" stroke-width="9"/>';
  h += `<circle r="84" fill="none" stroke="${RED}" stroke-opacity=".75" stroke-width="1.6"/><path d="${arc(RIGHT(120), RIGHT(112), 148)}" fill="none" stroke="${RED}" stroke-width="16"/>`;
  for (let i = 0; i <= 8; i++) {
    const w = i % 4 === 0 ? 5 : 2, r = i % 4 === 0 ? 130 : 143;
    h += tick(LEFT(i / 8), 156, r, w) + tick(RIGHT(40 + i * 10), 156, r, w);
  }
  const mark = (s, d, r) => { const [x, y] = at(d, r).split(' ').map(Number); return text(s, x, y, 15); };
  h += mark('0', LEFT(0), 110) + mark('1/2', LEFT(0.5), 108) + mark('1', LEFT(1), 112) + mark('40', RIGHT(40), 106) + mark('80', RIGHT(80), 110) + mark('120', RIGHT(120), 102);
  // Pedal and thermometer.
  h += '<g fill="none" stroke="#f2f4f5" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><path d="M-44 92L-32 58L-22 62L-34 96ZM-50 98H-22"/><path d="M34 82V58M34 64H42M34 72H42M20 96Q25 91 30 96T40 96T50 96"/><circle cx="34" cy="85" r="3" fill="#f2f4f5"/></g>';
  h += `<g transform="translate(-${PIVOT} 12)"><g id="loadNeedle"><path d="M-3.5 18L-1.6 -106H1.6L3.5 18Z" fill="url(#tn)"/></g><circle r="14" fill="#1b1e21" stroke="#3b4046" stroke-width="2"/></g>`;
  h += `<g transform="translate(${PIVOT} 12)"><g id="heatNeedle"><path d="M-3.5 18L-1.6 -106H1.6L3.5 18Z" fill="url(#tn)"/></g><circle r="14" fill="#1b1e21" stroke="#3b4046" stroke-width="2"/></g>`;
  return svg('twin', 'Throttle and temperature', h);
}

export class Dash {
  constructor(box) { this.box = box; this.heat = 40; this.setCar('c63'); }

  setCar(id) {
    const box = this.box;
    this.car = CARS[id] || CARS.c63;
    box.innerHTML = twin() + speedo(this.car) + revs(this.car);
    const $ = (id) => box.querySelector(`#${id}`);
    this.el = Object.fromEntries(['revNeedle', 'speedNeedle', 'loadNeedle', 'heatNeedle', 'digits', 'bigGear', 'row', 'clock', 'shiftUp'].map((id) => [id, $(id)]));
    this.was = {}; this.reset();
  }

  /** Redraw a part only when what it shows has changed. */
  set(id, value, draw) { if (this.was[id] !== value) { this.was[id] = value; draw(this.el[id], value); } }
  turn(id, deg) { this.set(id, deg.toFixed(1), (e, d) => e.setAttribute('transform', `rotate(${d})`)); }

  reset() { this.rpm = this.kmh = this.load = 0; this.paint({ rpm: 0, gear: 'N', kmh: 0, load: 0, dt: 0 }); }

  paint({ rpm, gear, kmh, load, dt }) {
    this.rpm += (rpm - this.rpm) * 0.45; this.kmh += (kmh - this.kmh) * 0.2; this.load += (clamp(load, 0, 1) - this.load) * 0.25;
    // Warms up like a real engine. For show: the phone cannot read the car's temperature.
    if (rpm > 0) this.heat += (90 - this.heat) * Math.min(1, dt / 150);
    this.turn('revNeedle', REV(this.rpm, this.car.dialMax)); this.turn('speedNeedle', KMH(this.kmh));
    this.turn('loadNeedle', aim(LEFT(this.load), -PIVOT)); this.turn('heatNeedle', aim(RIGHT(this.heat), PIVOT));
    this.set('digits', `${Math.round(kmh)}`, (e, s) => { e.innerHTML = text(s, 0, -67.5, 15, { weight: 2 }); });
    this.set('bigGear', `${gear}`, (e, s) => { e.innerHTML = text(s, 0, -14, 48, { weight: 2 }); });
    this.set('row', `${gear}`, (e, s) => {
      e.innerHTML = ['N', '1', '2', '3', '4', '5'].map((g, i) => {
        const x = -55 + i * 22, on = g === s;
        return (on ? `<rect x="${x - 9.5}" y="22" width="19" height="21" rx="2.5" fill="#f2f4f5"/>` : '') + text(g, x, 32.5, 12, { colour: on ? '#0a0c10' : '#aab3bf', weight: on ? 2.4 : 1.8 });
      }).join('');
    });
    const t = new Date();
    this.set('clock', `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`, (e, s) => { e.innerHTML = text(s, 0, 62, 11, { colour: '#dfe4ea', weight: 1.8 }); });
    this.set('shiftUp', this.rpm > this.car.redline - 500 && gear !== 'N' && `${gear}` !== '5' ? 'visible' : 'hidden', (e, v) => e.setAttribute('visibility', v));
  }
}
