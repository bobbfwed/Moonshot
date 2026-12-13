// Tests for the moves of 0.0.07 over the network and in the computer players: a remote player's jump
// drawn on another client against the host's truth (95th percentile under 0.2 at 80 ms one-way
// delay, under 0.5 at 200 ms); your own predicted jump once the host has it (under 0.3); a catch
// pressed on the client at the right moment by its own view succeeds on the host at 80 ms in at
// least 95 of 100 trials; the new commands' checks (malformed ones refused, a guest cannot make
// another seat jump or catch); the computer players never jump into lava and try catches at their
// level's rate. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryLink } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { checkFromClient, cmdMsg } from '../src/net/protocol.js';
import { C, height, getWorld, createMatch, step, ticksFor, norm, tangentOf, slide, KIND, hopApexTime } from '../src/sim/index.js';

const FRAME_MS = 1000 / 60;

/** A host and two clients over one pretend link. */
function setup(delay, rules = {}) {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay, jitter: delay * 0.2, loss: 0.05, seed: 5 });
  const host = new HostSession({ clock: sched.now, seats: 2, seed: 9, botsFill: false, rules: { world: 'standard', worldSeed: 3, lives: 99, roundTime: 600, countdown: 1, specialRocks: false, ...rules } });
  const clients = [];
  for (let i = 0; i < 2; i++) {
    const [a, b] = link.pair();
    host.accept(a, { owner: i === 0 });
    clients.push(new ClientSession(b, { clock: sched.now, name: `P${i}` }));
  }
  let t = 0;
  const frame = () => { sched.runUntil(t); host.update(); sched.runUntil(t); for (const c of clients) c.update(); t += FRAME_MS; };
  return { sched, host, clients, frame, now: () => t };
}

/** p-th percentile. */
const pct = (list, p) => { const s = Float64Array.from(list).sort(); return s.length ? s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))] : 0; };

for (const delay of [80, 200]) {
  test(`jumps at ${delay} ms one-way delay: a remote player's jump as drawn, and your own predicted one, against the host's truth`, () => {
    const w = setup(delay);
    for (let i = 0; i < 90; i++) w.frame();
    w.host.start();
    const W = getWorld('standard', 3);
    // The host's truth: each step, jumper's feet (3D) and whether he is in the air.
    const truth = [];
    const tick = w.host._tick.bind(w.host);
    w.host._tick = () => { tick(); const pl = w.host.state.players[w.clients[0].seat]; const r = W.radius + pl.gh; truth[w.host.state.tick] = [pl.u[0] * r, pl.u[1] * r, pl.u[2] * r, pl.air ? 1 : 0]; };
    const at = (time) => { const k = Math.round(time / C.DT); return truth[k] || null; };
    const remote = [], own = [];
    let nextJump = 3000, rng = 7;
    const rand = () => { rng = (Math.imul(rng, 1103515245) + 12345) >>> 0; return rng / 4294967296; };
    const remoteSamples = [], ownSamples = [];
    while (w.now() < 40000) {
      w.frame();
      const [jc, wc] = w.clients;
      if (!jc.view.ready || jc.view.phase !== 'play') continue;
      const me = jc.view.players[jc.seat];
      if (w.now() >= nextJump && jc.canJump()) {
        // Sometimes walking first: the jump then carries the walking speed.
        if (rand() < 0.5) { const u = me.u; jc.walk(slide(u, tangentOf(u, [rand() - 0.5, rand() - 0.5, rand() - 0.5]), 4 / W.radius)[0]); }
        nextJump = w.now() + 1800 + rand() * 1200;
      }
      if (jc._pending.some((c) => c.type === 'walk') && w.now() > nextJump - 1500 && w.now() < nextJump - 1400 && jc.canJump()) jc.jump(rand());
      if (w.now() > nextJump - 1650 && w.now() < nextJump - 1630 && jc.canJump()) jc.jump(rand());
      // The jumper as the other client draws him (100 ms in the past), and as he draws himself.
      const rp = wc.view.players[jc.seat];
      if (rp && wc.view.ready) { const r = W.radius + height(W, rp.u) + rp.alt; remoteSamples.push([wc.view.time - 0.1, rp.u.map((x) => x * r)]); }
      const r2 = W.radius + height(W, me.u) + me.alt;
      ownSamples.push([jc.view.time + jc.commandDelay(), me.u.map((x) => x * r2), jc._pending.some((c) => c.type === 'jump')]);
    }
    for (let i = 0; i < 30; i++) w.frame();
    for (const [time, p] of remoteSamples) { const tr = at(time); if (tr && tr[3]) remote.push(Math.hypot(p[0] - tr[0], p[1] - tr[1], p[2] - tr[2])); }
    for (const [time, p, pend] of ownSamples) { const tr = at(time); if (tr && tr[3] && !pend) own.push(Math.hypot(p[0] - tr[0], p[1] - tr[1], p[2] - tr[2])); }
    const jumps = w.host.state.players[w.clients[0].seat].jumpTick > 0;
    console.log(`  [${delay} ms] a remote player's jump as drawn: p95 ${pct(remote, 95).toFixed(3)} u (${remote.length} samples in the air); your own predicted jump: p95 ${pct(own, 95).toFixed(3)} u (${own.length})`);
    assert.ok(jumps && remote.length > 300 && own.length > 300, 'enough jumps');
    assert.ok(pct(remote, 95) < (delay === 80 ? 0.2 : 0.5), `remote p95 ${pct(remote, 95)}`);
    assert.ok(pct(own, 95) < 0.3, `own p95 ${pct(own, 95)}`);
  });
}

test('a catch pressed at the right moment by the client\'s own view succeeds on the host at 80 ms one-way delay, at least 95 of 100 times', () => {
  const w = setup(80, { world: 'flat' });
  for (let i = 0; i < 20; i++) w.frame();
  w.host.start();
  while (w.host.state.phase !== 'play') w.frame();
  for (let i = 0; i < 60; i++) w.frame();
  const c = w.clients[0], seat = c.seat, other = 1 - seat;
  const W = getWorld('flat', 1);
  let caught = 0, tries = 0;
  w.host.on('events', (evs) => { for (const e of evs) if (e.type === 'caught' && e.seat === seat) caught++; });
  const st = w.host.state;
  for (let trial = 0; trial < 100; trial++) {
    const pl = st.players[seat];
    pl.invuln = 0; pl.carried = 0; pl.hand.length = 0;
    for (const r of st.rocks) if (r.mode === 'held' && r.holder === seat) { r.mode = 'ground'; r.holder = -1; }
    // A ring-speed rock thrown by the other player, 1.2 s from him.
    const rock = st.rocks.find((r) => r.mode === 'ground');
    const r0 = W.radius + pl.gh + C.HAND_HEIGHT, v = Math.sqrt(W.mu / r0);
    const wdir = tangentOf(pl.u, [Math.cos(trial), Math.sin(trial), 0.3]);
    const ang = v * 1.2 / r0;
    const p = pl.u.map((x, k) => (x * Math.cos(ang) - wdir[k] * Math.sin(ang)) * r0);
    const pv = pl.u.map((x, k) => (wdir[k] * Math.cos(ang) + x * Math.sin(ang)) * v);
    Object.assign(rock, { mode: 'flying', p, v: pv, owner: other, releaseT: -10, seq: 0, meteor: false, kind: KIND.PLAIN });
    // The client presses when, as it draws things, the rock will reach him in 0.12 s.
    let pressed = false;
    for (let i = 0; i < 180; i++) {
      w.frame();
      if (pressed) continue;
      const vr = c.view.rocks[rock.id], me = c.view.players[seat];
      if (!vr || vr.mode !== 'flying' || !me) continue;
      const bc = me.u.map((x) => x * (W.radius + C.BODY_CENTRE_HEIGHT));
      const d = Math.hypot(vr.p[0] - bc[0], vr.p[1] - bc[1], vr.p[2] - bc[2]);
      if ((d - C.HIT_RADIUS) / v <= 0.12) { pressed = !!c.catchPress(); tries++; }
    }
    for (let i = 0; i < 40; i++) w.frame();
  }
  console.log(`  catches at 80 ms: ${caught} of ${tries} presses succeeded on the host`);
  assert.ok(caught >= 95, `${caught} of 100`);
});

test('protocol: jump, catch and swap commands pass clean; malformed ones are refused; a guest cannot make another seat jump or catch', () => {
  assert.deepEqual(checkFromClient(cmdMsg(3, 1, { type: 'jump', charge: 0.5 })), { t: 'cmd', seq: 3, seat: 1, type: 'jump', charge: 0.5 });
  assert.deepEqual(checkFromClient(cmdMsg(4, 1, { type: 'catch', at: 1234 })), { t: 'cmd', seq: 4, seat: 1, type: 'catch', at: 1234 });
  assert.deepEqual(checkFromClient(cmdMsg(5, 1, { type: 'swap' })), { t: 'cmd', seq: 5, seat: 1, type: 'swap' });
  for (const bad of [
    { t: 'cmd', seq: 1, seat: 0, type: 'jump' }, { t: 'cmd', seq: 1, seat: 0, type: 'jump', charge: 1.5 }, { t: 'cmd', seq: 1, seat: 0, type: 'jump', charge: -0.1 },
    { t: 'cmd', seq: 1, seat: 0, type: 'jump', charge: NaN }, { t: 'cmd', seq: 1, seat: 0, type: 'jump', charge: '1' },
    { t: 'cmd', seq: 1, seat: 0, type: 'catch' }, { t: 'cmd', seq: 1, seat: 0, type: 'catch', at: -1 }, { t: 'cmd', seq: 1, seat: 0, type: 'catch', at: 1.5 },
    { t: 'cmd', seq: 1, seat: 0, type: 'catch', at: 2 ** 41 }, { t: 'cmd', seq: 1, seat: 9, type: 'swap' }, { t: 'cmd', seq: 1, seat: 0, type: 'fly' },
  ]) assert.equal(checkFromClient(bad), null, JSON.stringify(bad));
  // A guest sends commands for the owner's seat: refused, nothing happens.
  const w = setup(0);
  for (let i = 0; i < 20; i++) w.frame();
  w.host.start();
  while (w.host.state.phase !== 'play') w.frame();
  const guest = w.clients[1], ownerSeat = w.clients[0].seat;
  const before = w.host.stats.refusedCmds;
  guest.conn.send({ t: 'cmd', seq: 900, seat: ownerSeat, type: 'jump', charge: 1 });
  guest.conn.send({ t: 'cmd', seq: 901, seat: ownerSeat, type: 'catch', at: w.host.state.tick });
  for (let i = 0; i < 5; i++) w.frame();
  const pl = w.host.state.players[ownerSeat];
  assert.equal(w.host.stats.refusedCmds, before + 2);
  assert.ok(!pl.air && !pl.catchOpen, 'the owner did not jump or catch');
});

test('computer players: never jump into lava (cinder); catch attempts by strength (easy never; normal about a third, hard about two thirds of the rocks they notice and cannot dodge)', () => {
  // Lava: a long run of computer players of each strength on cinder.
  const tally = {};
  for (const level of ['easy', 'normal', 'hard']) {
    let jumps = 0, lava = 0, knocked = 0;
    for (let m = 0; m < 6; m++) {
      const st = createMatch({ seed: 40 + m, seats: Array.from({ length: 4 }, () => ({ kind: 'bot', level })), rules: { world: 'cinder', worldSeed: 10 + m, mode: 'respawn', matchTime: 240, scoreTarget: 0, countdown: 0 } });
      // (A heavy rock's knock-back may end in lava too: only a landing that began as a jump counts.)
      const how = [];
      while (st.phase === 'play') for (const e of step(st, null)) {
        if (e.type === 'jump') { jumps++; how[e.seat] = 'jump'; } else if (e.type === 'knock') how[e.seat] = 'knock';
        if (e.type === 'hit' && e.cause === 'lava') { if (how[e.seat] === 'jump') lava++; else knocked++; }
      }
    }
    tally[level] = { jumps, lava, knocked };
    assert.equal(lava, 0, `${level} jumped into lava`);
  }
  // Catches: a rock with too little warning to walk clear (0.45 s), 300 times per strength.
  const rate = {};
  for (const level of ['easy', 'normal', 'hard']) {
    let tries = 0, ok = 0;
    for (let k = 0; k < 300; k++) {
      const st = createMatch({ seed: 100 + k, seats: [{ kind: 'bot', level }, { kind: 'human' }], rules: { world: 'flat', countdown: 0, specialRocks: false } });
      const W = getWorld('flat', 1);
      for (let i = 0; i < 90; i++) step(st, null);
      const pl = st.players[0];
      pl.target = null; pl.path = null; pl.vel = [0, 0, 0]; pl.invuln = 0; pl.bot.dodgeAt = -1; pl.bot.dodgeUntil = 0; pl.bot.plan = null;
      const r0 = W.radius + pl.gh + C.HAND_HEIGHT, v = Math.sqrt(W.mu / r0);
      const wdir = tangentOf(pl.u, [Math.cos(k), Math.sin(k), 0.2]);
      const ang = v * 0.55 / r0;
      const rock = st.rocks.find((r) => r.mode === 'ground');
      Object.assign(rock, { mode: 'flying', p: pl.u.map((x, i) => (x * Math.cos(ang) - wdir[i] * Math.sin(ang)) * r0), v: pl.u.map((x, i) => (wdir[i] * Math.cos(ang) + x * Math.sin(ang)) * v), owner: 1, releaseT: -10 });
      pl.bot.nextThreatCheck = st.t;
      let tried = false, caught = false;
      for (let i = 0; i < 90; i++) for (const e of step(st, null)) { if (e.type === 'catchOpen' && e.seat === 0) tried = true; if (e.type === 'caught' && e.seat === 0) caught = true; }
      if (tried) tries++;
      if (caught) ok++;
    }
    rate[level] = { tries: tries / 300, success: tries ? ok / tries : 0 };
  }
  console.log(`  lava over 6 x 240 s on cinder: ${Object.entries(tally).map(([k, v]) => `${k} ${v.jumps} jumps, ${v.lava} into lava (knocked into it: ${v.knocked})`).join('; ')}`);
  console.log(`  catch tries on rocks they cannot dodge: ${Object.entries(rate).map(([k, v]) => `${k} ${(100 * v.tries).toFixed(0)}% (${(100 * v.success).toFixed(0)}% of them caught)`).join('; ')}`);
  assert.equal(rate.easy.tries, 0);
  assert.ok(rate.normal.tries > 0.12 && rate.normal.tries < 0.4, `normal ${rate.normal.tries}`);
  assert.ok(rate.hard.tries > 0.35 && rate.hard.tries < 0.75 && rate.hard.tries > rate.normal.tries, `hard ${rate.hard.tries}`);
  assert.ok(rate.hard.success > 0.5 && rate.hard.success < 1, `hard catches sometimes fail: ${rate.hard.success}`);
  void hopApexTime; void norm;
});
