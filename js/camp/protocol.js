// Camp Power protocols: pure byte handling, no Bluetooth and no DOM, so it can be tested in Node.
//
// Sources (all MIT or published write-ups):
//   BM2: github.com/KrystianD/bm2-battery-monitor
//   BM6: github.com/JeffWDH/bm6-battery-monitor     BM7: github.com/slydiman/bm7-battery-monitor
//   BLUETTI: github.com/warhammerkid/bluetti_mqtt and github.com/Patrick762/bluetti-bt-lib

export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/* ---------- 12 V battery monitors (BM2 / BM6 / BM7 and rebadges) ---------- */

// Fixed protocol constants, the same in every unit sold. They protect nothing of ours.
const LEAGEND = [108, 101, 97, 103, 101, 110, 100, 255, 254];
const BM_CONST = {
  BM2: [...LEAGEND, 49, 56, 56, 50, 52, 54, 54],
  BM6: [...LEAGEND, 48, 49, 48, 48, 48, 48, 57],
  BM7: [...LEAGEND, 48, 49, 48, 48, 48, 48, 64],
};
export const BM_MODELS = Object.keys(BM_CONST);
const START = Uint8Array.from([0xd1, 0x55, 0x07, ...new Array(13).fill(0)]);

const imported = {};
const aes = (model) => (imported[model] ??= crypto.subtle.importKey(
  'raw', Uint8Array.from(BM_CONST[model]), 'AES-CBC', false, ['encrypt', 'decrypt'],
));

async function encryptBlock(model, block) {
  const out = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, await aes(model), block);
  return new Uint8Array(out).slice(0, 16); // drop the padding block WebCrypto adds
}

async function decryptBlock(model, block) {
  const key = await aes(model);
  // WebCrypto insists on PKCS7 padding, which these devices don't send. Build the padding block ourselves.
  const pad = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv: block }, key, new Uint8Array(0)));
  const joined = new Uint8Array(32);
  joined.set(block);
  joined.set(pad, 16);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, joined));
}

export const bmStartCommand = (model) => encryptBlock(model, START);
export const bmEncode = encryptBlock; // for the simulator and tests

/** Decode one notification. Works out the model by which key gives a sensible packet. Null if none do. */
export async function decodeBm(packet, models = BM_MODELS) {
  if (packet.length !== 16) return null;
  for (const model of models) {
    const b = await decryptBlock(model, packet);
    if (model === 'BM2') {
      if (b[0] !== 0xf5 || b.slice(8).some((x) => x)) continue;
      const volts = ((b[1] << 4) | (b[2] >> 4)) / 100;
      if (volts <= 30) return { model, volts };
    } else {
      // Fourth byte is the temperature sign. BM7 also sends ff here for a packet with no reading in it.
      if (b[0] !== 0xd1 || b[1] !== 0x55 || b[2] !== 0x07 || b[3] > 1) continue;
      const volts = (((b[7] & 0x0f) << 8) | b[8]) / 100;
      if (volts > 0) return { model, volts, temp: b[3] === 1 ? -b[4] : b[4], soc: b[6] <= 100 ? b[6] : undefined };
    }
  }
  return null;
}

/* ---------- BLUETTI (MODBUS over Bluetooth) ---------- */

export function crc16(bytes) {
  let crc = 0xffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
  }
  return crc;
}

export function withCrc(bytes) {
  const c = crc16(bytes);
  return Uint8Array.from([...bytes, c & 0xff, c >> 8]);
}

/** Read command only. This app never writes a register, so it can't switch anything on or off. */
export const readCommand = (addr, count) => withCrc([1, 3, addr >> 8, addr & 0xff, count >> 8, count & 0xff]);

/** Returns register bytes, or null while the reply is still arriving. Throws on a refusal or bad checksum. */
export function parseReply(buf, count) {
  if (buf.length >= 2 && buf[1] === 0x83) throw new Error('BLUETTI refused that reading');
  const size = 2 * count + 5;
  if (buf.length < size) return null;
  const r = buf.slice(0, size);
  if (r[1] !== 3 || crc16(r.slice(0, -2)) !== (r[size - 2] | (r[size - 1] << 8))) throw new Error('Garbled reply');
  return r.slice(3, -2);
}

/** Newer BLUETTI firmware opens with an encryption challenge that starts with "**". */
export const isEncryptedHello = (b) => b.length >= 2 && b[0] === 0x2a && b[1] === 0x2a;

export function modelName(bytes, swapped) {
  const b = Uint8Array.from(bytes);
  if (swapped) for (let i = 0; i + 1 < b.length; i += 2) [b[i], b[i + 1]] = [b[i + 1], b[i]];
  const s = String.fromCharCode(...b).replace(/\0+$/, '').trim();
  return /^(AC|EB|EP|EL|AP|PR|Handsfree|Elite)[A-Za-z0-9 ]+$/.test(s) ? s : null;
}

export const word = (bytes, i = 0) => (bytes[2 * i] << 8) | bytes[2 * i + 1];

/* ---------- what the number means ---------- */

/** kind: ok | warn | bad | off. Voltage bands are for a 12 V lead-acid battery, which is what a ute normally has. */
export function health({ soc, volts } = {}) {
  if (Number.isFinite(soc)) {
    if (soc <= 20) return { kind: 'bad', text: 'Low' };
    if (soc <= 40) return { kind: 'warn', text: 'Getting low' };
    return { kind: 'ok', text: 'Good' };
  }
  if (Number.isFinite(volts)) {
    if (volts >= 13.2) return { kind: 'ok', text: 'Charging' };
    if (volts >= 12.4) return { kind: 'ok', text: 'Good' };
    if (volts >= 12.0) return { kind: 'warn', text: 'Getting low' };
    return { kind: 'bad', text: 'Low' };
  }
  return { kind: 'off', text: 'No reading' };
}

export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
