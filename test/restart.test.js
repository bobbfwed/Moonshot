// Regression tests for the owner's report of 2026-12-12 (0.0.07): "if you die, and press the reset
// button at the top-right, when the game starts again, you can move around the map extremely fast".
// The cause: when a new match's 'start' and its first snapshot reached the client in the same frame
// (always so in solo play with no lag), ClientSession.update() kept the old match's clock for that
// frame, and the clamp that never lets the client's time run backwards then held the view seconds
// ahead of the new match: your predicted player raced to wherever he was told to walk, and rocks were
// drawn seconds in the future. Also covered: pongs answered by the old match's clock and snapshots of
// the old match that arrive late on the fast lane are ignored after a restart.
// Each test plays a host and a client over the pretend link in pretend time, knocks the player
// out, restarts (as the top bar's button does: host.restart()), walks, and measures the client's
// time against the host's and the drawn player's speed. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryLink } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { C, getWorld, snapshot } from '../src/sim/index.js';

const FRAME_MS = 1000 / 60;

/** A solo-like setup: one host, one client, a pretend link with the given lag. */
function solo({ delay = 0, jitter = 0, loss = 0 } = {}) {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay, jitter, loss, seed: 3 });
  const host = new HostSession({ clock: sched.now, seats: 2, seed: 5, rules: { world: 'standard', worldSeed: 2 } });
  const [a, b] = link.pair();
  host.accept(a, { owner: true });
  const client = new ClientSession(b, { clock: sched.now, name: 'P' });
  let t = 0;
  const frame = () => { sched.runUntil(t); host.update(); sched.runUntil(t); client.update(); t += FRAME_MS; };
  const run = (ms) => { const end = t + ms; while (t < end) frame(); };
  return { sched, host, client, frame, run, now: () => t };
}

/** Knocks the client's player out: one life left and a rock put on his body. */
function knockOut(s) {
  const st = s.host.state, seat = s.client.seat, pl = st.players[seat];
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground');
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0]; rk.owner = 1 - seat; rk.releaseT = -10;
}

/**
 * After a restart: the client's time against the host's (worst, ms) and the drawn player's top
 * speed (u/s, over 0.25 s windows) during 4 s of walking.
 */
function measureAfterRestart(s) {
  const epoch = s.client._epoch;
  s.host.restart({ seed: 9 });
  let worstClock = 0;
  // The countdown (and the restart's first frames): the client's clock must agree at once.
  while (s.host.state.phase !== 'play') {
    s.frame();
    // (from when the client has heard of the new match: until then it rightly shows the old one)
    if (s.client._epoch !== epoch && s.client._have) worstClock = Math.max(worstClock, Math.abs(s.client.view.time - s.host.hostTime() / 1000) * 1000);
  }
  s.run(300);
  const seat = s.client.seat;
  const u0 = s.client.view.players[seat].u;
  s.client.walk([-u0[0] + 0.2, -u0[1] + 0.3, -u0[2]]);
  const samples = [];
  for (let i = 0; i < 240; i++) {
    s.frame();
    worstClock = Math.max(worstClock, Math.abs(s.client.view.time - s.host.hostTime() / 1000) * 1000);
    samples.push(s.client.view.players[seat].u.slice());
  }
  let top = 0;
  for (let i = 15; i < samples.length; i++) {
    const a = samples[i - 15], b = samples[i];
    const d = C.R * Math.acos(Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    top = Math.max(top, d / (15 * FRAME_MS / 1000));
  }
  return { worstClock, top };
}

for (const lag of [0, 80]) {
  test(`restart after being knocked out (${lag} ms lag): the client's clock follows the new match and the player walks at walking speed`, () => {
    const s = solo({ delay: lag, jitter: lag * 0.2 });
    s.run(300);
    s.host.start();
    s.run(5000);
    knockOut(s);
    s.run(1500);
    assert.equal(s.client.view.players[s.client.seat].alive, false, 'knocked out');
    const m = measureAfterRestart(s);
    console.log(`  restart at ${lag} ms: client clock off by at most ${m.worstClock.toFixed(1)} ms; drawn speed at most ${m.top.toFixed(2)} u/s (walking ${C.WALK_SPEED})`);
    assert.ok(m.worstClock < 40 + lag * 0.5, `client clock off by ${m.worstClock} ms`);
    assert.ok(m.top < C.WALK_SPEED * 1.2, `drawn speed ${m.top}`);
  });
}

test('restart twice in a row, during the countdown and after the match ended: the same', () => {
  const s = solo();
  s.run(300);
  s.host.start();
  s.run(500);
  s.host.restart({ seed: 2 }); // during the countdown
  s.run(200);
  let m = measureAfterRestart(s);
  assert.ok(m.worstClock < 40 && m.top < C.WALK_SPEED * 1.2, JSON.stringify(m));
  s.host.restart({ seed: 3 });
  s.frame();
  m = measureAfterRestart(s); // twice in a row
  assert.ok(m.worstClock < 40 && m.top < C.WALK_SPEED * 1.2, JSON.stringify(m));
  s.host.state.rules.roundWins = 1;
  const other = s.host.state.players[1 - s.client.seat];
  other.lives = 1;
  knockOutOther(s);
  s.run(1500);
  assert.equal(s.client.view.phase, 'matchEnd');
  m = measureAfterRestart(s);
  assert.ok(m.worstClock < 40 && m.top < C.WALK_SPEED * 1.2, JSON.stringify(m));
});

/** Knocks out the computer player (so the round, or the match, ends). */
function knockOutOther(s) {
  const st = s.host.state, seat = 1 - s.client.seat, pl = st.players[seat];
  const W = getWorld(st.rules.world, st.rules.worldSeed);
  pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground');
  const c = W.radius + pl.gh + C.BODY_CENTRE_HEIGHT;
  rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0]; rk.owner = s.client.seat; rk.releaseT = -10;
}

test('after a restart, a pong answered by the old match and a late snapshot of the old match are ignored', () => {
  const s = solo();
  s.run(300);
  s.host.start();
  s.run(8000);
  const oldTick = s.host.state.tick;
  const oldSnap = JSON.parse(JSON.stringify(snapshot(s.host.state)));
  s.host.restart({ seed: 4 });
  s.run(200);
  const c = s.client;
  const off = c.offset;
  // A pong to a ping sent before the restart, carrying the old match's time.
  c._onMessage({ t: 'pong', c: c._resetAt - 50, h: 8000, z: 0 });
  // A snapshot of the old match, arriving late.
  const base = c._base.tick;
  c._onMessage({ t: 'snap', k: oldTick, a: 0, at: -1, z: 0, s: oldSnap, n: s.host.matchNo - 1 });
  s.run(100);
  assert.ok(Math.abs(c.offset - off) < 5, `offset kept (${off} -> ${c.offset})`);
  assert.ok(c._base.tick >= base && c._base.tick < oldTick, `the old snapshot was not taken (${c._base.tick})`);
});
