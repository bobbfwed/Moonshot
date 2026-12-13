// Tests for the network pieces under the sessions: room codes, name and chat cleaning, the chat
// rate limit, the heartbeat (in pretend time), and the online transport's fast lane, paired and
// falling back, with a stand-in for PeerJS. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeRoomCode, normalizeCode, inviteLink, codeFromLocation, isRoomCode, CODE_LETTERS } from '../src/net/roomcode.js';
import { cleanName, cleanChatText, ChatRateLimit, NAME_LEN, CHAT_LEN, defaultName } from '../src/net/chat.js';
import { heartbeat, BEAT } from '../src/net/heartbeat.js';
import { memoryLink, hostOnline, joinOnline, JoinError, FAST_LABEL } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';

// Characters built from their numbers, so this file holds no invisible characters itself.
const ch = (...codes) => String.fromCharCode(...codes);
const ZWSP = ch(0x200b), RLO = ch(0x202e), LRI = ch(0x2066), PDI = ch(0x2069), BOM = ch(0xfeff), WJ = ch(0x2060);
const LSEP = ch(0x2028), ZWJ = ch(0x200d);

test('room codes: five letters from the alphabet without I and O', () => {
  assert.equal(CODE_LETTERS.includes('I') || CODE_LETTERS.includes('O'), false);
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const c = makeRoomCode();
    assert.match(c, /^[ABCDEFGHJKLMNPQRSTUVWXYZ]{5}$/);
    assert.ok(isRoomCode(c));
    for (const l of c) seen.add(l);
  }
  assert.equal(seen.size, CODE_LETTERS.length, 'every letter turns up');
});

test('normalizeCode: any case, spaces and dashes, a pasted invite link; junk is refused', () => {
  assert.equal(normalizeCode('abcde'), 'ABCDE');
  assert.equal(normalizeCode('  ab cde '), 'ABCDE');
  assert.equal(normalizeCode('AB-CDE'), 'ABCDE');
  assert.equal(normalizeCode('https://bobbfwed.github.io/Moonshot/?join=xyzab'), 'XYZAB');
  assert.equal(normalizeCode('http://localhost:5173/index.html?name=Ann&join=QRSTU#x'), 'QRSTU');
  assert.equal(normalizeCode('Join me: https://x.y/?join=KLMNP please'), 'KLMNP');
  for (const junk of ['', 'ABCD', 'ABCDEF', 'ABCD1', 'ABCDI', 'OOOOO', 'https://x.y/?join=AB', null, undefined, 42, '?join=%E0%A4%A']) {
    assert.equal(normalizeCode(junk), null, `refused ${String(junk)}`);
  }
  const link = inviteLink('https://bobbfwed.github.io/Moonshot/?lag=100#frag', 'ABCDE');
  assert.equal(link, 'https://bobbfwed.github.io/Moonshot/?join=ABCDE');
  assert.equal(codeFromLocation('?join=abcde'), 'ABCDE');
  assert.equal(codeFromLocation('?seed=3'), null);
  assert.equal(codeFromLocation('?join=nope'), null);
});

test('name and chat cleaning: control, zero-width and direction characters, long and empty input', () => {
  assert.equal(cleanName(`  Ann${ZWSP}a  ${RLO}B${LRI}c${PDI} `), 'Anna Bc');
  assert.equal(cleanName(`Tab\there\nnow`), 'Tab here now');
  assert.equal(cleanName(`${BOM}${WJ}${ZWSP}   `), '');
  assert.equal(cleanName('', 'Player 2'), 'Player 2');
  assert.equal(cleanName(`${ZWSP}`, defaultName(1)), 'Player 2');
  assert.equal(defaultName(-1), 'Guest');
  const long = cleanName('A'.repeat(40));
  assert.equal(long.length, NAME_LEN);
  // Characters outside the basic plane count as one and are never split.
  const rockets = cleanName('\u{1F680}'.repeat(20));
  assert.equal(Array.from(rockets).length, NAME_LEN);
  assert.ok(!/[\ud800-\udbff]$/.test(rockets), 'no half character at the end');
  assert.equal(cleanChatText(`hi${LSEP}there${ch(7)}!`), 'hi there !');
  assert.equal(cleanChatText(`family ${ch(0xD83D, 0xDC68)}${ZWJ}${ch(0xD83D, 0xDC69)}`).includes(ZWJ), true, 'the joiner in emoji stays');
  assert.equal(Array.from(cleanChatText('x'.repeat(5000))).length, CHAT_LEN);
  assert.equal(cleanChatText('   '), '');
  assert.equal(cleanChatText(12), '');
  assert.equal(cleanChatText(`lone ${ch(0xD800)} half`), `lone ${ch(0xFFFD)} half`);
});

test('chat rate limit: five lines in 10 s, the sixth refused, and the window slides', () => {
  const r = new ChatRateLimit();
  for (let i = 0; i < 5; i++) assert.equal(r.take(i * 1000), true);
  assert.equal(r.take(5000), false, 'the sixth in 10 s');
  assert.equal(r.take(9999), false);
  assert.equal(r.take(10000), true, 'the first has left the window');
  assert.equal(r.take(10500), false);
  assert.equal(r.take(11000), true, 'the second has left too');
});

/** A pretend set of timers for the heartbeat, on a scheduler from src/net/clock.js. */
function pretendTimers(sched) {
  return {
    now: sched.now,
    setTimeout(fn, ms) { const job = { dead: false }; sched.at(sched.now() + ms, () => { if (!job.dead) fn(); }); return job; },
    clearTimeout(job) { if (job) job.dead = true; },
  };
}

test('heartbeat: beats keep a quiet link open; 10 s of silence closes it (pretend time)', () => {
  const sched = createScheduler(0);
  const timers = pretendTimers(sched);
  const link = memoryLink({ now: sched.now, at: sched.at, delay: 40, jitter: 10 });
  const [a, b] = link.pair();
  const ha = heartbeat(a, { scheduler: timers });
  const hb = heartbeat(b, { scheduler: timers });
  const got = [];
  let closedA = 0, closedB = 0;
  ha.onmessage = (m) => got.push(m);
  hb.onmessage = (m) => got.push(m);
  ha.onclose = () => closedA++;
  hb.onclose = () => closedB++;
  for (let t = 0; t <= 60000; t += 100) sched.runUntil(t);
  assert.ok(ha.open && hb.open, 'both still open after a minute of saying nothing');
  assert.equal(closedA + closedB, 0);
  assert.equal(got.length, 0, 'beats are never handed on');
  hb.send({ t: 'x' });
  sched.runUntil(60200);
  assert.deepEqual(got, [{ t: 'x' }]);

  // A peer that vanished without a word: one end that never sends anything.
  const [c, d] = link.pair();
  const hc = heartbeat(c, { scheduler: timers });
  let closedAt = -1;
  hc.onclose = () => { closedAt = sched.now(); };
  let dGotBeat = 0, dClosed = false;
  d.onmessage = (m) => { if (m.t === BEAT) dGotBeat++; };
  d.onclose = () => { dClosed = true; };
  const t0 = sched.now();
  for (let t = t0; t <= t0 + 20000; t += 100) sched.runUntil(t);
  assert.ok(closedAt >= 0, 'the silent link was closed');
  assert.ok(closedAt - t0 >= 10000 && closedAt - t0 <= 12100, `after 10 to 12 s of silence (${closedAt - t0} ms)`);
  assert.equal(hc.open, false);
  assert.ok(dGotBeat >= 4, 'the live end kept sending beats meanwhile');
  assert.equal(dClosed, true, 'and the other end is told the link is closed');
});

// ---- A stand-in for PeerJS ------------------------------------------------------------------------

/** A tiny event source, as PeerJS objects are. */
class Events {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); return this; }
  emit(ev, ...a) { for (const fn of this.h[ev] || []) fn(...a); }
}

const later = (fn) => setTimeout(fn, 0);
const settle = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** Two linked fake data connections. Each counts what it sent. */
function fakeChannelPair(opts) {
  const make = () => Object.assign(new Events(), {
    label: opts.label || 'dc', metadata: opts.metadata, reliable: !!opts.reliable, open: false, sentCount: 0, other: null,
    dataChannel: { ordered: !!opts.reliable, maxRetransmits: opts.reliable ? null : 0 },
    send(m) { if (!this.open) throw new Error('not open'); this.sentCount++; const o = this.other; later(() => { if (o.open) o.emit('data', JSON.parse(JSON.stringify(m))); }); },
    close() { if (!this.open && this.closed) return; this.closed = true; const was = this.open; this.open = false; if (was) this.emit('close'); const o = this.other; if (o.open) later(() => { o.open = false; o.emit('close'); }); },
    _open() { if (this.closed) return; this.open = true; this.emit('open'); },
  });
  const a = make(), b = make();
  a.other = b; b.other = a;
  return [a, b];
}

/**
 * A fake PeerJS class on a shared broker. `fast`: 'open' (the fast lane opens), 'never' (it
 * never does) or 'first' (it reaches the host before the main connection).
 */
function fakePeer(broker, { fast = 'open' } = {}) {
  return class FakePeer extends Events {
    constructor(id) {
      super();
      this.id = id; this.destroyed = false; this.disconnected = false; this.links = [];
      if (broker.has(id)) { later(() => this.emit('error', { type: 'unavailable-id' })); return; }
      broker.set(id, this);
      later(() => this.emit('open', id));
    }
    connect(id, opts) {
      const [mine, theirs] = fakeChannelPair(opts);
      this.links.push(mine);
      const target = broker.get(id);
      if (!target) { later(() => this.emit('error', { type: 'peer-unavailable' })); return mine; }
      const isFast = opts.metadata && opts.metadata.lane === 'fast';
      if (isFast && fast === 'never') { setTimeout(() => target.emit('connection', theirs), 1); return mine; }
      // When (ms from now) the host hears of it, and each end opens. 'first': the main
      // connection opens on the joiner's side at once but reaches the host only after the fast
      // lane has arrived there and opened.
      let tConn = 1, tMine = 2, tTheirs = 2;
      if (fast === 'first' && !isFast) { tConn = 15; tMine = 1; tTheirs = 16; }
      setTimeout(() => target.emit('connection', theirs), tConn);
      setTimeout(() => mine._open(), tMine);
      setTimeout(() => theirs._open(), tTheirs);
      return mine;
    }
    reconnect() {}
    destroy() { this.destroyed = true; if (broker.get(this.id) === this) broker.delete(this.id); }
  };
}

async function onlinePair(opts) {
  const broker = new Map();
  const Peer = fakePeer(broker, opts);
  const hostConns = [];
  const room = await hostOnline('ABCDE', (c) => hostConns.push(c), { Peer, heartbeat: false });
  // The joiner opens the main connection first; the fake opens it a moment later.
  const joinP = joinOnline('abcde', { Peer, heartbeat: false });
  const conn = await joinP;
  await settle(20);
  return { broker, room, conn, hostConn: hostConns[0], hostConns };
}

test('fast lane: a second, unordered channel is paired with its connection on both ends', async () => {
  const { conn, hostConn, room, broker } = await onlinePair({ fast: 'open' });
  assert.ok(hostConn, 'the host got the connection');
  assert.equal(conn.fast, true, 'the joiner sends fast messages on the fast lane');
  assert.equal(hostConn.fast, true, 'and so does the host');
  const lanes = conn.lanes();
  assert.equal(lanes.ordered, false);
  assert.equal(lanes.maxRetransmits, 0);
  const joinerPeer = [...broker.values()].find((p) => p.id.includes('-j-'));
  const [main, fastLane] = joinerPeer.links;
  assert.ok(fastLane.label.startsWith(FAST_LABEL));
  assert.equal(fastLane.metadata.pair, main.metadata.pair, 'both carry the same pair id');
  const got = [];
  hostConn.onmessage = (m) => got.push(m);
  const mainBefore = main.sentCount, fastBefore = fastLane.sentCount;
  conn.sendFast({ t: 'ping', c: 1 });
  conn.send({ t: 'chat', text: 'hi' });
  await settle(10);
  assert.equal(fastLane.sentCount - fastBefore, 1, 'sendFast went over the fast lane');
  assert.equal(main.sentCount - mainBefore, 1, 'send went over the reliable lane');
  assert.deepEqual(got.map((m) => m.t).sort(), ['chat', 'ping']);
  // A fast message too big for one piece goes reliably instead.
  conn.sendFast({ t: 'big', s: 'x'.repeat(20000) });
  await settle(10);
  assert.equal(fastLane.sentCount - fastBefore, 1);
  assert.ok(got.some((m) => m.t === 'big'), 'the big one arrived whole');
  room.close();
  conn.close();
});

test('fast lane: one that reaches the host before its connection is still paired', async () => {
  const { conn, hostConn, room } = await onlinePair({ fast: 'first' });
  assert.equal(hostConn.fast, true);
  assert.equal(conn.fast, true);
  const got = [];
  conn.onmessage = (m) => got.push(m);
  hostConn.sendFast({ t: 'pong', c: 1, h: 2, z: 0 });
  await settle(10);
  assert.deepEqual(got, [{ t: 'pong', c: 1, h: 2, z: 0 }]);
  room.close();
  conn.close();
});

test('fast lane: until it opens, if it never does, or once it breaks, fast messages go reliably', async () => {
  const { conn, hostConn, room, broker } = await onlinePair({ fast: 'never' });
  assert.equal(conn.fast, false);
  assert.equal(hostConn.fast, false);
  const got = [];
  hostConn.onmessage = (m) => got.push(m);
  conn.sendFast({ t: 'ping', c: 2 });
  await settle(10);
  assert.deepEqual(got, [{ t: 'ping', c: 2 }], 'delivered over the reliable lane');
  room.close();
  conn.close();

  const b = await onlinePair({ fast: 'open' });
  assert.equal(b.conn.fast, true);
  const joinerPeer = [...b.broker.values()].find((p) => p.id.includes('-j-'));
  joinerPeer.links[1].close();
  await settle(10);
  assert.equal(b.conn.fast, false, 'the joiner falls back');
  assert.equal(b.hostConn.fast, false, 'the host falls back');
  assert.equal(b.conn.open && b.hostConn.open, true, 'the connection itself carries on');
  const got2 = [];
  b.hostConn.onmessage = (m) => got2.push(m);
  b.conn.sendFast({ t: 'ping', c: 3 });
  await settle(10);
  assert.deepEqual(got2, [{ t: 'ping', c: 3 }]);
  b.room.close();
  b.conn.close();
  void broker;
});

test('joining a code nobody hosts fails with "no-room"; a taken code with "code-taken"', async () => {
  const broker = new Map();
  const Peer = fakePeer(broker);
  await assert.rejects(joinOnline('ZZZZZ', { Peer, heartbeat: false }), (e) => e instanceof JoinError && e.kind === 'no-room' && /No game/.test(e.message));
  const room = await hostOnline('QWERT', () => {}, { Peer, heartbeat: false });
  await assert.rejects(hostOnline('QWERT', () => {}, { Peer, heartbeat: false }), (e) => e.kind === 'code-taken');
  room.close();
  await assert.rejects(joinOnline('ABCDE', { Peer: null, heartbeat: false }), (e) => e instanceof JoinError);
});
