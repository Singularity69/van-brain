// Bluetooth drivers. Each one takes a connected GATT server and reports readings. None of them change device settings.
import {
  BM_MODELS, bmStartCommand, decodeBm, readCommand, parseReply, isEncryptedHello, modelName, word, hex,
} from './protocol.js';

const uuid16 = (n) => `0000${n}-0000-1000-8000-00805f9b34fb`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const bytesOf = (dv) => new Uint8Array(dv.buffer.slice(dv.byteOffset, dv.byteOffset + dv.byteLength));

function send(ch, data) {
  if (ch.properties?.write && ch.writeValueWithResponse) return ch.writeValueWithResponse(data);
  if (ch.properties?.writeWithoutResponse && ch.writeValueWithoutResponse) return ch.writeValueWithoutResponse(data);
  return ch.writeValue(data);
}

async function open(server, service, chars, notFound) {
  try {
    const s = await server.getPrimaryService(uuid16(service));
    return await Promise.all(chars.map((c) => s.getCharacteristic(uuid16(c))));
  } catch {
    throw Object.assign(new Error(notFound), { fatal: true });
  }
}

/** ctx: { signal: AbortSignal, onReading(reading) }. Resolves only when stopped; throws on failure. */
async function runUte(server, { signal, onReading }) {
  const [write, notify] = await open(server, 'fff0', ['fff3', 'fff4'],
    'This is not a battery monitor I know (BM2, BM6 or BM7 type). Run Capture and send me the result.');
  let model = null;
  let last = Date.now();
  const onData = async (e) => {
    const r = await decodeBm(bytesOf(e.target.value), model ? [model] : BM_MODELS);
    if (!r || signal.aborted) return;
    model = r.model;
    last = Date.now();
    onReading(r);
  };
  notify.addEventListener('characteristicvaluechanged', onData);
  try {
    await notify.startNotifications();
    // A BM2 starts talking by itself. BM6 and BM7 wait for a start command, so only send one if it stays quiet.
    for (const m of [null, 'BM6', 'BM7']) {
      if (m) await send(write, await bmStartCommand(m));
      for (let i = 0; i < 16 && !model && !signal.aborted; i++) await sleep(250);
      if (model || signal.aborted) break;
    }
    if (!model && !signal.aborted) {
      throw Object.assign(new Error('Connected, but its readings are in a format I don’t know. Run Capture and send me the result.'), { fatal: true });
    }
    while (!signal.aborted) {
      await sleep(1000);
      if (Date.now() - last > 60000) throw new Error('Monitor went quiet');
    }
  } finally {
    notify.removeEventListener('characteristicvaluechanged', onData);
  }
}

async function runBluetti(server, { signal, onReading }) {
  const [write, notify] = await open(server, 'ff00', ['ff02', 'ff01'], 'That doesn’t look like a BLUETTI. Tap Connect and pick the BLUETTI.');
  let buf = [];
  let wake = () => {};
  let encrypted = false;
  const onData = (e) => {
    const b = bytesOf(e.target.value);
    if (isEncryptedHello(b)) encrypted = true;
    else buf.push(...b);
    wake();
  };
  const read = async (addr, count) => {
    buf = [];
    const until = Date.now() + 5000;
    await send(write, readCommand(addr, count));
    for (;;) {
      if (encrypted) {
        throw Object.assign(new Error('This BLUETTI uses encrypted Bluetooth, which isn’t supported yet. Tell me the model.'), { fatal: true });
      }
      const body = parseReply(buf, count);
      if (body) return body;
      const left = until - Date.now();
      if (left <= 0) throw new Error('BLUETTI didn’t answer');
      await new Promise((r) => { wake = r; setTimeout(r, left); });
    }
  };
  const tryName = async (addr, swapped) => {
    try { return modelName(await read(addr, 6), swapped); } catch (e) { if (e.fatal) throw e; return null; }
  };

  notify.addEventListener('characteristicvaluechanged', onData);
  try {
    await notify.startNotifications();
    await sleep(500); // time for an encryption challenge to turn up
    // Newer register layout first: some newer units also fill in the old name register.
    let model = await tryName(110, true);
    const v2 = !!model;
    model ??= await tryName(10, false);
    if (!model) throw new Error('Connected, but couldn’t read the BLUETTI model');

    while (!signal.aborted) {
      let r;
      if (v2) {
        const one = async (a) => word(await read(a, 1));
        r = { soc: await one(102), dcOut: await one(140), acOut: await one(142), dcIn: await one(144), acIn: await one(146) };
      } else {
        const b = await read(36, 8);
        r = { dcIn: word(b, 0), acIn: word(b, 1), acOut: word(b, 2), dcOut: word(b, 3), soc: word(b, 7) };
      }
      if (r.soc > 100) throw new Error('BLUETTI sent a battery level that makes no sense');
      if (!signal.aborted) onReading({ model, ...r });
      for (let i = 0; i < 10 && !signal.aborted; i++) await sleep(1000);
    }
  } finally {
    notify.removeEventListener('characteristicvaluechanged', onData);
  }
}

export const DRIVERS = {
  ute: { run: runUte, services: [uuid16('fff0')] },
  bluetti: { run: runBluetti, services: [uuid16('ff00')] },
};

/* ---------- capture: record what an unknown device sends, so a driver can be written ---------- */

// Browsers only show services asked for by name. These are the ones most battery gear uses.
const COMMON = [
  '1800', '180a', '180f', 'fff0', 'ffe0', 'ffe5', 'ff00', 'ff10', 'ffb0', 'ffd0', 'ffc0', 'ff90', 'ff80', 'fee7', 'fee0',
  'ae00', 'ae30', 'abf0', 'a002', '00ff', '18f0', 'f000', 'fe59',
].map(uuid16).concat([
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip UART
  '0003cdd0-0000-1000-8000-00805f9b0131', // USR UART
  '4fafc201-1fb5-459e-8fcc-c5c9c331914b', // ESP32 sample
]);

export function parseUuids(text) {
  return (text || '').toLowerCase().split(/[\s,;]+/)
    .map((s) => (/^[0-9a-f]{4}$/.test(s) ? uuid16(s) : s))
    .filter((s) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s));
}

export const captureServices = (extra) => [...new Set([...COMMON, ...parseUuids(extra)])];

/** Listens and reads only. Never writes to the device. */
export async function capture(server, name, seconds, log, signal) {
  const t0 = Date.now();
  log(`device: ${name || 'no name'}`);
  let services = [];
  try { services = await server.getPrimaryServices(); } catch { /* none of ours */ }
  if (!services.length) { log('no known services found'); return 0; }
  let packets = 0;
  const stop = [];
  try {
    for (const s of services) {
      log(`service ${s.uuid}`);
      let chars = [];
      try { chars = await s.getCharacteristics(); } catch (e) { log(`  could not list: ${e.message}`); }
      for (const c of chars) {
        const p = ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => c.properties[k]);
        log(`  char ${c.uuid} [${p.join(' ')}]`);
        if (c.properties.read) {
          try { log(`    read ${hex(bytesOf(await c.readValue()))}`); } catch (e) { log(`    read failed: ${e.message}`); }
        }
        if (c.properties.notify || c.properties.indicate) {
          const on = (e) => { packets++; log(`+${((Date.now() - t0) / 1000).toFixed(1)}s ${c.uuid} ${hex(bytesOf(e.target.value))}`); };
          c.addEventListener('characteristicvaluechanged', on);
          stop.push(() => c.removeEventListener('characteristicvaluechanged', on));
          try { await c.startNotifications(); } catch (e) { log(`    notify failed: ${e.message}`); }
        }
      }
    }
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end && !signal.aborted) await sleep(250);
  } finally {
    stop.forEach((f) => f());
  }
  log(`done: ${packets} packets`);
  return packets;
}
