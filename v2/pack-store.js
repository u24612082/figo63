// Reads the sound pack and keeps it on the phone. The pack is never uploaded anywhere.

export function parsePack(buffer) {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)));
  if (magic !== 'C63P') throw new Error('That is not a Figo63 sound pack. Pick a file ending in .pack.');
  const n = view.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, n)));
  const base = 8 + n;
  const last = head.entries.reduce((m, e) => Math.max(m, e.offset + e.samples), 0);
  if (base + last * 2 > buffer.byteLength) throw new Error('The sound pack is incomplete. AirDrop it again.');
  const all = head.entries.map((e) => {
    const pcm = new Int16Array(buffer, base + e.offset * 2, e.samples);
    const data = new Float32Array(e.samples);
    for (let i = 0; i < e.samples; i++) data[i] = pcm[i] / 32768;
    return { kind: e.kind, rpm: e.rpm, data };
  });
  // Version 2 packs carry a "side" signal next to each loop, for stereo.
  const sounds = all.filter((s) => !s.kind.endsWith('.side'));
  for (const s of sounds) s.side = all.find((x) => x.kind === `${s.kind}.side` && x.rpm === s.rpm)?.data || null;
  return { car: head.car || 'c63', name: head.name, version: head.version, idle: head.idle || 850, sampleRate: head.sampleRate, sounds };
}

function db() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('figo63-2', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

async function run(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction('files', mode);
    const req = fn(tx.objectStore('files'));
    tx.oncomplete = () => { d.close(); resolve(req.result); };
    tx.onerror = tx.onabort = () => { d.close(); reject(tx.error); };
  });
}

/** One pack per car. The C63 keeps the key it has always had. */
export async function savePack(buffer) {
  const { car } = parsePack(buffer); // refuse a bad file before replacing a good one
  await run('readwrite', (s) => s.put(buffer, `${car}.pack`));
  try { await navigator.storage?.persist?.(); } catch { /* best effort */ }
}

export const loadPack = (car = 'c63') => run('readonly', (s) => s.get(`${car}.pack`));

/** Ids of the cars whose packs are on this phone. */
export const storedCars = async () => (await run('readonly', (s) => s.getAllKeys())).map((k) => String(k).replace('.pack', ''));
