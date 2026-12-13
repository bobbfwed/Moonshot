// Tests for the worlds: every preset is made the same way from its id and seed, keeps its heights
// in range and smooth, spawns nobody (and no rock) on blocked ground, lets every spawn reach every
// other, and keeps ring shots possible. Then the terrain at work in flight: ridges stop ring
// shots and passes let them through, craters and trenches shelter, high ground throws further,
// lava eats rocks, the moon bends and eats them, the predictor and the client agree with the
// host, the gauge's speeds match the physics, and all-bot matches run to a winner on every
// world. Prints the timings. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, WORLD_IDS, WORLD_DEFS, WORLD_INFO, createWorld, getWorld, registerWorld, height, blockedAt, zoneAt, findPath, lineClear,
  createMatch, step, spawnFlyingRock, predictPath, launchState, countRocks, hasNaN, snapshot, applySnapshot, createView,
  advanceRocks, moonAt, norm, cross, slide, surfaceDist, anyPerp, ZONE, FK, ticksFor, rockStep,
} from '../src/sim/index.js';

const bots = (n) => Array.from({ length: n }, () => ({ kind: 'bot' }));
const unitDirs = (u, n) => {
  const a = anyPerp(u), b = cross(u, a);
  return Array.from({ length: n }, (_, i) => {
    const th = 2 * Math.PI * i / n;
    return norm([a[0] * Math.cos(th) + b[0] * Math.sin(th), a[1] * Math.cos(th) + b[1] * Math.sin(th), a[2] * Math.cos(th) + b[2] * Math.sin(th)]);
  });
};
/** True if a ring-speed throw from a player standing at u along dir is still flying after one lap. */
function ringLap(W, u, dir, t0 = 0) {
  const ls = launchState(W, u, dir, W.ring);
  const res = predictPath(W, ls.p, ls.v, { duration: W.period * 1.02, sampleEvery: 1e6, t0 });
  return res.endTime >= W.period * 1.02 - 1e-6 && res.outcome !== 'land' && res.lost === '';
}

test('createWorld is deterministic by id and seed, and the seed varies it', () => {
  for (const id of WORLD_IDS) {
    const a = createWorld(id, 5), b = createWorld(id, 5), c = createWorld(id, 6);
    const desc = (w) => JSON.stringify([w.radius, w.g0, w.features, w.cover, w.zones, w.moon]);
    assert.equal(desc(a), desc(b), `${id}: same seed, same world`);
    assert.notEqual(desc(a), desc(c), `${id}: another seed, another world`);
    for (let i = 0; i < 50; i++) {
      const u = norm([Math.sin(i * 1.3), Math.cos(i * 2.1), Math.sin(i * 0.7 + 1)]);
      assert.equal(height(a, u), height(b, u));
    }
  }
  assert.deepEqual(WORLD_INFO.map((w) => w.id), ['standard', 'pebble', 'giant', 'rift', 'cinder', 'frost', 'twin']);
});

test('every preset, seeds 1-20: heights in range and smooth, spawns and rocks on free ground, spawns reach each other, ring shots possible', () => {
  const times = [];
  for (const id of WORLD_IDS) {
    for (let seed = 1; seed <= 20; seed++) {
      const t0 = performance.now();
      const W = createWorld(id, seed);
      times.push(performance.now() - t0);
      assert.equal(W.problem, '', `${id}/${seed}: ${W.problem}`);
      // Heights: in range, and small steps change them by small amounts.
      let worst = 0;
      for (let i = 0; i < 300; i++) {
        const u = norm([Math.sin(i * 12.9898 + seed), Math.sin(i * 78.233 + seed * 3), Math.sin(i * 37.719 + seed * 7)]);
        const h = height(W, u);
        assert.ok(h >= -2.5 && h <= 5, `${id}/${seed}: height ${h}`);
        const v = slide(u, anyPerp(u), 0.002 / W.radius)[0];
        worst = Math.max(worst, Math.abs(height(W, v) - h) / 0.002);
      }
      assert.ok(worst < 60, `${id}/${seed}: steepest ${worst.toFixed(1)} per unit`);
      // A match with the most players the world suits.
      const n = WORLD_DEFS[id].players[1];
      const st = createMatch({ seed: seed * 31, seats: bots(n), rules: { world: id, worldSeed: seed } });
      const spawns = st.players.map((p) => p.u);
      for (const u of spawns) assert.ok(!blockedAt(W, u), `${id}/${seed}: spawn on blocked ground`);
      for (const r of st.rocks) {
        if (r.mode !== 'ground') continue;
        assert.ok(!blockedAt(W, norm(r.p)), `${id}/${seed}: a rock on blocked ground`);
      }
      // Every spawn reaches every other: each leg of the path can be walked.
      for (let i = 0; i < spawns.length; i++) {
        for (let j = i + 1; j < spawns.length; j++) {
          let prev = spawns[i];
          for (const p of findPath(W, spawns[i], spawns[j])) {
            assert.ok(lineClear(W, prev, p), `${id}/${seed}: spawn ${i} cannot reach spawn ${j}`);
            prev = p;
          }
        }
      }
      // Rings: from some spawn, at least 3 of 36 directions give a ring-speed throw that laps.
      let bestOk = 0;
      for (const u of spawns) {
        let ok = 0;
        for (const d of unitDirs(u, 36)) { if (ringLap(W, u, d)) ok++; if (ok >= 3) break; }
        bestOk = Math.max(bestOk, ok);
        if (bestOk >= 3) break;
      }
      assert.ok(bestOk >= 3, `${id}/${seed}: only ${bestOk} ring directions`);
    }
  }
  times.sort((a, b) => a - b);
  console.log(`  world creation: median ${times[times.length >> 1].toFixed(1)} ms, 90th percentile ${times[Math.floor(times.length * 0.9)].toFixed(1)} ms, worst ${times[times.length - 1].toFixed(1)} ms (${times.length} worlds)`);
});

test('giant: a ring shot across a ridge lands on it (the predictor agrees with the sim to the bit); through a pass it laps', () => {
  const W = getWorld('giant', 4);
  const ridge = W.terrain.feats.find((f) => f.k === FK.RIDGE && f.h > 2.6);
  // Stand 5 units off the middle of the ridge, on its plane's side, and throw across it.
  const mid = norm([ridge.ax * Math.cos(ridge.L / 2) + ridge.ex * Math.sin(ridge.L / 2), ridge.ay * Math.cos(ridge.L / 2) + ridge.ey * Math.sin(ridge.L / 2), ridge.az * Math.cos(ridge.L / 2) + ridge.ez * Math.sin(ridge.L / 2)]);
  const nrm = [ridge.nx, ridge.ny, ridge.nz];
  let u = slide(mid, nrm, 5 / W.radius)[0];
  if (blockedAt(W, u)) u = slide(mid, nrm, -5 / W.radius)[0];
  const dir = norm(cross(cross(u, mid), u));
  const st = createMatch({ seed: 1, seats: [], rules: { world: 'giant', worldSeed: 4, countdown: 0, roundTime: 1e9 } });
  const ls = launchState(W, u, dir, W.ring);
  const pred = predictPath(W, ls.p, ls.v, { t0: st.t });
  const rock = spawnFlyingRock(st, ls.p, ls.v);
  while (rock.mode === 'flying') step(st, null);
  assert.equal(pred.outcome, 'land');
  const at = norm(pred.landPoint);
  assert.ok(height(W, at) > 0.8, `landed on the ridge's flank, where it rises above a ring's path (height ${height(W, at).toFixed(2)})`);
  assert.ok(surfaceDist(at, mid, W.radius) < 4, 'near where it crossed');
  // The sim puts the rock down at the same point (on free ground at the ridge, which is not cover).
  assert.ok(Math.hypot(rock.p[0] - pred.landPoint[0], rock.p[1] - pred.landPoint[1], rock.p[2] - pred.landPoint[2]) < 1e-9, 'sim and predictor agree');
  // Through a pass: a world with one range and nothing else; aimed through the gap, it laps.
  registerWorld('t-range', {
    radius: 16, g0: 5,
    generate(g, w) {
      w.features.push({ type: 'ridge', from: norm([1, -0.8, 0]), to: norm([1, -0.25, 0]), width: 2.4, height: 3.5 });
      w.features.push({ type: 'ridge', from: norm([1, 0.25, 0]), to: norm([1, 0.8, 0]), width: 2.4, height: 3.5 });
    },
  });
  const T = getWorld('t-range', 1);
  const start = norm([0.9, 0, -0.45]);
  assert.ok(ringLap(T, start, [0, 0, 1]) || ringLap(T, start, norm(cross(cross(start, [1, 0, 0]), start))), 'through the pass, a full lap');
  const blocked = norm([0.9, 0.5, -0.45]);
  assert.ok(!ringLap(T, blocked, norm(cross(cross(blocked, norm([1, 0.5, 0])), blocked))), 'across the ridge, stopped');
});

registerWorld('t-shelter', {
  generate(g, w) {
    w.features.push({ type: 'crater', at: [0, 0, 1], radius: 3, depth: 1.8, rim: 0.3 });
    w.features.push({ type: 'trench', from: norm([-0.3, 1, 0]), to: norm([0.3, 1, 0]), width: 1.7, depth: 1.8 });
    w.features.push({ type: 'peak', at: [0, -1, 0], radius: 4, height: 3 });
  },
});

test('shelter: a ring over a crater or trench misses a player standing in it, and hits one on the plain', () => {
  const W = getWorld('t-shelter', 1);
  /** A 2-seat match, seat 0 at `u`, seat 1 far away; a ring thrown along the great circle through `u`. */
  const ringOver = (u, from) => {
    const st = createMatch({ seed: 1, seats: [{ kind: 'human' }, { kind: 'human' }], rules: { world: 't-shelter', countdown: 0, rocksPerSeat: 1, startCarried: 0 } });
    st.players[0].u = u.slice(); st.players[0].gh = height(W, u);
    st.players[1].u = norm(cross(u, from)); st.players[1].gh = height(W, st.players[1].u);
    const dir = norm(cross(cross(from, u), from));
    const ls = launchState(W, from, dir, W.ring);
    spawnFlyingRock(st, ls.p, ls.v);
    for (let i = 0; i < ticksFor(W.period * 0.6); i++) step(st, null);
    return st.players[0].lives < 3;
  };
  assert.equal(ringOver([0, 0, 1], [1, 0, 0]), false, 'in the crater: missed');
  assert.equal(ringOver([0, 1, 0], [0, 0, -1]), false, 'in the trench: missed');
  assert.equal(ringOver(norm([1, 1, -1]), norm([1, -1, 0])), true, 'on the plain: hit');
});

test('high ground: the same throw from a peak lands further than from the plain', () => {
  const W = getWorld('t-shelter', 1);
  const range = (u, dir) => {
    const ls = launchState(W, u, dir, W.ring * 0.75);
    return surfaceDist(u, norm(predictPath(W, ls.p, ls.v).landPoint), W.radius);
  };
  const peak = range([0, -1, 0], [1, 0, 0]);
  const plain = range(norm([1, 1, -1]), norm([1, -1, 0]));
  assert.ok(peak > plain + 1, `peak ${peak.toFixed(2)} vs plain ${plain.toFixed(2)}`);
});

registerWorld('t-lava', { generate(g, w) { w.zones.push({ type: 'lava', at: [0, 0, 1], radius: 4, wobble: 0.1 }); } });

test('lava: a rock that lands in it is lost and comes back as a meteor on free ground; 6 rocks per seat throughout', () => {
  const st = createMatch({ seed: 2, seats: bots(2), rules: { world: 't-lava', countdown: 0 } });
  const W = getWorld('t-lava', 1);
  const rock = st.rocks.find((r) => r.mode === 'ground');
  rock.mode = 'flying'; rock.p = [0, 0, W.radius + 3]; rock.v = [0.3, 0, 0];
  let warned = false, landed = null, worst = 0;
  for (let i = 0; i < ticksFor(12) && !landed; i++) {
    for (const e of step(st, null)) {
      if (e.type === 'meteorWarn' && e.rock === rock.id) warned = true;
      if (e.type === 'meteorLand' && e.rock === rock.id) landed = e.at;
    }
    const c = countRocks(st);
    worst = Math.max(worst, Math.abs(c.ground + c.held + c.flying + c.incoming - 12));
  }
  assert.ok(warned, 'lost in the lava');
  assert.ok(landed, 'came back as a meteor');
  assert.ok(!blockedAt(W, norm(landed)) && zoneAt(W, norm(landed)) !== ZONE.LAVA, 'on free ground');
  assert.equal(worst, 0, 'rocks conserved');
  assert.equal(st.rocks.length, 12);
});

test('moon: it bends a passing rock, swallows one that hits it, the predictor agrees with the sim, and a client view tracks the host', () => {
  const W = getWorld('twin', 3);
  assert.ok(W.moon && Math.abs(W.moon.period - 2 * Math.PI * Math.sqrt(24 ** 3 / W.mu)) < 1e-9);
  const noMoon = { ...W, moon: null };
  const m0 = moonAt(W, 0, [0, 0, 0]);
  const out = norm(m0);
  // A rock 4 units outside the moon, moving with it.
  const mv = moonAt(W, 0.001, [0, 0, 0]).map((x, i) => (x - m0[i]) / 0.001);
  const p = m0.map((x, i) => x + out[i] * 4), v = mv.slice();
  const a = { p: p.slice(), v: v.slice() }, b = { p: p.slice(), v: v.slice() };
  for (let i = 0; i < ticksFor(2); i++) { rockStep(a.p, a.v, C.DT, W, i * C.DT); rockStep(b.p, b.v, C.DT, noMoon, i * C.DT); }
  const bend = Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
  assert.ok(bend > 0.3, `deflected by ${bend.toFixed(2)} units`);
  // Straight into it: lost, then a meteor.
  const st = createMatch({ seed: 3, seats: bots(2), rules: { world: 'twin', worldSeed: 3, countdown: 0 } });
  const t0 = st.t;
  const mt = moonAt(W, t0, [0, 0, 0]);
  const hitter = st.rocks.find((r) => r.mode === 'ground');
  hitter.mode = 'flying';
  hitter.p = mt.map((x, i) => x + norm(mt)[i] * 5);
  hitter.v = mv.map((x, i) => x - norm(mt)[i] * 12);
  let lost = false, back = false;
  for (let i = 0; i < ticksFor(10) && !back; i++) {
    for (const e of step(st, null)) {
      if (e.type === 'meteorWarn' && e.rock === hitter.id) lost = true;
      if (e.type === 'meteorLand' && e.rock === hitter.id) back = true;
    }
  }
  assert.ok(lost && back, 'hit the moon, came back as a meteor');
  // Predictor and sim agree with the moon pulling: a long ellipse, step for step.
  const s2 = createMatch({ seed: 4, seats: [], rules: { world: 'twin', worldSeed: 3, countdown: 0, roundTime: 1e9 } });
  for (let i = 0; i < 300; i++) step(s2, null);
  const u = norm([0.3, 0.5, 0.8]);
  const ls = launchState(W, u, anyPerp(u), W.ring * 1.25);
  const pts = [];
  predictPath(W, ls.p, ls.v, { t0: s2.t, duration: 6, onStep: (q) => { pts.push(q.slice()); return false; } });
  const r = spawnFlyingRock(s2, ls.p, ls.v);
  let diff = 0;
  for (let i = 0; i < pts.length && r.mode === 'flying'; i++) { step(s2, null); if (r.mode === 'flying') diff = Math.max(diff, Math.hypot(r.p[0] - pts[i][0], r.p[1] - pts[i][1], r.p[2] - pts[i][2])); }
  assert.ok(diff < 1e-9, `predictor vs sim ${diff}`);
  // A client view carried forward with advanceRocks for 2 s tracks the host within 0.03.
  const s3 = createMatch({ seed: 5, seats: bots(4), rules: { world: 'twin', worldSeed: 3, countdown: 0, lives: 9 } });
  for (let i = 0; i < 120 * 60; i++) { step(s3, null); if (i > 600 && s3.rocks.filter((k) => k.mode === 'flying').length >= 3) break; }
  const view = applySnapshot(createView(), JSON.parse(JSON.stringify(snapshot(s3))), W);
  const hist = [s3.rocks.map((k) => (k.mode === 'flying' ? k.p.slice() : null))];
  for (let i = 0; i < 260; i++) { step(s3, null); hist.push(s3.rocks.map((k) => (k.mode === 'flying' ? k.p.slice() : null))); }
  let t = 0, worst = 0, n = 0;
  while (t < 2) {
    const dt = 0.013 + 0.004 * Math.sin(t * 50);
    advanceRocks(view, dt, W);
    t += dt;
    const f = t / C.DT, k = Math.floor(f), w = f - k;
    for (let id = 0; id < view.rocks.length; id++) {
      const h0 = hist[k][id], h1 = hist[k + 1][id];
      if (!h0 || !h1 || view.rocks[id].mode !== 'flying') continue;
      const q = view.rocks[id].p;
      worst = Math.max(worst, Math.hypot(q[0] - (h0[0] + (h1[0] - h0[0]) * w), q[1] - (h0[1] + (h1[1] - h0[1]) * w), q[2] - (h0[2] + (h1[2] - h0[2]) * w)));
      n++;
    }
  }
  console.log(`  twin: advanceRocks worst ${worst.toFixed(4)} units over 2 s (${n} comparisons); moon bend ${bend.toFixed(2)} units in 2 s`);
  assert.ok(n > 100 && worst < 0.03, `advanceRocks worst ${worst}`);
});

test("speeds: on pebble and giant the gauge's ring and escape marks match the physics", () => {
  for (const id of ['pebble', 'giant']) {
    const W = getWorld(id, 1);
    // Open ground with a clear ring line.
    let found = null;
    for (const u of [[0, 0, 1], [1, 0, 0], [0, 1, 0], [0, 0, -1], [-1, 0, 0], [0, -1, 0], norm([1, 1, 1]), norm([-1, 1, -1])]) {
      if (Math.abs(height(W, u)) > 0.02) continue;
      for (const d of unitDirs(u, 36)) if (ringLap(W, u, d)) { found = [u, d]; break; }
      if (found) break;
    }
    assert.ok(found, `${id}: open ground with a ring line`);
    const [u, d] = found;
    // The ring mark laps at constant height (circular), within 1%.
    const ls = launchState(W, u, d, W.ring);
    let lo = Infinity, hi = 0;
    predictPath(W, ls.p, ls.v, { duration: W.period, onStep: (q) => { const r = Math.hypot(q[0], q[1], q[2]); lo = Math.min(lo, r); hi = Math.max(hi, r); return false; } });
    assert.ok((hi - lo) / W.r0 < 0.01, `${id}: ring speed ${W.ring.toFixed(2)} circles (radius ${lo.toFixed(2)}-${hi.toFixed(2)})`);
    // The escape mark: just under it the rock comes back, just over it the rock is lost.
    const fly = (s) => { const q = launchState(W, u, d, s); return predictPath(W, q.p, q.v, { duration: 120, sampleEvery: 1e6 }).lost; };
    assert.equal(fly(W.lost * 1.01), 'escape', `${id}: over the escape mark is lost`);
    assert.notEqual(fly(W.lost * 0.99), 'escape', `${id}: under it comes back`);
    assert.ok(W.minThrow < W.landLimit && W.landLimit < W.ring && W.ring < W.lost && W.lost < W.maxThrow, `${id}: marks in order`);
  }
});

test('all-bot matches on every preset (2 and 4 seats; 8 on giant) run to a winner: no NaN, rocks conserved, nobody stuck', () => {
  const runs = [];
  for (const id of WORLD_IDS) { runs.push([id, 2], [id, 4]); }
  runs.push(['giant', 8]);
  for (const [id, n] of runs) {
    const st = createMatch({ seed: 17 + n, seats: bots(n), rules: { world: id, worldSeed: 2 } });
    const W = getWorld(id, 2);
    const total = st.rocks.length;
    const hist = st.players.map(() => []);
    let steps = 0, conserved = true, nan = false, stuck = 0;
    while (st.phase !== 'matchEnd' && steps < ticksFor(3600)) {
      step(st, null);
      steps++;
      if (steps % 60 === 0) {
        const c = countRocks(st);
        const carried = st.players.reduce((a, p) => a + p.carried, 0);
        if (c.ground + c.held + c.flying + c.incoming !== total || c.held !== carried) conserved = false;
        if (hasNaN(st)) { nan = true; break; }
      }
      if (steps % 120 === 0) {
        st.players.forEach((p, i) => {
          const h = hist[i];
          if (st.phase !== 'play' || !p.alive || p.aiming) { h.length = 0; return; }
          h.push(p.u.slice());
          if (h.length > 12) h.shift();
          if (h.length === 12 && h.every((q) => surfaceDist(q, p.u, W.radius) < 0.5)) { stuck++; h.length = 0; }
        });
      }
    }
    assert.equal(total, 6 * n);
    assert.ok(conserved, `${id}/${n}: rocks conserved`);
    assert.ok(!nan, `${id}/${n}: no NaN`);
    assert.equal(st.phase, 'matchEnd', `${id}/${n}: match ended (${(steps * C.DT).toFixed(0)} s)`);
    assert.equal(stuck, 0, `${id}/${n}: a computer player stood still for 12 s`);
  }
});

test('performance: sim step on giant with 8 seats and 48 rocks', () => {
  const st = createMatch({ seed: 9, seats: bots(8), rules: { world: 'giant', worldSeed: 1, countdown: 0, lives: 99 } });
  assert.equal(st.rocks.length, 48);
  for (let i = 0; i < 1200; i++) step(st, null);
  const N = 12000;
  const t0 = performance.now();
  for (let i = 0; i < N; i++) step(st, null);
  const ms = (performance.now() - t0) / N;
  let flying = 0;
  for (const r of st.rocks) if (r.mode === 'flying') flying++;
  console.log(`  giant, 8 computer players, 48 rocks: ${ms.toFixed(4)} ms per sim step on average (${flying} rocks in the air at the end)`);
  assert.ok(ms < 0.3, `${ms} ms per step`);
});
