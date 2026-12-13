// Tests for the moves of 0.0.07 in the simulation: the jump (its height on every world, a standing
// hop, the forward speed and its cap, landing on a slope, on cover and in lava, no second jump in
// the air, a throw from the top of a hop over a ridge, the predicted arc against the flown one), a
// ring-speed rock against a standing player and a hop timed right or 0.5 s off, and the catch (into
// the hand, dropped when both hands are full, a miss and its root, the lockout, the host's window
// timing, what cannot be caught, a caught heavy rock's knock-back). Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, createMatch, step, getWorld, registerWorld, height, blockedAt, onCover, zoneAt, ZONE, jumpVelocity, makeWalker,
  predictJump, spawnFlyingRock, KIND, ticksFor, norm, tangentOf, slide, AIR, predictPath, hopApexTime,
} from '../src/sim/index.js';

registerWorld('t-cover', { generate(g, w) { w.cover.push({ type: 'boulder', at: [1, 0, 0], radius: 1.4, height: 0.8 }); } });
registerWorld('t-lava', { generate(g, w) { w.zones.push({ type: 'lava', at: [1, 0, 0], radius: 2.5, wobble: 0, waves: [3, 0, 5, 0] }); } });
registerWorld('t-ridge', { generate(g, w) { w.features.push({ type: 'ridge', from: [1, -0.4, 0], to: [1, 0.4, 0], width: 0.5, height: 1.2 }); } });

/** A match on world `world` with human seats; play from the start. */
function match(world, n = 2, more = {}) {
  return createMatch({ seed: 3, seats: Array.from({ length: n }, () => ({ kind: 'human' })), rules: { countdown: 0, world, worldSeed: 1, specialRocks: false, ...more } });
}
const worldOf = (st) => getWorld(st.rules.world, st.rules.worldSeed);
/** Puts player i standing at unit u facing f (tangent), still. */
function stand(st, i, u, f = null) {
  const W = worldOf(st), pl = st.players[i];
  pl.u = norm(u); pl.gh = height(W, pl.u); pl.vel = [0, 0, 0]; pl.air = false; pl.target = null; pl.path = null;
  pl.facing = f ? tangentOf(pl.u, f) : tangentOf(pl.u, [0, 0, 1]);
  pl.invuln = 0; pl.jumpTick = -1e9;
  return pl;
}
/** u moved `d` units along tangent w. */
const along = (W, u, w, d) => slide(norm(u), tangentOf(norm(u), w), d / W.radius)[0];
/** Steps with commands for seat 0 on the first step; returns all events. */
function run(st, steps, cmds = null) {
  const evs = [];
  for (let i = 0; i < steps; i++) for (const e of step(st, i === 0 ? cmds : null)) evs.push(e);
  return evs;
}

test('jump: a standing hop rises 1.75 (within 5%) on standard, pebble and giant, and lands where it started', () => {
  for (const world of ['standard', 'pebble', 'giant']) {
    const st = match(world);
    const W = worldOf(st);
    const pl = stand(st, 0, st.players[0].u);
    const u0 = pl.u.slice();
    let top = 0, landed = false;
    step(st, [{ seat: 0, type: 'jump', charge: 0 }]);
    for (let i = 0; i < ticksFor(4) && !landed; i++) {
      top = Math.max(top, pl.gh - height(W, pl.u));
      for (const e of step(st, null)) if (e.type === 'jumpLand') landed = true;
    }
    const off = W.radius * Math.acos(Math.min(1, pl.u[0] * u0[0] + pl.u[1] * u0[1] + pl.u[2] * u0[2]));
    console.log(`  ${world}: apex ${top.toFixed(3)} (launch ${jumpVelocity(W, { u: u0, gh: height(W, u0), vel: [0, 0, 0], facing: pl.facing }, 0, [0, 0, 0]).map((x) => x.toFixed(2)).join(',')}), lands ${off.toExponential(1)} from the start`);
    assert.ok(landed && Math.abs(top - C.JUMP_APEX) <= 0.05 * C.JUMP_APEX, `${world} apex ${top}`);
    assert.ok(off < 1e-3, `${world} landed ${off} away`);
  }
});

test('jump: the forward speed is the walking velocity plus the charge along the heading; the whole is capped below 85% of ring speed', () => {
  const W = getWorld('giant', 1);
  const wk = makeWalker();
  wk.u = [0, 0, 1]; wk.gh = height(W, wk.u); wk.facing = [1, 0, 0];
  wk.vel = [0, 1, 0];
  const v = jumpVelocity(W, wk, 0.5, [0, 0, 0]);
  const fwd = Math.hypot(v[0], v[1]);
  // Walking 1 u/s along y, the heading is y: plus half of 4 along y.
  assert.ok(Math.abs(v[1] - 3) < 1e-9 && Math.abs(v[0]) < 1e-9, `forward ${v}`);
  wk.vel = [0, 0, 0];
  const s = jumpVelocity(W, wk, 1, [0, 0, 0]);
  assert.ok(Math.abs(s[0] - C.JUMP_CHARGE_SPEED) < 1e-9 && Math.abs(s[1]) < 1e-9, 'standing: the charge along the facing');
  const Ws = getWorld('standard', 1);
  wk.u = [0, 0, 1]; wk.gh = height(Ws, wk.u); wk.vel = [3, 0, 0];
  const c = jumpVelocity(Ws, wk, 1, [0, 0, 0]);
  const total = Math.hypot(c[0], c[1], c[2]);
  console.log(`  standard: walking 3 + full charge 4 -> forward ${Math.hypot(c[0], c[1]).toFixed(2)}, whole ${total.toFixed(2)} (cap ${(C.JUMP_MAX_RING * Ws.ring).toFixed(2)}); giant forward ${fwd.toFixed(2)}`);
  assert.ok(Math.abs(total - C.JUMP_MAX_RING * Ws.ring) < 1e-9, `capped: ${total}`);
});

test('jump: landing on a slope stands on the ground; on cover slides to free ground; in lava costs a life and puts him on free ground, unhittable (Respawn: a hit on himself)', () => {
  // A slope: a forward jump on standard lands with the feet on the ground.
  let st = match('standard');
  let W = worldOf(st);
  let pl = stand(st, 0, st.players[0].u);
  run(st, ticksFor(3), [{ seat: 0, type: 'jump', charge: 1 }]);
  assert.equal(pl.air, false);
  assert.ok(Math.abs(pl.gh - height(W, pl.u)) < 1e-9, 'feet on the ground');
  // Cover: a boulder in the way.
  st = match('t-cover');
  W = worldOf(st);
  const start = along(W, [1, 0, 0], [0, 1, 0], 3.2);
  pl = stand(st, 0, start, tangentOf(start, [1, 0, 0]));
  const evs = run(st, ticksFor(3), [{ seat: 0, type: 'jump', charge: 0.7 }]);
  assert.ok(evs.some((e) => e.type === 'jumpLand'), 'landed');
  assert.ok(!onCover(W, pl.u) && !blockedAt(W, pl.u, 0), 'off the boulder');
  // Lava, Last One Standing.
  st = match('t-lava');
  W = worldOf(st);
  const edge = along(W, [1, 0, 0], [0, 1, 0], 2.8);
  pl = stand(st, 0, edge, tangentOf(edge, [1, 0, 0]));
  const lives = pl.lives;
  const e2 = run(st, ticksFor(3), [{ seat: 0, type: 'jump', charge: 0.3 }]);
  const hit = e2.find((e) => e.type === 'hit');
  assert.ok(hit && hit.cause === 'lava' && hit.by === 0, 'a lava hit on himself');
  assert.equal(pl.lives, lives - 1);
  assert.ok(pl.alive && zoneAt(W, pl.u) !== ZONE.LAVA && !blockedAt(W, pl.u, 0), 'on free ground');
  assert.ok(pl.invuln > 0, 'unhittable for a moment');
  // Lava in Respawn: -1 for himself, and he is gone for a moment.
  st = match('t-lava', 2, { mode: 'respawn' });
  pl = stand(st, 0, edge, tangentOf(edge, [1, 0, 0]));
  run(st, ticksFor(3), [{ seat: 0, type: 'jump', charge: 0.3 }]);
  assert.equal(st.players[0].score, -1);
  assert.ok(!st.players[0].alive || st.players[0].respawnT >= 0, 'taken out');
});

test('jump: no second jump in the air; a throw from the top of a hop clears a ridge the same throw from the ground hits', () => {
  let st = match('standard');
  let pl = stand(st, 0, st.players[0].u);
  step(st, [{ seat: 0, type: 'jump', charge: 0 }]);
  run(st, 20);
  const evs = run(st, 2, [{ seat: 0, type: 'jump', charge: 1 }]);
  assert.ok(pl.air && !evs.some((e) => e.type === 'jump'), 'no second jump in the air');
  // The ridge: 1.2 high, 1.5 units away; a slow throw from the hand (1.2) hits it, from the top of a
  // hop (hand at 1.2 + 1.75) it passes over.
  const throwOver = (fromTop) => {
    st = match('t-ridge');
    const W = worldOf(st);
    const u = along(W, [1, 0, 0], [0, 0, -1], 1.6);
    pl = stand(st, 0, u, tangentOf(u, [1, 0, 0]));
    const rock = st.rocks.find((r) => r.mode === 'ground' || r.mode === 'held');
    rock.mode = 'held'; rock.holder = 0; pl.carried = 1; pl.hand = [rock.id];
    if (fromTop) {
      step(st, [{ seat: 0, type: 'jump', charge: 0 }]);
      run(st, ticksFor(hopApexTime(W)) - 1);
    }
    const dir = tangentOf(pl.u, [1, 0, 0]);
    const evs2 = run(st, ticksFor(3), [{ seat: 0, type: 'throw', dir, power: 3.2, seq: 1 }]);
    const land = evs2.find((e) => e.type === 'landed' && e.rock === rock.id);
    // Beyond the ridge: past the arc x = 1 (y-z plane at the ridge).
    return land ? norm(land.at)[2] : NaN;
  };
  const zGround = throwOver(false), zTop = throwOver(true);
  console.log(`  ridge: from the ground the rock lands at z ${zGround.toFixed(3)} (ridge at 0), from the top of a hop at z ${zTop.toFixed(3)}`);
  assert.ok(zGround < 0.03 && zTop > 0.05, 'over the ridge only from the top of the hop');
});

test('jump: the predicted arc is the flown one', () => {
  const st = match('standard');
  const W = worldOf(st);
  const pl = stand(st, 0, st.players[0].u);
  pl.vel = tangentOf(pl.u, [0.3, 1, 0.2]).map((x) => x * 3);
  const out = new Float32Array(3 * 2000), land = [0, 0, 0], res = { count: 0, code: 0, time: 0 };
  predictJump(W, pl, 0.8, makeWalker(), out, land, res, 1);
  step(st, [{ seat: 0, type: 'jump', charge: 0.8 }]);
  let worst = 0, i = 1;
  while (pl.air && i < res.count) {
    const r = W.radius + pl.gh;
    worst = Math.max(worst, Math.hypot(out[i * 3] - pl.u[0] * r, out[i * 3 + 1] - pl.u[1] * r, out[i * 3 + 2] - pl.u[2] * r));
    step(st, null);
    i++;
  }
  const off = Math.hypot(land[0] - pl.u[0], land[1] - pl.u[1], land[2] - pl.u[2]);
  console.log(`  predicted arc vs flown: worst ${worst.toExponential(2)} units over ${i} steps; landing ${off.toExponential(1)}`);
  assert.ok(worst < 1e-4 && off < 1e-9);
});

/**
 * A ring-speed rock at hand height coming at a player standing at `u` along the great circle
 * through him, arriving `T` s later. Returns the rock.
 */
function ringShotAt(st, u, T, owner = 1) {
  const W = worldOf(st);
  const r0 = W.radius + height(W, u) + C.HAND_HEIGHT;
  const v = Math.sqrt(W.mu / r0);
  const w = tangentOf(u, [0, 1, 0]);
  const ang = v * T / r0;
  const p = [u[0] * Math.cos(ang) - w[0] * Math.sin(ang), u[1] * Math.cos(ang) - w[1] * Math.sin(ang), u[2] * Math.cos(ang) - w[2] * Math.sin(ang)];
  const pw = [w[0] * Math.cos(ang) + u[0] * Math.sin(ang), w[1] * Math.cos(ang) + u[1] * Math.sin(ang), w[2] * Math.cos(ang) + u[2] * Math.sin(ang)];
  const rock = spawnFlyingRock(st, p.map((x) => x * r0), pw.map((x) => x * v), owner);
  rock.releaseT = -10;
  return rock;
}

test('a ring-speed rock: hits a player who stands; passes under one who hops at the right moment; hits him if the hop is 0.5 s early or late', () => {
  const outcome = (hopAt) => {
    const st = match('flat');
    const W = worldOf(st);
    const pl = stand(st, 0, [0, 0, 1], [1, 0, 0]);
    stand(st, 1, [0, 0, -1]);
    const T = 2;
    ringShotAt(st, pl.u, T);
    const apexT = hopApexTime(W);
    let hit = false;
    for (let i = 0; i < ticksFor(T + 0.5); i++) {
      const cmd = hopAt !== null && i === ticksFor(T - apexT + hopAt) ? [{ seat: 0, type: 'jump', charge: 0 }] : null;
      for (const e of step(st, cmd)) if (e.type === 'hit' && e.seat === 0) hit = true;
    }
    return hit;
  };
  assert.equal(outcome(null), true, 'standing: hit');
  assert.equal(outcome(0), false, 'a hop timed right: it passes under');
  assert.equal(outcome(-0.5), true, 'half a second early: hit');
  assert.equal(outcome(0.5), true, 'half a second late: hit');
});

/** A rock put on course to hit seat 0's body in `T` s from straight above-ahead (thrown by seat 1). */
function rockAt(st, T, kind = KIND.PLAIN, owner = 1) {
  return ringShotAt(st, st.players[0].u, T, owner).kind = kind, st.rocks[st.rocks.length - 1];
}

test('catch: a rock arriving in the window goes into the hand, no life lost, nobody scores; both hands full, it drops at the feet', () => {
  for (const full of [false, true]) {
    const st = match('flat', 2, { mode: 'respawn' });
    const pl = stand(st, 0, [0, 0, 1], [1, 0, 0]);
    stand(st, 1, [0, 0, -1]);
    const carried0 = pl.carried;
    if (full) { for (const r of st.rocks) if (r.mode === 'ground' && pl.carried < 2) { r.mode = 'held'; r.holder = 0; pl.carried++; pl.hand.push(r.id); } }
    const rock = rockAt(st, 1);
    run(st, ticksFor(1) - ticksFor(0.12));
    const evs = run(st, ticksFor(0.6), [{ seat: 0, type: 'catch', at: st.tick }]);
    const c = evs.find((e) => e.type === 'caught');
    assert.ok(c && c.seat === 0 && !evs.some((e) => e.type === 'hit'), 'caught, not hit');
    assert.ok(pl.alive && st.players[1].score === 0 && st.players[1].hits === 0, 'no score');
    if (full) { assert.equal(rock.mode, 'ground'); assert.ok(c.drop); } else { assert.equal(rock.mode, 'held'); assert.equal(pl.carried, carried0 + 1); assert.equal(pl.hand[pl.hand.length - 1], rock.id); }
    assert.ok(st.t >= pl.rootUntil, 'no root after a catch');
  }
});

test('catch: just outside the window it hits, and the window that caught nothing roots him for 0.8 s; then the 1.2 s lockout', () => {
  const st = match('flat');
  const pl = stand(st, 0, [0, 0, 1], [1, 0, 0]);
  stand(st, 1, [0, 0, -1]);
  rockAt(st, 1);
  const lives = pl.lives;
  // The window closes 0.06 s before the rock hits (it hits HIT_RADIUS before reaching the centre).
  const hitT = 1 - C.HIT_RADIUS / Math.sqrt(worldOf(st).mu / (worldOf(st).radius + C.HAND_HEIGHT));
  run(st, ticksFor(hitT - C.CATCH_WINDOW - 0.06));
  const t0 = st.t;
  const evs = run(st, ticksFor(0.5), [{ seat: 0, type: 'catch', at: st.tick }]);
  assert.ok(evs.some((e) => e.type === 'catchMiss') && evs.some((e) => e.type === 'hit' && e.seat === 0));
  assert.equal(pl.lives, lives - 1);
  assert.ok(Math.abs(pl.rootUntil - (t0 + C.CATCH_WINDOW + C.CATCH_ROOT)) < 2 * C.DT, `rooted until ${pl.rootUntil}`);
  // Rooted: a walk is ignored.
  pl.invuln = 0;
  step(st, [{ seat: 0, type: 'walk', target: [0, 1, 0] }]);
  assert.equal(pl.target, null, 'no walking while rooted');
  // The lockout: a press 1.0 s after the first is refused; at 1.25 s it opens.
  while (st.t < t0 + 1.0) step(st, null);
  let e2 = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick }]);
  assert.ok(!e2.some((e) => e.type === 'catchOpen'), 'locked out at 1.0 s');
  while (st.t < t0 + 1.25) step(st, null);
  e2 = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick }]);
  assert.ok(e2.some((e) => e.type === 'catchOpen'), 'open again at 1.25 s');
  // A walk works again after the root.
  step(st, [{ seat: 0, type: 'walk', target: [0, 1, 0] }]);
  assert.ok(pl.target, 'walking again');
});

test('catch: the host accepts a window that started up to 150 ms in its past; refuses one in its future, or overlapping the last', () => {
  const st = match('flat');
  const pl = stand(st, 0, [0, 0, 1]);
  run(st, 200);
  let evs = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick - ticksFor(0.15) }]);
  const open = evs.find((e) => e.type === 'catchOpen');
  assert.ok(open && open.from === st.tick - 1 - ticksFor(0.15), 'started 150 ms ago');
  assert.ok(Math.abs(pl.catchFrom - (st.tick - 1 - ticksFor(0.15)) * C.DT) < 1e-9);
  // Overlapping: a second press inside the open window.
  evs = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick }]);
  assert.ok(!evs.some((e) => e.type === 'catchOpen'), 'an overlapping window is refused');
  run(st, ticksFor(1.5));
  // The future: 100 ms ahead.
  evs = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick + ticksFor(0.1) }]);
  assert.ok(!evs.some((e) => e.type === 'catchOpen'), 'a window in the future is refused');
  // Older than 150 ms: it starts 150 ms ago.
  evs = run(st, 1, [{ seat: 0, type: 'catch', at: st.tick - ticksFor(0.5) }]);
  const o2 = evs.find((e) => e.type === 'catchOpen');
  assert.ok(o2 && o2.from === st.tick - 1 - ticksFor(0.15), 'an older start counts as 150 ms ago');
});

test('catch: an armed mine and its blast cannot be caught; a caught heavy rock knocks back, no life lost', () => {
  const st = match('flat', 2, { specialRocks: true });
  const pl = stand(st, 0, [0, 0, 1], [1, 0, 0]);
  stand(st, 1, [0, 0, -1]);
  const W = worldOf(st);
  // An armed mine of seat 1's beside him; he opens a window and steps on it.
  const mine = st.rocks.find((r) => r.kind === KIND.MINE) || st.rocks[0];
  mine.kind = KIND.MINE; mine.mode = 'mine'; mine.owner = 1; mine.armed = true; mine.timer = 2;
  const mu = along(W, pl.u, [1, 0, 0], 2.2);
  mine.p = mu.map((x) => x * W.radius);
  const lives = pl.lives;
  step(st, [{ seat: 0, type: 'catch', at: st.tick }]);
  stand(st, 0, along(W, pl.u, [1, 0, 0], 1.0), [1, 0, 0]);
  pl.catchOpen = true; pl.catchFrom = st.t; pl.catchTo = st.t + C.CATCH_WINDOW;
  const evs = run(st, 3);
  assert.ok(evs.some((e) => e.type === 'blast') && evs.some((e) => e.type === 'hit' && e.seat === 0 && e.cause === 'mine'), 'the blast hits through the window');
  assert.equal(pl.lives, lives - 1);
  // A heavy rock caught: knocked back, no life lost.
  const st2 = match('flat');
  const p2 = stand(st2, 0, [0, 0, 1], [1, 0, 0]);
  stand(st2, 1, [0, 0, -1]);
  rockAt(st2, 1, KIND.HEAVY);
  run(st2, ticksFor(0.88));
  const l2 = p2.lives;
  const e2 = run(st2, ticksFor(0.4), [{ seat: 0, type: 'catch', at: st2.tick }]);
  assert.ok(e2.some((e) => e.type === 'caught') && e2.some((e) => e.type === 'knock'), 'caught and knocked back');
  assert.equal(p2.lives, l2, 'no life lost');
  assert.ok(p2.air && p2.knocked, 'in the air, knocked back');
});

test('throws are kind-aware in the predictor: a heavy rock\'s preview lands where the sim puts it', () => {
  const st = match('standard', 2, { specialRocks: true });
  const W = worldOf(st);
  const pl = stand(st, 0, st.players[0].u, [1, 0, 0]);
  const rock = st.rocks.find((r) => r.mode === 'ground');
  rock.kind = KIND.HEAVY; rock.mode = 'held'; rock.holder = 0; pl.carried = 1; pl.hand = [rock.id];
  const dir = pl.facing.slice();
  const r0 = W.radius + pl.gh + C.HAND_HEIGHT;
  const res = predictPath(W, pl.u.map((x) => x * r0), dir.map((x) => x * 6 * 0.8), { duration: 6, t0: st.t + C.DT * 0 });
  const evs = run(st, ticksFor(6), [{ seat: 0, type: 'throw', dir, power: 6, seq: 1 }]);
  const land = evs.find((e) => e.type === 'landed' && e.rock === rock.id);
  assert.ok(land && res.landPoint, 'landed');
  const off = Math.hypot(...land.at.map((x, k) => x - res.landPoint[k]));
  assert.ok(off < 0.05, `preview off by ${off}`);
  void AIR;
});
