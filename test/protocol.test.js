// Tests for the message checks: good messages pass through clean, and malformed or illegal ones
// (wrong types, NaN, out-of-range power, non-unit vectors, wrong seat, unknown type, oversized
// arrays, hostile objects) are refused without throwing. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFromClient, checkFromHost, decodeSnapshot, cmdMsg, hello, PROTOCOL } from '../src/net/protocol.js';
import { C, createMatch, snapshot, step } from '../src/sim/index.js';

const s = Math.SQRT1_2;
const goodThrow = { t: 'cmd', seq: 3, seat: 1, type: 'throw', dir: [s, s, 0], power: 7.3 };

test('good client messages pass, with only the fields they should have', () => {
  assert.deepEqual(checkFromClient(hello({ name: 'Ann', spectate: false })), { t: 'hello', v: PROTOCOL, name: 'Ann', spectate: false });
  assert.deepEqual(checkFromClient({ ...goodThrow, extra: 'x', __proto__: { evil: 1 } }), goodThrow);
  assert.deepEqual(checkFromClient(cmdMsg(4, 0, { type: 'walk', target: [0, 0, 1] })), { t: 'cmd', seq: 4, seat: 0, type: 'walk', target: [0, 0, 1] });
  assert.deepEqual(checkFromClient(cmdMsg(5, 0, { type: 'stop' })), { t: 'cmd', seq: 5, seat: 0, type: 'stop' });
  assert.deepEqual(checkFromClient(cmdMsg(6, 2, { type: 'aim', dir: [1, 0, 0] })), { t: 'cmd', seq: 6, seat: 2, type: 'aim', dir: [1, 0, 0] });
  assert.deepEqual(checkFromClient({ t: 'ping', c: 1234.5 }), { t: 'ping', c: 1234.5 });
  assert.deepEqual(checkFromClient({ t: 'bye' }), { t: 'bye' });
  assert.equal(checkFromClient(hello({ name: 'A very long name indeed, far too long' })).name.length, 16);
});

test('malformed and illegal client messages are refused without throwing', () => {
  const huge = new Array(100000).fill(0.1);
  const hostile = {};
  Object.defineProperty(hostile, 't', { get() { throw new Error('boom'); } });
  const bad = [
    null, undefined, 42, 'cmd', [], [goodThrow], {}, { t: 7 }, { t: 'nonsense' }, { t: 'welcome', v: 1, ok: true },
    hostile,
    { ...goodThrow, power: NaN }, { ...goodThrow, power: Infinity }, { ...goodThrow, power: '7' },
    { ...goodThrow, power: 1 }, { ...goodThrow, power: C.MAX_THROW_SPEED + 0.5 }, { ...goodThrow, power: -3 },
    { ...goodThrow, dir: [1, 1, 0] }, { ...goodThrow, dir: [0.5, 0, 0] }, { ...goodThrow, dir: [0, 0, 0] },
    { ...goodThrow, dir: [NaN, 0, 1] }, { ...goodThrow, dir: [1, 0] }, { ...goodThrow, dir: [1, 0, 0, 0] },
    { ...goodThrow, dir: huge }, { ...goodThrow, dir: '1,0,0' }, { ...goodThrow, dir: { 0: 1, 1: 0, 2: 0, length: 3 } },
    { ...goodThrow, seat: 8 }, { ...goodThrow, seat: -1 }, { ...goodThrow, seat: 1.5 }, { ...goodThrow, seat: '1' },
    { ...goodThrow, seq: 0 }, { ...goodThrow, seq: -1 }, { ...goodThrow, seq: 2 ** 40 }, { ...goodThrow, seq: 1.5 },
    { ...goodThrow, type: 'teleport' }, { ...goodThrow, type: 'constructor' }, { ...goodThrow, type: 'toString' },
    { t: 'cmd', seq: 1, seat: 0, type: 'walk' }, { t: 'cmd', seq: 1, seat: 0, type: 'walk', target: huge },
    { t: 'cmd', seq: 1, seat: 0, type: 'walk', target: [0, 0, 2] }, { t: 'cmd', seq: 1, seat: 0, type: 'aim', dir: [0, 0, null] },
    { t: 'ping', c: 'now' }, { t: 'ping', c: NaN }, { t: 'hello' }, { t: 'hello', v: 'one' },
  ];
  for (const m of bad) {
    let r;
    assert.doesNotThrow(() => { r = checkFromClient(m); });
    assert.equal(r, null, `accepted: ${String(JSON.stringify(m)).slice(0, 80)}`);
  }
});

test('host messages are checked too: bad snapshots and events are refused', () => {
  const st = createMatch({ seed: 2, seats: [{ kind: 'bot' }, { kind: 'bot' }], rules: { countdown: 0 } });
  for (let i = 0; i < 600; i++) step(st, null);
  const snap = JSON.parse(JSON.stringify(snapshot(st)));
  const ok = { t: 'snap', k: st.tick, a: 0, at: -1, z: 0, s: snap };
  assert.ok(checkFromHost(ok));
  const mutate = (fn) => { const c = JSON.parse(JSON.stringify(ok)); fn(c); return c; };
  const bad = [
    mutate((c) => { c.s[0] = 99; }),
    mutate((c) => { c.k = c.k + 1; }),
    mutate((c) => { c.s[10][0][7] = NaN; }),
    mutate((c) => { c.s[10][0][7] = 5; }),            // not a unit vector
    mutate((c) => { for (let k = 0; k < 7; k++) c.s[10].push(c.s[10][0]); }), // 9 players
    mutate((c) => { c.s[11] = new Array(1000).fill([0, 1, 0, 0]); }),
    mutate((c) => { c.s[11][0] = [2, 1, 2, 3]; }),   // flying rock, too short
    mutate((c) => { c.s[11][0] = [1, 7]; }),         // held by nobody
    mutate((c) => { c.s[11][0] = [9, 0, 0, 0]; }),   // unknown rock kind
    mutate((c) => { c.s[10][0][0] ^= 16; }),          // says an aim power follows when none does (or the reverse)
    mutate((c) => { c.s = 'snapshot'; }),
    mutate((c) => { c.z = -5; }),
  ];
  for (const m of bad) {
    let r;
    assert.doesNotThrow(() => { r = checkFromHost(m); });
    assert.equal(r, null, 'bad snapshot accepted');
  }
  assert.equal(decodeSnapshot(null), null);
  const ev = checkFromHost({ t: 'ev', k: 5, e: [{ type: 'hit', tick: 5, seat: 1, by: 0, rock: 3, at: [1, 2, 3], lives: 2, html: '<b>' }, { type: 'nuke', tick: 5 }, null] });
  assert.deepEqual(ev, { t: 'ev', k: 5, e: [{ type: 'hit', tick: 5, seat: 1, by: 0, rock: 3, at: [1, 2, 3], lives: 2 }] });
  assert.equal(checkFromHost({ t: 'ev', k: 5, e: new Array(5000).fill({ type: 'landed', tick: 5 }) }), null);
  assert.equal(checkFromHost({ t: 'lobby', you: 0, seats: [{ kind: 'alien' }] }), null);
  assert.equal(checkFromHost({ t: 'welcome', v: 1, ok: true, you: 9, lobby: { seats: [] } }), null);
  assert.deepEqual(checkFromHost({ t: 'welcome', v: 1, ok: false, why: 'full' }), { t: 'welcome', v: 1, ok: false, why: 'full' });
});
