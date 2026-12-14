// Tests for the skip to the end of a round (0.0.11, the owner's request: "when only bots are left,
// allow the host to simulate the rest of the game, instead of waiting to watch"): the state a skip
// ends in is exactly the state playing on would have reached; it is refused while a person is still
// in the round, in Respawn, outside play, during a new host's hold and from anyone but the room's
// owner; after it every page's clock agrees with the host's at once and nobody is drawn moving faster
// than walking (the warning of 0.0.07: a clock left behind drew the player racing); nothing from the
// skipped part is played as an event; a page joining during it starts from after it; a new host after
// a hand-over can skip. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, HANDOVER, SKIP } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryLink } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { packState, unpackState } from '../src/net/checkpoint.js';
import { checkFromClient, checkFromHost, skipMsg, snapMsg, PROTOCOL } from '../src/net/protocol.js';
import { C, step, hashState, getWorld, skippable, snapshot, createMatch } from '../src/sim/index.js';

const FRAME_MS = 1000 / 60;

/** A room in pretend time over a pretend link (as in test/handover.test.js). */
function world({ delay = 0, jitter = 0, seats = 4, rules = {} } = {}) {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay, jitter, loss: 0, seed: 4 });
  const hosts = [], clients = [];
  let t = 0;
  const w = {
    sched, hosts, clients,
    host(o = {}) {
      const h = new HostSession({ clock: sched.now, seats, seed: 7, lobbyAfterMs: 10000, rules: { world: 'standard', worldSeed: 3, countdown: 1, specialRocks: false, ...rules }, ...o });
      hosts.push(h);
      return h;
    },
    adopt(h) { hosts.push(h); return h; },
    join(h, name, token, { owner = false, spectate = false } = {}) {
      const [a, b] = link.pair();
      if (!owner) { a.remote = `moonshot-v1-j-${name.toLowerCase()}`; b.addr = a.remote; }
      h.accept(a, { owner });
      const c = new ClientSession(b, { clock: sched.now, name, token, spectate });
      c.nopes = [];
      c.on('nope', ({ why }) => c.nopes.push(why));
      c.hits = [];
      c.on('fx', (evs) => { for (const e of evs) if (e.type === 'hit' || e.type === 'eliminated') c.hits.push(e); });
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

/** Knocks seat `seat` out of the round: one life left and a rock (thrown by seat `by`) on his body. */
function knockOut(h, seat, by) {
  const st = h.state, pl = st.players[seat];
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground');
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0]; rk.owner = by; rk.releaseT = -10; rk.meteor = false;
}

/** A room: the host's own player (seat 0), a guest (seat 1) and computer players, in play. */
function room(opts = {}) {
  const w = world(opts);
  const h = w.host();
  const o = w.join(h, 'Host', 'tok-host', { owner: true });
  w.run(100);
  const g = w.join(h, 'Ann', 'tok-ann');
  w.run(200);
  g.setReady(true);
  w.run(200);
  o.start();
  w.until(() => h.started && h.state.phase === 'play');
  w.run(1500);
  return { w, h, o, g };
}

/** Knocks both people out and waits until the round is theirs no more. */
function bothOut(r) {
  knockOut(r.h, r.o.seat, 2);
  knockOut(r.h, r.g.seat, 3);
  assert.ok(r.w.until(() => !r.h.state.players[r.o.seat].alive && !r.h.state.players[r.g.seat].alive, 3000), 'both people out');
  r.w.run(300);
}

test('skip: the state it ends in is exactly the state playing on reaches (same winner, scores, places, counters)', () => {
  for (const [worldId, seats, teams] of [['standard', 4, false], ['giant', 8, true], ['rift', 4, false]]) {
    const w = world({ seats, rules: { world: worldId, teams } });
    const h = w.host();
    const o = w.join(h, 'Host', 'tok-host', { owner: true });
    w.run(200);
    o.start();
    w.until(() => h.started && h.state.phase === 'play');
    w.run(1200);
    knockOut(h, o.seat, 1);
    assert.ok(w.until(() => !h.state.players[o.seat].alive, 3000), `${worldId}: out`);
    assert.equal(h.skipWhy(), '', `${worldId}: the round may be skipped`);
    let copy = null, fromTick = -1;
    h.on('skip', (e) => { if (e.on) { fromTick = h.state.tick; copy = unpackState(JSON.parse(JSON.stringify(packState(h.state)))); } });
    o.skipRound();
    assert.ok(w.until(() => h.lastSkip, 30000), `${worldId}: the skip ends`);
    // Playing on from the same moment, step by step with no commands, as the host would have.
    while (copy.phase === 'play') step(copy, []);
    assert.equal(h.state.tick, copy.tick, `${worldId}: the same step`);
    assert.equal(hashState(h.state), hashState(copy), `${worldId}: the same state`);
    assert.deepEqual(h.state.winners, copy.winners);
    assert.ok(h.state.phase === 'roundEnd' || h.state.phase === 'matchEnd');
    const sk = h.lastSkip;
    assert.equal(sk.from, fromTick);
    assert.ok(sk.updates >= Math.ceil(sk.steps / SKIP.CHUNK_STEPS), 'spread over updates');
    console.log(`  skip on ${worldId} (${seats} seats): ${sk.steps} steps (${(sk.steps / C.TICK_HZ).toFixed(1)} s of play) in ${sk.updates} updates, longest ${sk.longestMs} ms of pretend time; winners ${JSON.stringify(h.state.winners)}`);
  }
});

test('skip: refused while a person is still in, outside play, in Respawn, and from anyone but the owner', () => {
  // A person (the owner) still in.
  let r = room();
  assert.equal(r.h.skipWhy(), 'people');
  r.o.skipRound();
  r.w.run(200);
  assert.equal(r.h._skip, null);
  assert.deepEqual(r.o.nopes, ['skip']);
  // The guest still in, the owner out: still refused.
  knockOut(r.h, r.o.seat, 2);
  r.w.until(() => !r.h.state.players[r.o.seat].alive, 3000);
  r.w.run(200);
  assert.equal(r.h.skipWhy(), 'people');
  r.o.skipRound();
  r.w.run(200);
  assert.equal(r.h._skip, null);
  // Both out: a guest may not ask.
  knockOut(r.h, r.g.seat, 3);
  r.w.until(() => !r.h.state.players[r.g.seat].alive, 3000);
  r.w.run(200);
  assert.equal(r.h.skipWhy(), '');
  r.g.skipRound();
  r.w.run(200);
  assert.equal(r.h._skip, null);
  assert.deepEqual(r.g.nopes, ['owner']);
  // A forged request on the host itself changes nothing outside play: the countdown.
  const hc = world().host();
  assert.equal(hc.skipWhy(), 'started');
  assert.equal(hc.skipRound(), false);
  r = room();
  bothOut(r);
  r.h.state.phase = 'countdown';
  assert.equal(r.h.skipWhy(), 'phase');
  assert.equal(r.h.skipRound(), false);
  // Respawn: never (a hit player comes back; nothing to skip).
  const rs = room({ rules: { mode: 'respawn' } });
  knockOut(rs.h, rs.o.seat, 2);
  knockOut(rs.h, rs.g.seat, 3);
  rs.w.until(() => !rs.h.state.players[rs.o.seat].alive && !rs.h.state.players[rs.g.seat].alive, 3000);
  assert.equal(rs.h.skipWhy(), 'mode');
  rs.o.skipRound();
  rs.w.run(200);
  assert.equal(rs.h._skip, null);
  assert.deepEqual(rs.o.nopes, ['skip']);
  // The shared rule pages use for the button.
  const v = { players: [{ kind: 'human', alive: false }, { kind: 'bot', alive: true }] };
  assert.equal(skippable({ mode: 'lms' }, 'play', v.players), true);
  assert.equal(skippable({ mode: 'respawn' }, 'play', v.players), false);
  assert.equal(skippable({ mode: 'lms' }, 'roundEnd', v.players), false);
  assert.equal(skippable({ mode: 'lms' }, 'play', [{ kind: 'human', alive: true }, { kind: 'bot', alive: true }]), false);
});

/**
 * The fastest any of `clients` draws anyone on the ground moving (u/s over 0.25 s windows) during
 * `ms`; players in the air (a jump, a knock-back) are left out on the page and on the host.
 */
function topDrawnSpeed(w, h, clients, ms) {
  let top = 0, who = '';
  const last = clients.map(() => []);
  const end = w.now() + ms;
  let next = w.now();
  while (w.now() < end) {
    w.frame();
    if (w.now() < next) continue;
    next = w.now() + 250;
    clients.forEach((c, i) => {
      const R = getWorld(c.rules.world, c.rules.worldSeed).radius;
      c.view.players.forEach((pl, s) => {
        const hp = h.state.players[s];
        if (!pl || !pl.alive || pl.air || pl.alt > 0.01 || !hp || hp.air) { last[i][s] = null; return; }
        const q = last[i][s];
        if (q) {
          const v = Math.hypot(pl.u[0] - q[0], pl.u[1] - q[1], pl.u[2] - q[2]) * R / 0.25;
          if (v > top) { top = v; who = `${c.seat} drawing ${s}`; }
        }
        last[i][s] = pl.u.slice();
      });
    });
  }
  return { top, who };
}

for (const lag of [0, 80]) {
  test(`skip (${lag} ms lag): pages freeze, then show the round's end; their clocks agree at once; nobody is drawn faster than walking afterwards; no events from the skipped part`, () => {
    const r = room({ delay: lag, jitter: lag * 0.2 });
    bothOut(r);
    const { w, h, o, g } = r;
    const fromTick = h.state.tick;
    o.skipRound();
    // The skip begins: every page stops moving anything.
    assert.ok(w.until(() => g.view.skipping && o.view.skipping, 2000), 'both pages hear of it');
    const frozen = g.view.players.map((p) => p.u.slice()), frozenT = g.view.time;
    // A page joining now is answered once the skip is over.
    const late = w.join(h, 'Late', 'tok-late', { spectate: true });
    let froze = true;
    while (!h.lastSkip && w.now() < 60000) {
      w.frame();
      if (g.view.skipping && (g.view.time !== frozenT || g.view.players.some((p, i) => p.u[0] !== frozen[i][0] || p.u[1] !== frozen[i][1]))) froze = false;
      if (h._skip) assert.equal(late.status, 'joining', 'the late page waits');
    }
    assert.ok(h.lastSkip, 'the skip ended');
    assert.ok(froze, 'nothing moved on the guest\'s page during the skip');
    assert.ok(h.lastSkip.jumpMs > 0, `the host's clock jumped ${h.lastSkip.jumpMs} ms`);
    w.run(lag * 3 + 300);
    // Every page shows the same round end, at the host's time.
    for (const c of [o, g, late]) {
      assert.equal(c.view.skipping, false);
      assert.equal(c.view.phase, h.state.phase, `seat ${c.seat}: the same phase`);
      assert.deepEqual([...c.view.winners], h.state.winners, `seat ${c.seat}: the same winners`);
      assert.deepEqual(c.view.players.map((p) => p.wins), h.state.players.map((p) => p.wins));
      const off = Math.abs(c.view.time - h.hostTime() / 1000) * 1000;
      assert.ok(off < 40 + lag * 0.6, `seat ${c.seat}: clock off by ${off.toFixed(1)} ms after the skip`);
    }
    // Nothing from the skipped part was played as an event (no hit feed, no sounds).
    for (const c of [o, g]) assert.equal(c.hits.filter((e) => e.tick > fromTick + 2 && e.tick <= h.lastSkip.to).length, 0, `seat ${c.seat}: no events from the skipped part`);
    // Afterwards (the round's end, the next round's countdown and play): nobody drawn faster than walking.
    let m = topDrawnSpeed(w, h, [o, g], 1500);
    assert.ok(m.top < C.WALK_SPEED * 1.3, `round end: ${m.top.toFixed(2)} u/s (${m.who})`);
    if (h.state.phase === 'roundEnd') {
      assert.ok(w.until(() => h.state.phase === 'play' && o.view.phase === 'play' && g.view.phase === 'play', 10000), 'the next round');
      w.run(300);
      for (const c of [o, g]) {
        const u = c.view.players[c.seat].u;
        c.walk([-u[0] + 0.2, -u[1] + 0.3, -u[2]]);
      }
      m = topDrawnSpeed(w, h, [o, g], 4000);
      for (const c of [o, g]) {
        const off = Math.abs(c.view.time - h.hostTime() / 1000) * 1000;
        assert.ok(off < 40 + lag * 0.6, `seat ${c.seat}: clock off by ${off.toFixed(1)} ms in the next round`);
      }
      console.log(`  skip at ${lag} ms: ${h.lastSkip.steps} steps skipped, the clock jumped ${(h.lastSkip.jumpMs / 1000).toFixed(1)} s; next round: fastest anyone drawn ${m.top.toFixed(2)} u/s (walking ${C.WALK_SPEED})`);
      assert.ok(m.top < C.WALK_SPEED * 1.3, `next round: ${m.top.toFixed(2)} u/s (${m.who})`);
    }
  });
}

test('skip: a page whose clock still has samples from before the jump is not misled (pongs to pings sent before the news are dropped)', () => {
  const r = room({ delay: 60 });
  bothOut(r);
  const { w, h, o, g } = r;
  o.skipRound();
  w.until(() => h.lastSkip, 60000);
  w.until(() => g._skipNo === h.skipNo, 2000);
  // A late pong carrying the old clock (sent before the news) changes nothing.
  const off = g.offset;
  g._onMessage({ t: 'pong', c: g._skipAt - 30, h: 1000, z: 0 });
  assert.equal(g.offset, off);
  assert.equal(g._samples.some((s) => s.off < off - 1000), false);
  // A snapshot from before the skip (q one less) is not used.
  const before = g._base.tick;
  const old = snapshot(createMatch({ seed: 1, seats: [{ kind: 'human' }, { kind: 'bot' }] }));
  old[1] = before + 5;
  g._onMessage(snapMsg(before + 5, 0, -1, 0, old, h.matchNo, 0, h.skipNo - 1));
  w.frame();
  assert.notEqual(g._base.tick, before + 5);
});

test('skip: after a hand-over the new host can skip (not during its hold)', () => {
  const r = room();
  bothOut(r);
  const { w, h, g } = r;
  w.run(2200); // a checkpoint since both went out
  assert.equal(g.heirYou, true);
  assert.equal(h.handOver(), true);
  w.hosts.splice(w.hosts.indexOf(h), 1);
  const ck = g.takeoverCheckpoint();
  const h1 = w.adopt(HostSession.fromCheckpoint(ck, { clock: w.sched.now, lobbyAfterMs: 10000 }));
  const me = w.join(h1, 'Ann', 'tok-ann', { owner: true });
  w.run(500);
  assert.equal(me.owner, true);
  assert.equal(h1.skipWhy(), 'hold');
  me.skipRound();
  w.run(200);
  assert.deepEqual(me.nopes, ['skip']);
  w.run(HANDOVER.HOLD_MS);
  assert.equal(h1.skipWhy(), '');
  me.skipRound();
  assert.ok(w.until(() => h1.lastSkip, 30000), 'the new host skipped');
  w.run(300);
  assert.equal(me.view.phase, h1.state.phase);
  assert.ok(Math.abs(me.view.time - h1.hostTime() / 1000) < 0.05);
});

test('skip: the messages are checked both ways', () => {
  assert.ok(PROTOCOL >= 9, 'the skip came with protocol 9');
  assert.deepEqual(checkFromClient({ t: 'skip' }), { t: 'skip' });
  assert.deepEqual(checkFromClient({ t: 'skip', evil: 1 }), { t: 'skip' });
  assert.deepEqual(checkFromHost(skipMsg(2)), { t: 'skip', q: 2, on: true });
  assert.deepEqual(checkFromHost(skipMsg(2, 5000, 12345.5)), { t: 'skip', q: 2, k: 5000, j: 12345.5, on: false });
  for (const bad of [{ t: 'skip', q: 0, on: true }, { t: 'skip', q: 1.5, on: true }, { t: 'skip', q: 1, k: -1, j: 0 }, { t: 'skip', q: 1, k: 10, j: 'x' },
    { t: 'skip', q: 1, k: 10, j: 1e9 }, { t: 'skip', q: 1, k: 10 }, { t: 'skip', q: 1, k: 10, j: NaN }]) assert.equal(checkFromHost(bad), null, JSON.stringify(bad));
  const st = createMatch({ seed: 1, seats: [{ kind: 'human' }, { kind: 'bot' }] });
  assert.equal(checkFromHost(snapMsg(st.tick, 0, -1, 0, snapshot(st), 1, 0, 3)).q, 3);
  assert.equal(checkFromHost(snapMsg(st.tick, 0, -1, 0, snapshot(st), 1)).q, 0);
  assert.equal('q' in snapMsg(st.tick, 0, -1, 0, snapshot(st), 1), false, 'no skip, no field');
  assert.equal(checkFromHost({ t: 'nope', why: 'skip' }).why, 'skip');
});
