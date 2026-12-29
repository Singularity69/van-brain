// Camp Power: every camp battery on one screen. Settings and last readings stay on this phone.
import { $, el, esc, toast } from '../ui.js';
import { health, ago } from './protocol.js';
import { DRIVERS, capture, captureServices } from './drivers.js';

const KEY = 'vanbrain.camp.v1';
const LIVE_MS = 90000; // older than this is shown as an old reading, not a live one
const BLUEFY = 'https://apps.apple.com/au/app/bluefy-web-ble-browser/id1492822055';

const TYPES = {
  jay: { label: 'Projecta INTELLI-JAY', name: 'Caravan battery' },
  ute: { label: 'Ute battery monitor (BM2, BM6, BM7 type)', name: 'Ute battery' },
  bluetti: { label: 'BLUETTI power station', name: 'BLUETTI' },
  other: { label: 'Something else (enter by hand)', name: 'Battery' },
};

const newDevice = (type) => ({ id: Math.random().toString(36).slice(2), type, name: TYPES[type].name, btId: null, last: null });

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (Array.isArray(d)) return d.filter((x) => TYPES[x.type]);
  } catch { /* first run */ }
  return ['jay', 'ute', 'bluetti'].map(newDevice);
}
let devices = load();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(devices)); } catch { /* blocked */ } };

const app = document.getElementById('app');
const links = new Map(); // device id -> { state, error, stop, bt }

if (location.search.includes('sim')) await import('./sim.js');
const bt = navigator.bluetooth;

/* ---------- Bluetooth link ---------- */

async function connect(d, known) {
  disconnect(d);
  const ctl = new AbortController();
  const link = { state: 'connecting', error: '', stop: () => ctl.abort(), bt: known };
  links.set(d.id, link);
  const { signal } = ctl;
  render();
  try {
    link.bt ??= await bt.requestDevice({ acceptAllDevices: true, optionalServices: DRIVERS[d.type].services });
  } catch {
    if (!signal.aborted) { links.delete(d.id); render(); } // picker closed
    return;
  }
  d.btId = link.bt.id;
  save();

  let wait = 3000;
  while (!signal.aborted) {
    const run = new AbortController();
    const end = () => run.abort();
    signal.addEventListener('abort', end);
    link.bt.addEventListener('gattserverdisconnected', end);
    let fatal = false;
    try {
      const server = await link.bt.gatt.connect();
      await DRIVERS[d.type].run(server, {
        signal: run.signal,
        onReading: (r) => {
          d.last = { ...r, at: Date.now() };
          link.state = 'live';
          link.error = '';
          wait = 3000;
          save();
          render();
        },
      });
      if (!signal.aborted) link.error = 'Lost connection. Trying again.';
    } catch (e) {
      fatal = !!e.fatal;
      link.error = fatal ? e.message : `${e.message}. Trying again.`;
    }
    signal.removeEventListener('abort', end);
    link.bt.removeEventListener('gattserverdisconnected', end);
    try { link.bt.gatt.disconnect(); } catch { /* already gone */ }
    if (signal.aborted) return;
    link.state = fatal ? 'failed' : 'connecting';
    render();
    if (fatal) return;
    await new Promise((r) => { setTimeout(r, wait); });
    wait = Math.min(wait * 2, 60000);
  }
}

function disconnect(d) {
  links.get(d.id)?.stop();
  links.delete(d.id);
}

/** Some browsers remember approved devices, which saves tapping Connect after a reload. */
async function reconnectKnown() {
  if (!bt?.getDevices) return;
  try {
    const known = await bt.getDevices();
    for (const d of devices) {
      const k = d.btId && DRIVERS[d.type] && known.find((x) => x.id === d.btId);
      if (k) connect(d, k);
    }
  } catch { /* not supported */ }
}

/* ---------- cards ---------- */

const watts = (a, b) => `${(a || 0) + (b || 0)} W`;

function card(d) {
  const link = links.get(d.id);
  const r = d.last;
  const age = r ? Date.now() - r.at : Infinity;
  const live = link?.state === 'live' && age < LIVE_MS;
  const h = health(r ?? {});
  const chip = live ? ['ok', 'Live']
    : link?.state === 'connecting' || link?.state === 'live' ? ['warn', 'Connecting']
      : link?.state === 'failed' ? ['bad', 'Problem']
        : r?.manual ? ['off', 'By hand'] : ['off', 'Not connected'];
  const hasSoc = Number.isFinite(r?.soc);
  const hasVolts = Number.isFinite(r?.volts);
  const big = hasSoc ? `${r.soc}<small>%</small>` : hasVolts ? `${r.volts.toFixed(2)}<small>V</small>` : '–';
  const stats = [];
  if (hasSoc && hasVolts) stats.push(['Voltage', `${r.volts.toFixed(2)} V`]);
  if (r && 'acIn' in r) stats.push(['Going in', watts(r.acIn, r.dcIn)], ['Going out', watts(r.acOut, r.dcOut)]);
  if (Number.isFinite(r?.temp)) stats.push(['Temperature', `${r.temp} °C`]);
  if (r?.model) stats.push(['Model', r.model]);
  const auto = !!DRIVERS[d.type];
  const note = link?.error || (d.type === 'jay' ? 'Automatic readings need one Bluetooth capture first. Until then, enter it by hand.' : '');

  return el(`<section class="card cp" data-id="${esc(d.id)}" data-kind="${h.kind}" data-live="${live || !!r?.manual}">
    <div class="cp-top"><h2>${esc(d.name)}</h2><span class="chip ${chip[0]}">${chip[1]}</span></div>
    <div class="cp-main"><div class="cp-big">${big}</div>
      <div class="cp-say"><b>${h.text}</b><span>${r ? (live ? 'Updating' : `Reading from ${ago(age)}`) : ''}</span></div></div>
    ${hasSoc ? `<div class="cp-bar"><i style="width:${Math.max(0, Math.min(100, r.soc))}%"></i></div>` : ''}
    ${stats.length ? `<dl class="cp-stats">${stats.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    ${note ? `<p class="cp-note">${esc(note)}</p>` : ''}
    <div class="row wrap">
      ${auto && bt ? `<button class="btn ${link ? '' : 'primary'}" data-act="${link && link.state !== 'failed' ? 'off' : 'connect'}">${link && link.state !== 'failed' ? 'Disconnect' : 'Connect'}</button>` : ''}
      ${auto ? '' : '<button class="btn" data-act="manual">Enter reading</button>'}
      ${d.type === 'jay' && bt ? '<button class="btn" data-act="capture">Capture</button>' : ''}
      <button class="btn ghost" data-act="edit">Edit</button>
    </div>
  </section>`);
}

function render() {
  const list = $('#cards');
  if (list) list.replaceChildren(...devices.map(card));
}

/* ---------- dialogs ---------- */

function dialog(title, body, ok) {
  return new Promise((resolve) => {
    const m = el(`<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><form class="modal-card" novalidate>
      <h2>${esc(title)}</h2>${body}
      <div class="row"><button type="button" class="btn ghost" data-x>Cancel</button><button class="btn primary">${ok}</button></div>
    </form></div>`);
    const done = (v) => { m.remove(); resolve(v); };
    $('form', m).addEventListener('submit', (e) => { e.preventDefault(); done(Object.fromEntries(new FormData(e.target))); });
    m.addEventListener('click', (e) => {
      if (e.target.closest('[data-x]')) done(null);
      const v = e.target.closest('[data-value]');
      if (v) done({ value: v.dataset.value });
    });
    document.body.append(m);
  });
}

async function enterReading(d) {
  const f = await dialog(d.name, `
    <label class="field">Charge %<input name="soc" inputmode="decimal" autocomplete="off"></label>
    <label class="field">Voltage<input name="volts" inputmode="decimal" autocomplete="off"></label>`, 'Save');
  if (!f) return;
  const num = (s, max) => { const n = parseFloat(s.replace(',', '.')); return n >= 0 && n <= max ? n : undefined; };
  const soc = num(f.soc, 100);
  const volts = num(f.volts, 60);
  if (soc === undefined && volts === undefined) { toast('Enter a charge from 0 to 100, or a voltage', 'bad'); return; }
  d.last = { soc, volts, manual: true, at: Date.now() };
  save();
  render();
}

async function editDevice(d) {
  const f = await dialog('Edit', `<label class="field">Name<input name="name" maxlength="30" value="${esc(d.name)}"></label>
    <button type="button" class="btn danger" data-value="remove">Remove from screen</button>`, 'Save');
  if (!f) return;
  if (f.value === 'remove') {
    disconnect(d);
    devices = devices.filter((x) => x !== d);
  } else if (f.name?.trim()) d.name = f.name.trim();
  save();
  render();
}

async function addDevice() {
  const f = await dialog('Add a battery', `<div class="choices">${Object.entries(TYPES).map(([k, t], i) => `
    <label class="choice"><input type="radio" name="type" value="${k}" ${i ? '' : 'checked'}><span>${esc(t.label)}</span></label>`).join('')}</div>`, 'Add');
  if (!f) return;
  devices.push(newDevice(f.type));
  save();
  render();
}

function captureScreen() {
  const lines = [];
  let ctl = null;
  const m = el(`<div class="modal" role="dialog" aria-modal="true" aria-label="Capture"><div class="modal-card cap">
    <h2>Bluetooth capture</h2>
    <p>Records what a device sends for 60 seconds. It only listens and doesn’t change anything.</p>
    <ol class="steps"><li>Fully close the device’s own app.</li><li>Tap Start and pick the device.</li><li>Tap Copy and paste it to Claude.</li></ol>
    <details><summary>Nothing found?</summary><label class="field">Service IDs<small>From the free nRF Connect app</small><input name="extra" autocomplete="off" autocapitalize="none"></label></details>
    <pre class="cap-log" aria-live="off">Ready</pre>
    <div class="row wrap"><button class="btn primary" data-a="start">Start</button><button class="btn" data-a="copy" disabled>Copy</button><button class="btn ghost" data-a="close">Close</button></div>
  </div></div>`);
  const pre = $('pre', m);
  const log = (s) => { lines.push(s); pre.textContent = lines.slice(-200).join('\n'); pre.scrollTop = pre.scrollHeight; };
  const start = async (btn) => {
    let dev;
    try {
      dev = await bt.requestDevice({ acceptAllDevices: true, optionalServices: captureServices($('[name=extra]', m).value) });
    } catch { return; }
    if (!m.isConnected) return;
    btn.disabled = true;
    $('[data-a=copy]', m).disabled = false;
    lines.length = 0;
    ctl = new AbortController();
    try { await capture(await dev.gatt.connect(), dev.name, 60, log, ctl.signal); } catch (e) { log(`stopped: ${e.message}`); }
    try { dev.gatt.disconnect(); } catch { /* gone */ }
    btn.disabled = false;
  };
  m.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    if (b.dataset.a === 'start') start(b);
    if (b.dataset.a === 'close') { ctl?.abort(); m.remove(); }
    if (b.dataset.a === 'copy') {
      try { await navigator.clipboard.writeText(lines.join('\n')); toast('Copied', 'ok'); } catch {
        getSelection().selectAllChildren(pre);
        toast('Press and hold the text, then Copy', 'info');
      }
    }
  });
  document.body.append(m);
}

/* ---------- page ---------- */

app.replaceChildren(el(`<div class="screen main camp">
  <header class="top"><span class="title">Camp Power</span><a class="btn ghost" href="./">Van Brain</a></header>
  <main class="content">
    ${bt ? '' : `<section class="card cp-bt"><h2>Bluetooth isn’t available here</h2>
      <p>iPhone Safari can’t use Bluetooth. Install the free Bluefy browser, then open this page in it.</p>
      <div class="row wrap"><a class="btn primary" href="${BLUEFY}">Get Bluefy</a><button class="btn" data-act="link">Copy page link</button></div></section>`}
    <div id="cards"></div>
    <div class="row wrap"><button class="btn" data-act="add">Add a battery</button>${bt ? '<button class="btn ghost" data-act="capture">Bluetooth capture</button>' : ''}</div>
    <p class="hint">Close the BLUETTI and battery monitor apps first. Most of these only talk to one app at a time.</p>
  </main></div>`));
render();

app.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const d = devices.find((x) => x.id === b.closest('[data-id]')?.dataset.id);
  const act = b.dataset.act;
  if (act === 'connect') connect(d);
  else if (act === 'off') { disconnect(d); render(); }
  else if (act === 'manual') enterReading(d);
  else if (act === 'edit') editDevice(d);
  else if (act === 'capture') captureScreen();
  else if (act === 'add') addDevice();
  else if (act === 'link') {
    try { await navigator.clipboard.writeText(location.href); toast('Link copied', 'ok'); } catch { toast(location.href, 'info', 10000); }
  }
});

setInterval(render, 15000); // keeps "x min ago" and Live honest

const stayAwake = () => { if (!document.hidden) navigator.wakeLock?.request('screen').catch(() => {}); };
document.addEventListener('visibilitychange', stayAwake);
stayAwake();

const devHost = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && !location.search.includes('sw');
if ('serviceWorker' in navigator && !devHost) navigator.serviceWorker.register('sw.js').catch(() => {});
reconnectKnown();
