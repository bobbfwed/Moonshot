// Tests for the room outliving its host (0.0.08): the checkpoint (a host rebuilt from one steps to
// exactly the state the original reaches, given the same commands), the heir's choice, checkpoints
// going to the heir only, a guest's forged hand-over or checkpoint being ignored, the addresses (the
// heir's own announced as the next one; his port, between tabs and online with a stand-in for PeerJS;
// a guest never told of any other), the hand-over itself in pretend time (the hold, everyone back on
// his seat, the old host coming back as a guest and getting his seat back, nobody faster than
// walking), the host lost without a word, the lobby carried over, no limit on hand-overs, room
// tokens, and the remembered room for Rejoin. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, HANDOVER } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryLink, hostOnline, joinOnline, hostLocal, joinLocal, roomAddress, isAddress } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { packState, unpackState, cleanCheckpoint } from '../src/net/checkpoint.js';
import { checkFromClient, checkFromHost, ckptMsg, handoverMsg, GEN_MAX } from '../src/net/protocol.js';
import { addressesToTry, afterProbe, AFTER_PROBE } from '../src/net/succession.js';
import { createHash } from 'node:crypto';
import { sha256Hex } from '../src/net/sha256.js';
import { roomToken } from '../src/net/roomcode.js';
import { loadLastRoom, saveLastRoom, clearLastRoom, LAST_ROOM_MS } from '../src/ui/identity.js';
import { C, createMatch, step, hashState, setSeatKind, getWorld } from '../src/sim/index.js';

const FRAME_MS = 1000 / 60;
/** A guest's own address in these tests. */
const addrOf = (name) => `moonshot-v1-j-${name.toLowerCase()}`;

/**
 * A room in pretend time over a pretend link: hosts (more than one after a hand-over), clients,
 * and a frame loop that runs them all.
 */
function world({ delay = 20, seats = 4, botsFill = true, rules = { world: 'standard', worldSeed: 3, countdown: 1 } } = {}) {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay, jitter: 0, loss: 0, seed: 2 });
  const hosts = [], clients = [];
  let t = 0;
  const w = {
    sched, hosts, clients, link,
    host(o = {}) {
      const h = new HostSession({ clock: sched.now, seats, seed: 5, botsFill, lobbyAfterMs: 10000, rules, ...o });
      hosts.push(h);
      return h;
    },
    adopt(h) { hosts.push(h); return h; },
    join(h, name, token, { owner = false, spectate = false } = {}) {
      const [a, b] = link.pair();
      // Each guest's own address, as a transport gives it (the host reads it as conn.remote).
      if (!owner) { a.remote = addrOf(name); b.addr = addrOf(name); }
      h.accept(a, { owner });
      const c = new ClientSession(b, { clock: sched.now, name, token, spectate });
      c.closedWith = null;
      c.on('closed', (info) => { c.closedWith = info; });
      clients.push(c);
      return c;
    },
    frame() {
      sched.runUntil(t);
      for (const h of hosts) h.update();
      sched.runUntil(t);
      for (const c of clients) if (c.status !== 'closed') c.update();
      t += FRAME_MS;
    },
    run(ms) { const end = t + ms; while (t < end) w.frame(); },
    until(fn, ms = 10000) { const end = t + ms; while (!fn() && t < end) w.frame(); return fn(); },
    now: () => t,
  };
  return w;
}

/** A room hosted by "Host" with guests Ann and Bob, in a running match. */
function matchRoom(opts = {}) {
  const w = world(opts);
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  w.run(100);
  const b = w.join(h, 'Bob', 'tok-bob');
  w.run(200);
  a.setReady(true); b.setReady(true);
  w.run(200);
  o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(2000);
  return { w, h, o, a, b };
}

// ---- The checkpoint ----------------------------------------------------------------------------------

/** Scripted commands for the human seats at tick k (the same for both copies). */
function commandsAt(state, k, humans) {
  const out = [];
  for (const s of humans) {
    const pl = state.players[s];
    if (!pl || !pl.alive) continue;
    const ph = (k + s * 37) % 240;
    if (ph === 0) out.push({ seat: s, type: 'walk', target: [Math.cos(k * 0.01 + s), Math.sin(k * 0.013), Math.sin(k * 0.01 + s)].map((x, i, a) => x / Math.hypot(...a)) });
    else if (ph === 100) {
      const u = pl.u, a = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], d = a[0] * u[0] + a[1] * u[1] + a[2] * u[2];
      const dir = [a[0] - u[0] * d, a[1] - u[1] * d, a[2] - u[2] * d], l = Math.hypot(...dir);
      out.push({ seat: s, type: 'throw', dir: dir.map((x) => x / l), power: 6 + (k % 5), seq: k });
    } else if (ph === 160) out.push({ seat: s, type: 'jump', charge: 0.6 });
    else if (ph === 200) out.push({ seat: s, type: 'catch', at: k });
    else if (ph === 220) out.push({ seat: s, type: 'swap' });
  }
  return out;
}

test('checkpoint: a state packed and unpacked steps exactly as the original for 10 s of ticks, on every kind of match', () => {
  for (const [world, n, mode, teams] of [['standard', 4, 'lms', false], ['giant', 8, 'respawn', true], ['cinder', 6, 'lms', false], ['twin', 3, 'respawn', false], ['frost', 4, 'lms', true]]) {
    const seats = Array.from({ length: n }, (_, i) => ({ kind: i < 2 ? 'human' : 'bot', team: i % 2, level: ['easy', 'normal', 'hard'][i % 3] }));
    const a = createMatch({ seed: 11, seats, rules: { world, worldSeed: 4, mode, teams } });
    for (let k = 0; k < 120 * 25; k++) step(a, commandsAt(a, k, [0, 1]));
    const packed = JSON.parse(JSON.stringify(packState(a))); // as it travels
    const b = unpackState(packed);
    assert.equal(hashState(b), hashState(a), `${world}: the same state at once`);
    for (let k = 0; k < 1200; k++) {
      const tick = a.tick;
      step(a, commandsAt(a, tick, [0, 1]));
      step(b, commandsAt(b, tick, [0, 1]));
      if (k % 10 === 0 || k === 1199) assert.equal(hashState(b), hashState(a), `${world}: diverged ${k} ticks after the checkpoint`);
    }
  }
});

test('checkpoint: a host rebuilt from one steps to the same state as the original over the next 10 s, given the same commands', () => {
  const { w, h } = matchRoom();
  // The hand-over: the heir (Ann, seat 1) takes the checkpoint; the old host's seat becomes a
  // computer player on both, as it does on a real hand-over.
  const ck = JSON.parse(JSON.stringify(h.checkpoint({ heirSeat: 1, final: true })));
  const h1 = HostSession.fromCheckpoint(ck, { clock: w.sched.now, lobbyAfterMs: 10000 });
  setSeatKind(h.state, 0, 'bot');
  assert.equal(h1.state.players[0].kind, 'bot');
  assert.equal(hashState(h1.state), hashState(h.state), 'the same state at the hand-over');
  assert.equal(h1.gen, 1);
  assert.equal(h1.matchNo, h.matchNo, 'the same match number');
  // Both stepped through their own command queues (as the host applies commands) with the same commands.
  const fake = () => ({ ack: 0, ackTick: -1 });
  for (let k = 0; k < 1200; k++) {
    for (const host of [h, h1]) {
      for (const c of commandsAt(host.state, host.state.tick, [1, 2])) { host._queue.push(c); host._owners.push(fake()); }
      host._tick();
    }
    if (k % 20 === 0 || k === 1199) assert.equal(hashState(h1.state), hashState(h.state), `diverged ${k} ticks after the hand-over`);
  }
});

test('checkpoint: its size (printed), and it holds no world and goes to the heir only', () => {
  const sizes = [];
  for (const [world, n, mode] of [['standard', 4, 'lms'], ['giant', 8, 'respawn']]) {
    const r = worldRoom(world, n, mode);
    const bytes = JSON.stringify(ckptMsg(r.h.checkpoint({ heirSeat: 1 }))).length;
    sizes.push(`${world} ${n} seats ${mode}: ${(bytes / 1024).toFixed(1)} KB (largest sent ${(r.h.stats.ckptMaxBytes / 1024).toFixed(1)} KB, ${r.h.stats.ckpts} sent)`);
    assert.ok(bytes < 16 * 1024, `${world}: ${bytes} bytes`);
    const ck = r.h.checkpoint({ heirSeat: 1 });
    assert.equal(JSON.stringify(ck).includes('"nav"'), false, 'no world in it');
    // Only the heir ever got one.
    assert.ok(r.a._ck, 'the heir has one');
    assert.equal(r.b._ck, null, 'nobody else');
    assert.equal(r.o._ck, null, 'not even the host\'s own player');
  }
  console.log(`  checkpoint sizes: ${sizes.join('; ')}`);
});

/** A match on `world` with n seats: Host, Ann, Bob and computer players, 25 s in. */
function worldRoom(worldId, n, mode) {
  const w = world({ seats: n, rules: { world: worldId, worldSeed: 2, mode, countdown: 1, teams: n > 4 } });
  const h = w.hosts[0] || w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  const b = w.join(h, 'Bob', 'tok-bob');
  w.run(300);
  a.setReady(true); b.setReady(true);
  w.run(200);
  o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(25000);
  return { w, h, o, a, b };
}

// ---- The heir ------------------------------------------------------------------------------------------

test('heir: the guest on the lowest seat, his own address announced as the next; the next when he leaves; watchers only with no seated guest, the first to come', () => {
  const w = world({ botsFill: false });
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  w.run(100);
  const b = w.join(h, 'Bob', 'tok-bob');
  w.run(300);
  assert.equal(o.lobby.heir, 1, 'Ann on seat 2 (index 1)');
  assert.equal(a.heirYou, true);
  assert.equal(b.heirYou, false);
  assert.equal(o.heirYou, false);
  assert.equal(b.next, addrOf('Ann'), 'everyone is told where the room goes: Ann\'s own address');
  assert.equal(h.lastNext, addrOf('Ann'));
  assert.equal(b.gen, 0);
  a.close();
  w.run(300);
  assert.equal(b.heirYou, true, 'Bob is the heir once Ann has gone');
  assert.equal(o.lobby.heir, 2);
  assert.equal(o.next, addrOf('Bob'), 'the next address changes with the heir');
  assert.ok(b._ck, 'and has a checkpoint at once');
  b.close();
  w.run(300);
  assert.equal(o.next, '', 'nobody left to take over');
  assert.equal(o.lobby.heir, -1);
  assert.equal(h.lastNext, addrOf('Bob'), 'the host remembers the last address he announced');

  // A guest whose link gives no address of his own (nowhere to go) is never the heir.
  const w1 = world({ botsFill: false });
  const h1 = w1.host();
  w1.join(h1, 'Host', 'tok-host', { owner: true });
  const [x1, y1] = w1.link.pair();
  h1.accept(x1);
  const n = new ClientSession(y1, { clock: w1.sched.now, name: 'Nemo', token: 'tok-n' });
  w1.clients.push(n);
  w1.run(300);
  assert.equal(n.seat, 1);
  assert.equal(n.heirYou, false);
  assert.equal(n.next, '');

  // Watchers: a match with computer players only, then two people who only watch.
  const w2 = world();
  const h2 = w2.host();
  const o2 = w2.join(h2, 'Host', 'tok-host', { owner: true });
  w2.run(100);
  o2.start();
  w2.run(500);
  const x = w2.join(h2, 'Xen', 'tok-x', { spectate: true });
  w2.run(100);
  const y = w2.join(h2, 'Yul', 'tok-y', { spectate: true });
  w2.run(300);
  assert.equal(x.seat, -1);
  assert.equal(x.heirYou, true, 'the first watcher');
  assert.equal(y.heirYou, false);
  assert.equal(o2.lobby.heir, -1, 'a watcher has no seat to name');
  assert.equal(o2.next, addrOf('Xen'));
  x.close();
  w2.run(300);
  assert.equal(y.heirYou, true);
});

test('no limit on hand-overs: a room at generation 7 is handed over to generation 8 as any other', () => {
  const w = world();
  const h = w.host({ gen: 7 });
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  w.run(300);
  assert.equal(a.gen, 7);
  assert.equal(a.heirYou, true);
  assert.equal(h.handOver(), true);
  w.run(300);
  assert.deepEqual(a.closedWith, { why: 'handover', gen: 8, addr: addrOf('Ann') });
  const h1 = HostSession.fromCheckpoint(a.takeoverCheckpoint(), { clock: w.sched.now });
  assert.equal(h1.gen, 8);
  assert.ok(GEN_MAX > 1000);
  void o;
});

// ---- Safety ----------------------------------------------------------------------------------------------

test('safety: forged hand-overs and checkpoints are ignored; a guest only ever goes to addresses his host announced', () => {
  const { w, h, a, b } = matchRoom();
  const realCk = a._ck;
  assert.ok(realCk);
  const bad0 = h.stats.bad;
  // Bob sends what only a host sends: the host drops them (unknown from a client) and relays nothing.
  const forgedCk = h.checkpoint({ heirSeat: 2 });
  b.conn.send(handoverMsg(1, 'moonshot-v1-ABCDE-g1'));
  b.conn.send(ckptMsg(forgedCk));
  b.conn.send({ t: 'cmd', seq: 999, seat: 1, type: 'stop' }); // and a command for Ann's seat
  w.run(500);
  assert.equal(checkFromClient(handoverMsg(1, addrOf('Bob'))), null);
  assert.equal(checkFromClient(ckptMsg(forgedCk)), null);
  assert.equal(h.stats.bad - bad0, 2, 'both dropped as bad messages');
  assert.equal(a.closedWith, null, 'nobody was told to hand over');
  assert.equal(b.closedWith, null);
  assert.equal(a._ck.gen, 0);
  assert.equal(h.seats[0].owner, true, 'the host is still the host');
  // A checkpoint handed straight to a guest who is not the heir is of no use to him.
  b._handle({ t: 'ckpt', ck: JSON.parse(JSON.stringify(realCk)) });
  assert.ok(b._ck, 'he holds it');
  assert.equal(b.takeoverCheckpoint(), null, 'but he is not the heir: nothing to take over from');
  // A hand-over, even over the host's link, is taken only for the next generation and only to the
  // next address the host announced.
  b._handle({ t: 'handover', gen: 3, addr: addrOf('Ann') });
  b._handle({ t: 'handover', gen: 1, addr: 'moonshot-v1-ABCDE-g1' });
  b._handle({ t: 'handover', gen: 1, addr: addrOf('Bob') });
  assert.equal(b.closedWith, null);
  assert.equal(checkFromHost({ t: 'handover', gen: 1, addr: 'not an address' }), null);
  assert.equal(checkFromHost({ t: 'handover', gen: 1 }), null);
  // The addresses Bob would try if he lost the host: the next one announced and his host's, nothing else.
  assert.equal(b.next, addrOf('Ann'));
  const tried = addressesToTry({ hostAddr: roomAddress('ABCDE'), nextAddr: b.next, myAddr: addrOf('Bob') });
  assert.deepEqual(tried, [addrOf('Ann'), roomAddress('ABCDE')]);
  assert.ok(!tried.includes('moonshot-v1-ABCDE-g1'), 'never one he was not told of');
  b._handle({ t: 'handover', gen: 1, addr: addrOf('Ann') });
  assert.deepEqual(b.closedWith, { why: 'handover', gen: 1, addr: addrOf('Ann') }, 'the announced one is taken');
  // A checkpoint that does not hold together is refused by the new host, without a crash.
  const broken = JSON.parse(JSON.stringify(realCk));
  broken.seats[1].token = '<script>';
  assert.throws(() => HostSession.fromCheckpoint(broken, { clock: w.sched.now }));
  const broken2 = JSON.parse(JSON.stringify(realCk));
  broken2.state.rocks.r.pop();
  assert.throws(() => HostSession.fromCheckpoint(broken2, { clock: w.sched.now }));
  assert.throws(() => cleanCheckpoint({ v: 1, gen: 0, seats: [] }));
  // A host left alone moves only to the address he announced last.
  assert.equal(h.moveTo('moonshot-v1-ABCDE-g1'), false);
  assert.equal(h.handedOver, undefined);
});

test('room tokens: SHA-256 (the standard vectors), one token per room, never the permanent one', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  const t = 'a1b2c3d4e5f6a7b8c9d0e1f2';
  const r1 = roomToken(t, 'ABCDE'), r2 = roomToken(t, 'abcde'), r3 = roomToken(t, 'QWERT');
  assert.equal(r1, r2, 'the code in any case');
  assert.notEqual(r1, r3, 'another room, another token');
  assert.match(r1, /^[0-9a-f]{64}$/);
  assert.ok(!r1.includes(t));
  // It passes the hello's check (letters and digits, at most 64).
  assert.ok(checkFromClient({ t: 'hello', v: 6, name: 'A', token: r1 }));
});

// ---- Addresses and ports ---------------------------------------------------------------------------------

test('addresses between tabs: a joiner has an address of its own; its port refuses until it has a handler, and outlives its link', async () => {
  const code = 'PORTL';
  const got = [];
  const r1 = hostLocal(code, (c) => got.push(c), { heartbeat: false });
  const c = await joinLocal(code, { timeoutMs: 300, heartbeat: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(got.length, 1);
  assert.ok(isAddress(c.addr) && c.addr !== roomAddress(code), 'its own address');
  assert.equal(got[0].remote, c.addr, 'the host reads it from the link');
  // Nothing listens at that address until the port opens.
  await assert.rejects(joinLocal(code, { addr: c.addr, timeoutMs: 200, heartbeat: false }), (e) => e.kind === 'no-room');
  const port = c.openPort();
  port.setHandler(null);
  const refused = await joinLocal(code, { addr: c.addr, timeoutMs: 300, heartbeat: false });
  let closed = false;
  refused.onclose = () => { closed = true; };
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closed, true, 'with no handler, an arrival is closed at once');
  const mine = [];
  port.setHandler((x) => mine.push(x));
  c.close(); r1.close(); // its own link goes; the port stays
  const d = await joinLocal(code, { addr: c.addr, timeoutMs: 300, heartbeat: false });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(mine.length, 1, 'handed to the handler, after the link it came with closed');
  d.close(); port.close();
  await assert.rejects(joinLocal(code, { addr: c.addr, timeoutMs: 200, heartbeat: false }), (e) => e.kind === 'no-room');
});

// A stand-in for PeerJS whose "no such peer" error names the peer, as PeerJS's does.
class Events {
  constructor() { this.h = {}; }
  on(ev, fn) { (this.h[ev] ||= []).push(fn); return this; }
  emit(ev, ...a) { for (const fn of this.h[ev] || []) fn(...a); }
}
function fakePeer(broker, offers) {
  const later = (fn, ms = 0) => setTimeout(fn, ms);
  const chan = (opts, peerId) => Object.assign(new Events(), {
    label: opts.label || 'dc', metadata: opts.metadata, open: false, other: null, peer: peerId, dataChannel: { ordered: true, maxRetransmits: null },
    send(m) { const o = this.other; later(() => { if (o.open) o.emit('data', JSON.parse(JSON.stringify(m))); }); },
    close() { if (this.closed) return; this.closed = true; const was = this.open; this.open = false; if (was) this.emit('close'); const o = this.other; if (o && o.open) later(() => { o.open = false; o.emit('close'); }); },
    _open() { if (this.closed) return; this.open = true; this.emit('open'); },
  });
  return class FakePeer extends Events {
    constructor(id) {
      super();
      this.id = id; this.destroyed = false; this.disconnected = false;
      if (broker.has(id)) { later(() => this.emit('error', { type: 'unavailable-id', message: `ID "${id}" is taken` })); return; }
      broker.set(id, this);
      later(() => this.emit('open', id));
    }
    connect(id, opts) {
      offers.push(id);
      // Each end knows the other's id (dc.peer), as in PeerJS.
      const mine = chan(opts, id), theirs = chan(opts, this.id);
      mine.other = theirs; theirs.other = mine;
      const target = broker.get(id);
      if (!target || target.destroyed) { later(() => this.emit('error', { type: 'peer-unavailable', message: `Could not connect to peer ${id}` }), 5); return mine; }
      later(() => target.emit('connection', theirs), 1);
      later(() => mine._open(), 2);
      later(() => theirs._open(), 2);
      return mine;
    }
    reconnect() {}
    destroy() { this.destroyed = true; if (broker.get(this.id) === this) broker.delete(this.id); }
  };
}

test('addresses online: the host reads the joiner\'s PeerJS id; the joiner\'s peer, port open, accepts players and outlives its link; nothing else is contacted', async () => {
  const broker = new Map(), offers = [];
  const Peer = fakePeer(broker, offers);
  const hostConns = [];
  const r1 = await hostOnline('ABCDE', (c) => hostConns.push(c), { Peer, heartbeat: false });
  const c1 = await joinOnline('ABCDE', { Peer, heartbeat: false, fastLane: false });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(offers, [roomAddress('ABCDE')], 'one address, tried once');
  assert.match(c1.addr, /^moonshot-v1-j-[0-9a-f]+$/);
  assert.equal(hostConns[0].remote, c1.addr, 'conn.remote on the host is the joiner\'s id');
  // The heir's port: someone joining at his address is handed to the handler there.
  const port = c1.openPort();
  const atHeir = [];
  port.setHandler((c) => atHeir.push(c));
  const c2 = await joinOnline('ABCDE', { Peer, heartbeat: false, fastLane: false, addr: c1.addr });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(atHeir.length, 1);
  assert.equal(atHeir[0].remote, c2.addr);
  // The old host's page goes: the heir's link to it closes, his peer (port open) stays.
  r1.close();
  hostConns[0].close();
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(c1.open, false);
  assert.equal(broker.has(c1.addr), true, 'the heir\'s address is still his');
  assert.equal(broker.has(roomAddress('ABCDE')), false, 'and the code is free again');
  const c3 = await joinOnline('ABCDE', { Peer, heartbeat: false, fastLane: false, addr: c1.addr });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(atHeir.length, 2, 'he still takes players there');
  // The new host claims the code once it is free.
  const r2 = await hostOnline('ABCDE', () => {}, { Peer, heartbeat: false });
  // A wrong code: refused ("no such room"), only its one address tried.
  offers.length = 0;
  await assert.rejects(joinOnline('QQQQQ', { Peer, heartbeat: false, fastLane: false }), (e) => e.kind === 'no-room');
  assert.deepEqual(offers, [roomAddress('QQQQQ')]);
  // Closing the port when its link is gone frees the address.
  port.close();
  await new Promise((r) => setTimeout(r, 1300));
  assert.equal(broker.has(c1.addr), false);
  c2.close(); c3.close(); r2.close();
});

// ---- The hand-over ---------------------------------------------------------------------------------------

/** The heir takes over in this pretend world: a new host from his checkpoint, his own player joined as the owner. */
function takeOver(w, heir, name, token) {
  const ck = heir.takeoverCheckpoint();
  assert.ok(ck, 'the heir has a checkpoint of this generation');
  const h1 = w.adopt(HostSession.fromCheckpoint(ck, { clock: w.sched.now, lobbyAfterMs: 10000 }));
  const me = w.join(h1, name, token, { owner: true });
  return { h1, me };
}

/** The fastest any page draws its own player moving (units a second, over 0.25 s windows), while walking for `ms`. */
function topOwnSpeed(w, clients, ms) {
  let top = 0;
  const last = clients.map(() => null);
  const R = (c) => getWorld(c.rules.world, c.rules.worldSeed).radius;
  const end = w.now() + ms;
  let next = w.now();
  while (w.now() < end) {
    w.frame();
    if (w.now() < next) continue;
    next = w.now() + 250;
    clients.forEach((c, i) => {
      const pl = c.view.players[c.seat];
      if (!pl || !pl.alive || pl.air) { last[i] = null; return; }
      if (last[i]) top = Math.max(top, Math.hypot(pl.u[0] - last[i][0], pl.u[1] - last[i][1], pl.u[2] - last[i][2]) * R(c) / 0.25);
      last[i] = pl.u.slice();
    });
  }
  return top;
}

test('hand-over on purpose: the heir hosts after a 3 s hold, everyone gets his seat back, the old host comes back as a guest', () => {
  const { w, h, o, a, b } = matchRoom();
  const before = h.state.players.map((p) => ({ lives: p.lives, score: p.score, wins: p.wins }));
  const tick = h.state.tick;
  assert.equal(a.heirYou, true);
  const t0 = w.now();
  assert.equal(h.handOver(), true);
  w.hosts.splice(w.hosts.indexOf(h), 1);
  o.close(); // the old host's page goes
  w.run(200);
  assert.deepEqual(a.closedWith, { why: 'handover', gen: 1, addr: addrOf('Ann') });
  assert.deepEqual(b.closedWith, { why: 'handover', gen: 1, addr: addrOf('Ann') });
  assert.equal(a._ck.final, true, 'the heir got the final checkpoint first');
  const { h1, me: a2 } = takeOver(w, a, 'Ann', 'tok-ann');
  const b2 = w.join(h1, 'Bob', 'tok-bob');
  w.run(600);
  assert.equal(a2.seat, 1, 'the heir keeps his seat');
  assert.equal(a2.owner, true, 'and owns the room');
  assert.equal(b2.seat, 2, 'Bob is back on his seat');
  assert.equal(b2.owner, false);
  assert.equal(b2.gen, 1);
  assert.equal(h1.seats[0].kind, 'bot', 'the old host\'s seat is a computer player...');
  assert.equal(h1.seats[0].token, 'tok-host', '...keeping it for him');
  assert.deepEqual(h1.state.players.map((p) => ({ lives: p.lives, score: p.score, wins: p.wins })), before, 'lives, scores and wins unchanged');
  // The hold: nothing steps, everyone sees NEW HOST counting down, throws wait.
  assert.equal(h1.state.tick, tick, 'not a step during the hold so far');
  assert.ok(b2.view.hold > 1.5 && b2.view.hold <= HANDOVER.HOLD_MS / 1000, `hold ${b2.view.hold}`);
  assert.ok(a2.view.hold > 1.5, `the heir sees it too: ${a2.view.hold}`);
  assert.equal(b2.throwRock([1, 0, 0], 7), 0, 'no throw during the hold');
  assert.ok(w.until(() => h1.state.tick > tick, 4000), 'play goes on after the hold');
  const held = w.now() - t0;
  assert.ok(held >= HANDOVER.HOLD_MS && held < HANDOVER.HOLD_MS + 1500, `play went on ${(held / 1000).toFixed(2)} s after the hand-over`);
  w.run(200);
  assert.equal(b2.view.hold, 0);
  // Nobody moves faster than walking on any page (the 0.0.07 bug must not come back this way).
  for (const c of [a2, b2]) { const u = c.view.players[c.seat].u; c.walk([-u[0], -u[1] + 0.4, -u[2]]); }
  const top = topOwnSpeed(w, [a2, b2], 3000);
  assert.ok(top > 2 && top < C.WALK_SPEED * 1.25, `walking as drawn after the hand-over: ${top.toFixed(2)} u/s`);
  // The old host comes back with his token: an ordinary guest, on his old seat.
  const o2 = w.join(h1, 'Host', 'tok-host');
  w.run(500);
  assert.equal(o2.seat, 0, 'his seat back');
  assert.equal(o2.owner, false, 'not the host again');
  assert.equal(h1.state.players[0].kind, 'human');
  assert.equal(h1.seats[1].owner, true);
  assert.equal(o2.lobby.heir, 0, 'and, on the lowest seat, the next heir');
});

test('host lost without a word: the heir\'s checkpoint is at most about 2 s old; after the hold, anyone not back is a computer player keeping his seat', () => {
  const { w, h, o, a, b } = matchRoom();
  w.run(3100);
  // The host's page vanishes: every link drops (as the heartbeat would find after 10 s).
  w.hosts.splice(w.hosts.indexOf(h), 1);
  const lostAt = h.state.tick;
  for (const p of [...h.peers.values()]) p.conn.close();
  w.run(200);
  assert.deepEqual(a.closedWith, { why: 'lost' });
  assert.deepEqual(b.closedWith, { why: 'lost' });
  assert.equal(b.next, addrOf('Ann'), 'Bob knows where the room goes');
  const ck = a.takeoverCheckpoint();
  assert.ok(ck);
  assert.equal(ck.final, false);
  const ckTick = unpackState(ck.state).tick;
  assert.ok((lostAt - ckTick) * C.DT <= HANDOVER.CKPT_MS / 1000 + 0.1, `lost ${((lostAt - ckTick) * C.DT).toFixed(2)} s of play`);
  const { h1, me: a2 } = takeOver(w, a, 'Ann', 'tok-ann');
  w.run(HANDOVER.HOLD_MS + 300);
  assert.equal(a2.seat, 1);
  assert.equal(h1.state.players[2].kind, 'bot', 'Bob, not back after the hold, has a computer player...');
  assert.equal(h1.seats[2].token, 'tok-bob', '...keeping his seat');
  const b2 = w.join(h1, 'Bob', 'tok-bob');
  w.run(500);
  assert.equal(b2.seat, 2, 'and gets it back');
  assert.equal(h1.state.players[2].kind, 'human');
  void o;
});

test('hand-over in the lobby: the heir owns the room, can change the settings and start', () => {
  const w = world();
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const a = w.join(h, 'Ann', 'tok-ann');
  w.run(100);
  const b = w.join(h, 'Bob', 'tok-bob');
  w.run(300);
  o.chat('see you');
  w.run(300);
  h.handOver();
  w.hosts.splice(w.hosts.indexOf(h), 1);
  o.close();
  w.run(200);
  const { h1, me: a2 } = takeOver(w, a, 'Ann', 'tok-ann');
  const b2 = w.join(h1, 'Bob', 'tok-bob');
  w.run(500);
  assert.equal(a2.owner, true);
  assert.equal(a2.status, 'lobby');
  assert.equal(h1.seats[0].kind, 'open', 'the old host left on purpose: his seat is open');
  assert.ok(a2.chatLines.some((l) => l.text === 'see you'), 'the chat carried over');
  assert.ok(a2.chatLines.some((l) => l.sys && /host now/.test(l.text)), 'and says who hosts now');
  a2.setCfg({ mode: 'respawn', world: 'pebble' });
  w.run(300);
  assert.equal(b2.lobby.cfg.mode, 'respawn');
  b2.setReady(true);
  w.run(300);
  a2.start();
  w.run(300);
  assert.equal(h1.started, true);
  assert.equal(b2.status, 'playing');
  assert.equal(h1.rules.world, 'pebble');
});

// ---- Rejoin ------------------------------------------------------------------------------------------------

test('the remembered room: offered for 10 minutes, then forgotten; cleared on purpose; bad data ignored', () => {
  const m = new Map();
  const store = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  saveLastRoom('ABCDE', 'online', { host: 'moonshot-v1-ABCDE', next: addrOf('Ann') }, 1000, store);
  assert.deepEqual(loadLastRoom(1000 + 60000, store), { code: 'ABCDE', kind: 'online', host: 'moonshot-v1-ABCDE', next: addrOf('Ann'), gid: '', key: '' });
  saveLastRoom('ABCDE', 'online', { gid: 'a'.repeat(16), key: 'b'.repeat(32) }, 1000, store);
  assert.equal(loadLastRoom(1000, store).key, 'b'.repeat(32), 'the link key is kept for Rejoin');
  saveLastRoom('ABCDE', 'online', { gid: 'a'.repeat(16), key: 'short' }, 1000, store);
  assert.equal(loadLastRoom(1000, store).gid, '', 'a key that is not one is not kept, nor its gid');
  saveLastRoom('ABCDE', 'online', { host: 'not an address', next: '<x>' }, 1000, store);
  assert.deepEqual(loadLastRoom(1000, store), { code: 'ABCDE', kind: 'online', host: '', next: '', gid: '', key: '' }, 'only well-formed addresses are kept');
  assert.equal(loadLastRoom(1000 + LAST_ROOM_MS + 1, store), null);
  clearLastRoom(store);
  assert.equal(loadLastRoom(1000, store), null);
  m.set('moonshot.lastRoom', '{"code":"bad","kind":"online","at":1}');
  assert.equal(loadLastRoom(2, store), null);
  m.set('moonshot.lastRoom', 'not json');
  assert.equal(loadLastRoom(2, store), null);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  assert.equal(loadLastRoom(2, broken), null);
  saveLastRoom('ABCDE', 'local', {}, 1, broken);
  clearLastRoom(broken);
});

// ---- The knock: a host proves it is the room before anyone coming back tells it anything ----------------

/** A page that answers like a host but cannot prove it is the room: it records everything it hears. */
function impostor(w) {
  const [mine, theirs] = w.link.pair();
  const heard = [];
  mine.onmessage = (m) => {
    heard.push(m);
    // It plays along: a made-up proof and a welcome, whatever it is sent.
    if (m && m.t === 'knock') mine.send({ t: 'proof', mac: 'f'.repeat(64) });
    mine.send({ t: 'welcome', v: 7, ok: true, you: 1, lobby: { seats: [] }, rules: {}, started: false, chat: [], gid: '0'.repeat(16), key: '0'.repeat(32) });
  };
  return { conn: theirs, heard };
}

test('knock: a returning player says nothing until his host proves it is the room at the address he dialled', () => {
  const { w, h, a, b } = matchRoom();
  h.setAddresses([roomAddress('ABCDE')]);
  assert.match(b.gid, /^[0-9a-f]{16}$/);
  assert.match(b.key, /^[0-9a-f]{32}$/);
  assert.notEqual(a.gid, b.gid, 'each player his own key');
  const hellos0 = h.stats.steps; void hellos0;
  // Bob comes back to his host: the right proof, then his hello; his seat and his key are the same.
  b.conn.drop ? b.conn.drop() : b.conn.close();
  w.run(300);
  const [x, y] = w.link.pair();
  x.remote = addrOf('Bob');
  h.accept(x);
  const b2 = new ClientSession(y, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: roomAddress('ABCDE') } });
  let proved = false;
  b2.on('proved', () => { proved = true; });
  w.clients.push(b2);
  assert.equal(b2.status, 'knocking');
  w.run(500);
  assert.equal(proved, true);
  assert.equal(b2.status, 'playing');
  assert.equal(b2.seat, 2);
  assert.equal(b2.gid, b.gid, 'the same key again');

  // A knock that dialled an address this host does not hold (a page in the middle passing it on): not-room.
  const [x2, y2] = w.link.pair();
  h.accept(x2);
  const relayed = new ClientSession(y2, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: 'moonshot-v1-j-middle' } });
  const refusals = [];
  relayed.on('refused', (r) => refusals.push(r.why));
  w.clients.push(relayed);
  w.run(400);
  assert.deepEqual(refusals, ['not-room']);
  assert.equal([...h.peers.values()].filter((p) => p.helloed && p.name === 'Bob').length, 1, 'no hello came from it');

  // A host of another room at that address knows no such key: not-room, and it hears no hello.
  const other = w.host();
  other.setAddresses([roomAddress('ABCDE')]);
  const [x3, y3] = w.link.pair();
  other.accept(x3);
  const lost = new ClientSession(y3, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: roomAddress('ABCDE') } });
  const r3 = [];
  lost.on('refused', (r) => r3.push(r.why));
  w.clients.push(lost);
  w.run(400);
  assert.deepEqual(r3, ['not-room']);
  assert.equal([...other.peers.values()].some((p) => p.helloed), false, 'the other room never heard a hello');

  // A page that answers anything with a made-up proof and a welcome: refused, and all it heard is the knock.
  const imp = impostor(w);
  const fooled = new ClientSession(imp.conn, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: roomAddress('ABCDE') } });
  const r4 = [];
  fooled.on('refused', (r) => r4.push(r.why));
  w.clients.push(fooled);
  w.run(400);
  assert.deepEqual(r4, ['not-room']);
  assert.deepEqual(imp.heard.map((m) => m.t), ['knock'], 'no hello, no name, no token');
  assert.equal(JSON.stringify(imp.heard).includes('tok-bob'), false);
  assert.equal(fooled.status, 'refused');

  // A newcomer (no key) says hello as before; a player who lost his key gets his seat back by his token.
  assert.equal(checkFromClient({ t: 'hello', v: 7, name: 'X' }).t, 'hello');
});

test('knock: a different room answers at my host\'s address: the heir takes over, a guest moves on to the next address, nobody gives it a token', () => {
  const { w, h, o, a, b } = matchRoom();
  h.setAddresses([roomAddress('ABCDE')]);
  w.run(2100); // a fresh checkpoint for Ann
  // The host's page vanishes; a stranger takes the code and answers there (but cannot prove).
  w.hosts.splice(w.hosts.indexOf(h), 1);
  for (const p of [...h.peers.values()]) p.conn.close();
  w.run(200);
  const ck = a.takeoverCheckpoint();
  assert.ok(ck);
  // The heir's check at the host's address meets the stranger: no proof, so nobody of his is there.
  const imp = impostor(w);
  const probe = new ClientSession(imp.conn, { clock: w.sched.now, name: 'Ann', token: 'tok-ann', knock: { gid: a.gid, key: a.key, addr: roomAddress('ABCDE') } });
  let probeResult = '';
  probe.on('refused', (r) => { probeResult = r.why; });
  w.clients.push(probe);
  w.run(300);
  assert.equal(probeResult, 'not-room');
  assert.equal(afterProbe(probeResult), AFTER_PROBE.TAKE_OVER, 'so the heir takes over');
  const h1 = w.adopt(HostSession.fromCheckpoint(ck, { clock: w.sched.now, lobbyAfterMs: 10000 }));
  h1.setAddresses([addrOf('Ann')]);
  const a2 = w.join(h1, 'Ann', 'tok-ann', { owner: true });
  w.run(300);
  // Bob tries his announced addresses: the next one (Ann's), then the host's. The keys came with the
  // checkpoint, so Ann's host proves itself to Bob at her address.
  const tried = addressesToTry({ hostAddr: roomAddress('ABCDE'), nextAddr: b.next, myAddr: addrOf('Bob') });
  assert.deepEqual(tried, [addrOf('Ann'), roomAddress('ABCDE')]);
  const imp2 = impostor(w);
  const atCode = new ClientSession(imp2.conn, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: roomAddress('ABCDE') } });
  let r1 = '';
  atCode.on('refused', (r) => { r1 = r.why; });
  w.clients.push(atCode);
  const [x, y] = w.link.pair();
  x.remote = addrOf('Bob');
  h1.accept(x);
  const b2 = new ClientSession(y, { clock: w.sched.now, name: 'Bob', token: 'tok-bob', knock: { gid: b.gid, key: b.key, addr: addrOf('Ann') } });
  w.clients.push(b2);
  w.run(600);
  assert.equal(r1, 'not-room', 'at the code: a failed try');
  assert.equal(b2.status, 'playing', 'at the next address: the room');
  assert.equal(b2.seat, 2);
  for (const heard of [imp.heard, imp2.heard]) {
    assert.deepEqual(heard.map((m) => m.t), ['knock'], 'the stranger heard knocks only');
    assert.equal(/tok-|"token"/.test(JSON.stringify(heard)), false, 'and no token');
  }
  void o; void a2;
});

test('knock and keys: messages are checked; a new host carries every key; SHA-256 on long and non-ASCII input', () => {
  const k = { t: 'knock', gid: 'a'.repeat(16), nonce: 'b'.repeat(32), addr: roomAddress('ABCDE') };
  assert.deepEqual(checkFromClient(k), k);
  for (const bad of [{ ...k, gid: 'A'.repeat(16) }, { ...k, gid: 'a'.repeat(15) }, { ...k, nonce: 'x'.repeat(32) }, { ...k, nonce: 5 }, { ...k, addr: 'evil' }, { ...k, addr: 'moonshot-v1-' + 'a'.repeat(65) }]) {
    assert.equal(checkFromClient(bad), null, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual(checkFromHost({ t: 'proof', mac: 'c'.repeat(64) }), { t: 'proof', mac: 'c'.repeat(64) });
  for (const bad of [{ t: 'proof', mac: 'c'.repeat(63) }, { t: 'proof', mac: 'G'.repeat(64) }, { t: 'proof' }]) assert.equal(checkFromHost(bad), null);
  assert.deepEqual(checkFromHost({ t: 'not-room', extra: 1 }), { t: 'not-room' });
  // A welcome with a malformed key gives none.
  const r = room4Welcome({ gid: 'zz', key: 'k' });
  assert.equal(r.gid, '');
  assert.equal(r.key, '');
  // A checkpoint carries the keys; a host rebuilt from it has them all.
  const { h } = matchRoom();
  const ck = JSON.parse(JSON.stringify(h.checkpoint({ heirSeat: 1 })));
  assert.equal(ck.keys.length, h.keys.size);
  const h1 = HostSession.fromCheckpoint(ck, { clock: () => 0 });
  for (const [gid, e] of h.keys) assert.equal(h1.keys.get(gid).key, e.key);
  ck.keys.push(['not-hex', 'x', 'y']);
  assert.equal(HostSession.fromCheckpoint(ck, { clock: () => 0 }).keys.size, h.keys.size, 'a malformed key is dropped');
  // SHA-256 against Node's own, on input longer than one 64-byte block and on non-ASCII text.
  for (const t of ['The quick brown fox jumps over the lazy dog, and then jumps back again, twice.', 'Zoë · 地球 · 🚀 rocket', 'x'.repeat(200)]) {
    assert.equal(sha256Hex(t), createHash('sha256').update(t, 'utf8').digest('hex'), t.slice(0, 20));
  }
});

/** The checked copy of a welcome with these key fields. */
function room4Welcome(extra) {
  return checkFromHost({ t: 'welcome', v: 7, ok: true, you: 0, lobby: { seats: [] }, rules: {}, started: false, chat: [], ...extra });
}

test('the heir is told when the broker says his own id was taken (it was freed while his link was down)', async () => {
  const broker = new Map(), offers = [];
  const Peer = fakePeer(broker, offers);
  const r1 = await hostOnline('LOSTI', () => {}, { Peer, heartbeat: false });
  const c1 = await joinOnline('LOSTI', { Peer, fastLane: false });
  let told = 0;
  c1.onAddrLost = () => { told++; };
  const mine = broker.get(c1.addr);
  mine.emit('error', { type: 'peer-unavailable', message: 'Could not connect to peer x' });
  assert.equal(told, 0, 'other broker trouble after connecting does not matter');
  mine.emit('error', { type: 'unavailable-id', message: `ID "${c1.addr}" is taken` });
  assert.equal(told, 1, 'but a taken id is reported (through the heartbeat wrapper too)');
  c1.close(); r1.close();
});
