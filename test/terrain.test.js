// Tests for the terrain module and walking: each feature's shape, cover and lava blocking, zones,
// straight-line checks, the nearest free point, the walking grid and paths, walking speeds on
// slopes, ice and dust, digging out a half-buried rock, and the client's prediction of its own
// player matching the host's walking. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, registerWorld, getWorld, height, zoneAt, blockedAt, lineClear, freePoint, findPath, icosphere, ZONE, slide, norm,
  createMatch, step, makeWalker, walkerFrom, walkBetween, snapshot, P_FIELDS, S_FIELDS, ticksFor, surfaceDist,
} from '../src/sim/index.js';

const Z = [0, 0, 1];
/** A point `d` units from unit u toward heading +x (or the given tangent). */
const away = (W, u, d, w = [1, 0, 0]) => slide(u, w, d / W.radius)[0];

registerWorld('t-shapes', {
  generate(g, w) {
    w.features.push({ type: 'peak', at: [0, 0, 1], radius: 3, height: 2 });
    w.features.push({ type: 'crater', at: [0, 0, -1], radius: 3, depth: 1.8, rim: 0.4 });
    w.features.push({ type: 'ridge', from: norm([1, 0.3, 0]), to: norm([1, -0.3, 0]), width: 1.5, height: 2.5 });
    w.features.push({ type: 'trench', from: norm([-1, 0.3, 0]), to: norm([-1, -0.3, 0]), width: 1.6, depth: 1.7 });
    w.cover.push({ type: 'boulder', at: [0, 1, 0], radius: 1, height: 1.8 });
    w.cover.push({ type: 'wall', from: norm([0.15, -1, 0]), to: norm([-0.15, -1, 0]), thickness: 0.5, height: 2.2 });
  },
});
registerWorld('t-zones', {
  radius: 12, g0: 5.5,
  generate(g, w) {
    w.zones.push({ type: 'lava', at: [0, 0, 1], radius: 4, wobble: 0 });
    w.zones.push({ type: 'ice', at: [0, 0, -1], radius: 9, wobble: 0 });
    w.zones.push({ type: 'dust', at: [1, 0, 0], radius: 4, wobble: 0 });
    w.zones.push({ type: 'ice', at: norm([1, 0, 0.2]), radius: 3, wobble: 0 }); // under the dust: dust wins
  },
});

test('feature shapes: peak top, crater floor and rim, ridge crest, trench floor, boulder and wall', () => {
  const W = getWorld('t-shapes', 1);
  assert.ok(Math.abs(height(W, Z) - 2) < 1e-9, 'peak top');
  assert.ok(Math.abs(height(W, away(W, Z, 3.01))) < 1e-6, 'peak foot');
  assert.ok(Math.abs(height(W, [0, 0, -1]) + 1.8) < 1e-9, 'crater floor');
  const rim = height(W, away(W, [0, 0, -1], 3 * (2 * Math.asin(Math.sin(3 / 20)) / (3 / 10)) - 0.001));
  assert.ok(rim > 0.35 && rim <= 0.4 + 1e-9, `crater rim ${rim}`);
  assert.ok(Math.abs(height(W, [1, 0, 0]) - 2.5) < 1e-6, 'ridge crest');
  assert.ok(Math.abs(height(W, [-1, 0, 0]) + 1.7) < 1e-6, 'trench floor');
  assert.ok(Math.abs(height(W, [0, 1, 0]) - 1.8) < 1e-9, 'boulder top');
  assert.ok(Math.abs(height(W, [0, -1, 0]) - 2.2) < 1e-6, 'wall top');
  assert.ok(blockedAt(W, [0, 1, 0]) && blockedAt(W, [0, -1, 0]), 'cover blocks walking');
  assert.ok(!blockedAt(W, away(W, [0, 1, 0], 1.1, [1, 0, 0])) && blockedAt(W, away(W, [0, 1, 0], 1.1, [1, 0, 0]), 0.3), 'margins grow cover');
  assert.ok(!blockedAt(W, Z) && !blockedAt(W, [1, 0, 0]), 'slopes never block');
  // Heights are clamped and change smoothly enough to walk over.
  let worst = 0;
  for (let i = 0; i < 4000; i++) {
    const a = 2 * Math.PI * i / 4000;
    const u = norm([Math.cos(a), Math.sin(a), 0.3 * Math.sin(3 * a)]);
    const h1 = height(W, u), h2 = height(W, slide(u, norm([-Math.sin(a), Math.cos(a), 0]), 0.002 / W.radius)[0]);
    worst = Math.max(worst, Math.abs(h2 - h1) / 0.002);
  }
  assert.ok(worst < 60, `steepest ${worst.toFixed(1)} per unit`);
});

test('zones: lava blocks, the strongest zone wins, lineClear and freePoint respect lava', () => {
  const W = getWorld('t-zones', 1);
  assert.equal(zoneAt(W, Z), ZONE.LAVA);
  assert.ok(blockedAt(W, Z), 'lava cannot be walked on');
  assert.equal(zoneAt(W, [0, 0, -1]), ZONE.ICE);
  assert.equal(zoneAt(W, [1, 0, 0]), ZONE.DUST, 'dust over ice');
  assert.equal(zoneAt(W, norm([0, 1, 0.1])), ZONE.NONE);
  const a = away(W, Z, -6), b = away(W, Z, 6);
  assert.ok(!lineClear(W, a, b), 'a line across the lava is not clear');
  assert.ok(lineClear(W, a, away(W, a, -2)), 'a line beside it is');
  const f = freePoint(W, Z);
  const d = surfaceDist(Z, f, W.radius);
  assert.ok(!blockedAt(W, f) && d > 3.9 && d < 4.2, `nearest free point ${d.toFixed(2)} units out`);
});

test('the walking grid: 642 points for a small world; paths go round cover and lava', () => {
  assert.equal(icosphere(3).n, 642);
  const W = getWorld('t-zones', 1);
  assert.ok(W.nav.mainSize >= 0.95 * W.nav.freeCount);
  const a = away(W, Z, -6), b = away(W, Z, 6);
  const path = findPath(W, a, b);
  assert.ok(path.length >= 2, 'not a straight line');
  let prev = a, len = 0;
  for (const p of path) { assert.ok(lineClear(W, prev, p), 'every leg is clear'); len += surfaceDist(prev, p, W.radius); prev = p; }
  assert.ok(len < 2 * Math.PI * 5.5, `a sensible length (${len.toFixed(1)})`);
  assert.equal(findPath(W, a, b), path, 'cached');
  const S = getWorld('t-shapes', 1);
  const p0 = away(S, [0, 1, 0], -3), p1 = away(S, [0, 1, 0], 3);
  for (const p of findPath(S, p0, p1)) assert.ok(!blockedAt(S, p));
});

/** A one-player match on a world, the player at unit u. */
function solo(world, u) {
  const st = createMatch({ seed: 1, seats: [{ kind: 'human' }, { kind: 'human' }], rules: { world, countdown: 0, rocksPerSeat: 1, startCarried: 0 } });
  const W = getWorld(world, 1);
  for (const pl of st.players) { pl.u = u.slice(); pl.gh = height(W, pl.u); }
  st.players[1].u = [-u[0], -u[1], -u[2]]; st.players[1].gh = height(W, st.players[1].u);
  for (const r of st.rocks) { r.mode = 'ground'; const g = W.radius + height(W, [0, 1, 0]); r.p = [0, g, 0]; r.buried = false; }
  return { st, W, pl: st.players[0] };
}

test('lava: a walker told to cross a lava sea goes round it and never steps in', () => {
  const W = getWorld('t-zones', 1);
  const { st, pl } = solo('t-zones', away(W, Z, -6.5));
  const target = away(W, Z, 6.5);
  step(st, [{ seat: 0, type: 'walk', target }]);
  let inLava = 0, n = 0;
  while (pl.target && n < ticksFor(30)) { step(st, null); n++; if (zoneAt(W, pl.u) === ZONE.LAVA || blockedAt(W, pl.u)) inLava++; }
  assert.equal(inLava, 0, 'never on lava');
  assert.ok(surfaceDist(pl.u, target, W.radius) < 0.05, `arrived (${surfaceDist(pl.u, target, W.radius).toFixed(2)} away after ${(n * C.DT).toFixed(1)} s)`);
  // A target inside the lava becomes the nearest free point.
  step(st, [{ seat: 0, type: 'walk', target: Z }]);
  assert.ok(!blockedAt(W, pl.target), 'target moved off the lava');
});

test('ice: after a stop a walker slides on; dust: slow walking and a 0.6 s dig', () => {
  const run = (world, u) => {
    const { st, pl, W } = solo(world, u);
    step(st, [{ seat: 0, type: 'walk', target: away(W, u, 9, [0, 1, 0]) }]);
    for (let i = 0; i < ticksFor(3); i++) step(st, null);
    const at = pl.u.slice();
    step(st, [{ seat: 0, type: 'stop' }]);
    for (let i = 0; i < ticksFor(3); i++) step(st, null);
    return { walked: surfaceDist(u, at, W.radius), slid: surfaceDist(at, pl.u, W.radius) };
  };
  const ice = run('t-zones', [0, 0, -1]);
  const plain = run('flat', [0, 0, -1]);
  assert.ok(plain.slid < 0.05, `no slide on plain ground (${plain.slid.toFixed(3)})`);
  assert.ok(ice.slid > 1, `slides on ice (${ice.slid.toFixed(2)})`);
  const dust = run('t-zones', [1, 0, 0]);
  assert.ok(dust.walked < 0.7 * plain.walked, `dust is slow (${dust.walked.toFixed(2)} vs ${plain.walked.toFixed(2)})`);
  // Digging: a rock on dust needs 0.6 s in reach.
  const { st, pl, W } = solo('t-zones', [1, 0, 0]);
  const rock = st.rocks[0];
  const g = W.radius + height(W, [1, 0, 0]);
  rock.p = [g, 0, 0]; rock.buried = zoneAt(W, [1, 0, 0]) === ZONE.DUST;
  assert.ok(rock.buried);
  let got = -1;
  for (let i = 0; i < ticksFor(1.5) && got < 0; i++) { for (const e of step(st, null)) if (e.type === 'pickup') got = i; }
  assert.ok(got >= 0, 'dug out');
  assert.ok(Math.abs((got + 1) * C.DT - C.DIG_TIME) < 0.02, `after ${((got + 1) * C.DT).toFixed(3)} s`);
  assert.equal(pl.carried, 1);
});

test("a client's prediction of its own walk matches the host (round a boulder, and sliding on ice)", () => {
  for (const [world, u0, t0] of [['t-shapes', away(getWorld('t-shapes', 1), [0, 1, 0], -3.5), away(getWorld('t-shapes', 1), [0, 1, 0], 3.5)],
    ['t-zones', [0, 0, -1], away(getWorld('t-zones', 1), [0, 0, -1], 6, [0, 1, 0])]]) {
    const { st, pl, W } = solo(world, u0);
    step(st, [{ seat: 0, type: 'walk', target: t0 }]);
    for (let i = 0; i < 90 || st.tick % C.REPLAN_EVERY !== 0; i++) step(st, null);
    // The client knows two snapshots 8 steps apart (the host sends them on every 8th step), then
    // replays 60 steps.
    const before = snapshot(st)[S_FIELDS.PLAYERS][0];
    for (let i = 0; i < 8; i++) step(st, null);
    const snap = snapshot(st)[S_FIELDS.PLAYERS][0];
    const U = P_FIELDS.U, T = P_FIELDS.T;
    const wk = makeWalker();
    walkerFrom(W, wk, snap.slice(U, U + 3), pl.target ? snap.slice(T, T + 3) : null, false, before.slice(U, U + 3), 8 * C.DT);
    walkBetween(W, wk, st.tick * C.DT, (st.tick + 60) * C.DT);
    for (let i = 0; i < 60; i++) step(st, null);
    const err = surfaceDist(wk.u, pl.u, W.radius);
    assert.ok(err < 0.1, `${world}: prediction off by ${err.toFixed(3)} units`);
  }
});
