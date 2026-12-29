import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import * as P from '../js/camp/protocol.js';
import { parseUuids } from '../js/camp/drivers.js';

const un = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// Real BM2 packets captured by the bm2-battery-monitor project. Its notes give the decoded packets: F55081.., F55071.., F55071.., F55081.., F55071...
const bm2 = ['3627d57495cb945e11d392c800a28bfa', '7afd45c0257438c3dd5e7903a9e82366', 'ebf79548fa7b7455dbed35901665cfc4',
  'c7c8a16d98268a85d1ac82e7b831ff2b', '453c61bbfce776e5d51ff1ab7337959d'];
const bm2Volts = [12.88, 12.87, 12.87, 12.88, 12.87];
for (const [i, p] of bm2.entries()) assert.deepEqual(await P.decodeBm(un(p)), { model: 'BM2', volts: bm2Volts[i] });

// BM6 / BM7: layout from the published readers, model found by key.
for (const model of ['BM6', 'BM7']) {
  const enc = (h) => P.bmEncode(model, un(h.padEnd(32, '0')));
  assert.deepEqual(await P.decodeBm(await enc('d155070018005604f0')), { model, volts: 12.64, temp: 24, soc: 86 });
  assert.equal((await P.decodeBm(await enc('d155070103005604f0'))).temp, -3);
  assert.equal(await P.decodeBm(await enc('d15507ff')), null);
}
assert.equal(await P.decodeBm(new Uint8Array(16)), null);
assert.equal(await P.decodeBm(new Uint8Array(5)), null);

// MODBUS
assert.equal(P.crc16(Buffer.from('123456789')), 0x4b37); // published check value
assert.equal(P.hex(P.readCommand(0, 10)), '01030000000ac5cd');
const reply = [...P.withCrc([1, 3, 2, 0, 64])];
assert.equal(P.parseReply(reply.slice(0, 4), 1), null);
assert.equal(P.word(P.parseReply(reply, 1)), 64);
assert.throws(() => P.parseReply([...reply.slice(0, 4), 65, ...reply.slice(5)], 1));
assert.throws(() => P.parseReply([1, 0x83, 2, 0, 0], 1));
assert.equal(P.modelName(Buffer.from('CA81\x000\0\0\0\0\0\0'), true), 'AC180');
assert.equal(P.modelName(Buffer.from('AC200M\0\0\0\0\0\0'), false), 'AC200M');
assert.equal(P.modelName([1, 2, 3, 4], true), null);
assert.ok(P.isEncryptedHello([0x2a, 0x2a, 1]));

// Meaning
assert.equal(P.health({ soc: 20 }).kind, 'bad');
assert.equal(P.health({ soc: 0 }).kind, 'bad');
assert.equal(P.health({ volts: 12.1 }).kind, 'warn');
assert.equal(P.health({ volts: 14.1 }).text, 'Charging');
assert.equal(P.health({}).kind, 'off');
assert.equal(P.ago(3 * 60000), '3 min ago');
assert.deepEqual(parseUuids('FFE0, junk'), ['0000ffe0-0000-1000-8000-00805f9b34fb']);

// Every file in the offline cache list exists: one missing file stops the whole app updating.
const list = readFileSync('sw.js', 'utf8').match(/FILES = \[([\s\S]*?)\]/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
for (const f of list) assert.ok(existsSync(f), `sw.js lists missing file ${f}`);
for (const f of ['camp', 'drivers', 'protocol', 'sim']) execFileSync('node', ['--check', `js/camp/${f}.js`]);

console.log('Camp Power: all checks passed');
