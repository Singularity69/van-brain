// Fake Bluetooth for a desktop browser: camp.html?sim. Speaks the real byte formats, so the real drivers run.
// ?sim=enc makes the BLUETTI an encrypted model. ?sim=v1 makes it an older one.
import { bmEncode, withCrc } from './protocol.js';

const mode = new URLSearchParams(location.search).get('sim');
const long = (s) => `0000${s}-0000-1000-8000-00805f9b34fb`;

class Char extends EventTarget {
  constructor(id, props, hooks = {}) { super(); Object.assign(this, { uuid: long(id), properties: props, hooks }); }
  emit(bytes) { this.value = new DataView(Uint8Array.from(bytes).buffer); this.dispatchEvent(new Event('characteristicvaluechanged')); }
  async startNotifications() { this.hooks.start?.(this); }
  async writeValueWithResponse(d) { this.hooks.write?.(new Uint8Array(d)); }
  async readValue() { return new DataView(Uint8Array.from([1, 2, 3]).buffer); }
}

class Dev extends EventTarget {
  constructor(name, service, chars) {
    super();
    const svc = {
      uuid: long(service),
      getCharacteristic: async (u) => { const c = chars.find((x) => x.uuid === u); if (!c) throw new Error('none'); return c; },
      getCharacteristics: async () => chars,
    };
    const server = {
      getPrimaryService: async (u) => { if (u !== svc.uuid) throw new Error('none'); return svc; },
      getPrimaryServices: async () => [svc],
    };
    Object.assign(this, { id: name, name, gatt: { connect: async () => server, disconnect: () => {} } });
  }
}

function ute() {
  const n = new Char('fff4', { notify: true });
  let timer;
  const w = new Char('fff3', { write: true }, {
    write: async (d) => {
      const want = await bmEncode('BM6', Uint8Array.from([0xd1, 0x55, 7, ...new Array(13).fill(0)]));
      if (String(d) !== String(want)) return; // a real BM6 ignores the wrong command
      const v = 1264;
      const beat = async () => n.emit(await bmEncode('BM6', Uint8Array.from([0xd1, 0x55, 7, 0, 24, 0, 86, v >> 8, v & 255, 0, 0, 0, 0, 0, 0, 0])));
      clearInterval(timer);
      timer = setInterval(beat, 1000);
    },
  });
  return new Dev('BM6', 'fff0', [w, n]);
}

function bluetti() {
  const reg = new Map(mode === 'v1'
    ? [[36, 120], [37, 0], [38, 45], [39, 12], [43, 78]]
    : [[102, 64], [140, 18], [142, 230], [144, 310], [146, 0]]);
  const name = (addr, s, swap) => {
    const b = [...s.padEnd(12, '\0')].map((c) => c.charCodeAt(0));
    for (let i = 0; i < 6; i++) reg.set(addr + i, swap ? (b[2 * i + 1] << 8) | b[2 * i] : (b[2 * i] << 8) | b[2 * i + 1]);
  };
  if (mode === 'v1') name(10, 'AC200M'); else name(110, 'AC180', true);
  const n = new Char('ff01', { notify: true }, { start: (c) => mode === 'enc' && c.emit([0x2a, 0x2a, 1, 4, 1, 2, 3, 4, 0, 15]) });
  const w = new Char('ff02', { write: true }, {
    write: (d) => {
      if (mode === 'enc') return;
      const addr = (d[2] << 8) | d[3];
      const count = (d[4] << 8) | d[5];
      const body = [];
      for (let i = 0; i < count; i++) { const v = reg.get(addr + i) ?? 0; body.push(v >> 8, v & 255); }
      const out = [...withCrc([1, 3, body.length, ...body])];
      setTimeout(() => { n.emit(out.slice(0, 4)); n.emit(out.slice(4)); }, 20); // split like a real link
    },
  });
  return new Dev('AC1800000000000', 'ff00', [w, n]);
}

Object.defineProperty(navigator, 'bluetooth', {
  configurable: true,
  value: { requestDevice: async ({ optionalServices: s }) => (s.length > 1 || s[0] === long('fff0') ? ute() : bluetti()) },
});
