// The toy's eight physics and rules tests, carried over with their thresholds unchanged:
// orbits, landing ranges, escape and meteors, energy drift, an all-bot round, the shared
// predictor, and hits. They run on the featureless test world 'flat' (radius 10, gravity 6: the
// old smooth sphere), so the thresholds still mean what they meant. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  C, MU, R0, CIRCULAR_SPEED, LAND_LIMIT_SPEED, LOST_SPEED, ESCAPE_SPEED, createMatch, step, spawnFlyingRock,
  launchState, predictPath, specificEnergy, countRocks, hasNaN, len, dist, norm, surfaceDist, getWorld,
} from '../src/sim/index.js';

const FLAT = getWorld('flat', 1);

/** An empty world (no players, no rocks) with one rock thrown horizontally from r0. */
function worldWithThrow(speed) {
  const st = createMatch({ seed: 7, seats: [], rules: { roundTime: 1e9, countdown: 0, world: 'flat' } });
  const ls = launchState(FLAT, [0, 0, 1], [1, 0, 0], speed);
  const rock = spawnFlyingRock(st, ls.p, ls.v, -1);
  return { st, rock, start: ls.p.slice() };
}

const vc = CIRCULAR_SPEED;
const period = 2 * Math.PI * R0 / vc;

test('1. circular throw: radius within 1% for 3 orbits, back within 0.3 after one period', () => {
  const w = worldWithThrow(vc);
  const stepsPerPeriod = Math.round(period / C.DT);
  let minR = Infinity, maxR = 0, back = Infinity;
  for (let i = 1; i <= stepsPerPeriod * 3; i++) {
    step(w.st, null);
    const r = len(w.rock.p);
    minR = Math.min(minR, r); maxR = Math.max(maxR, r);
    if (i === stepsPerPeriod) back = dist(w.rock.p, w.start);
  }
  const dev = Math.max(R0 - minR, maxR - R0) / R0;
  assert.ok(dev < 0.01, `max deviation ${(dev * 100).toFixed(4)}%`);
  assert.ok(back < 0.3, `back within ${back.toFixed(4)}`);
  assert.equal(w.rock.mode, 'flying');
});

test('2. throws at 4, 5, 6, 7 u/s land, landing distance increases with speed', () => {
  const out = [];
  for (const v of [4, 5, 6, 7]) {
    const w = worldWithThrow(v);
    let n = 0;
    while (w.rock.mode === 'flying' && n < 120 * 30) { step(w.st, null); n++; }
    assert.equal(w.rock.mode, 'ground', `${v} u/s did not land`);
    out.push(surfaceDist([0, 0, 1], norm(w.rock.p)));
  }
  assert.ok(out[0] < out[1] && out[1] < out[2] && out[2] < out[3], `ranges ${out.map((d) => d.toFixed(2)).join(', ')}`);
});

test('3. 8.5 u/s ellipse returns within 0.4 of launch point after one orbit', () => {
  const v = 8.5;
  const E = 0.5 * v * v - MU / R0;
  const a = -MU / (2 * E);
  const T = 2 * Math.PI * Math.sqrt(a * a * a / MU);
  const w = worldWithThrow(v);
  const n = Math.round(T / C.DT);
  let best = Infinity;
  for (let i = 1; i <= n + 60; i++) {
    step(w.st, null);
    if (i > n - 60) best = Math.min(best, dist(w.rock.p, w.start));
  }
  assert.ok(best < 0.4, `closest ${best.toFixed(4)}`);
  assert.equal(w.rock.mode, 'flying');
});

test('4. 11.5 u/s escapes past r=60, is removed, meteor lands within 6 s', () => {
  const w = worldWithThrow(11.5);
  let n = 0;
  while (w.rock.mode === 'flying' && n < 120 * 60) { step(w.st, null); n++; }
  assert.equal(w.rock.mode, 'incoming');
  const removedAt = w.st.t;
  let m = 0, sawMeteor = false;
  while (w.rock.mode !== 'ground' && m < 120 * 10) {
    step(w.st, null); m++;
    if (w.rock.mode === 'flying' && w.rock.meteor) sawMeteor = true;
  }
  const dt = w.st.t - removedAt;
  assert.equal(w.rock.mode, 'ground');
  assert.ok(sawMeteor, 'a meteor fell');
  assert.ok(dt <= 6, `meteor landed ${dt.toFixed(2)} s later`);
  assert.ok(Math.abs(len(w.rock.p) - C.R) < 1e-6, 'on the surface');
  assert.equal(w.st.rocks.length, 1);
});

test('5. orbit energy drifts < 0.5% over 60 s', () => {
  const w = worldWithThrow(8.5);
  const E0 = specificEnergy(FLAT, w.rock.p, w.rock.v);
  let worst = 0;
  for (let i = 0; i < 60 * 120; i++) {
    step(w.st, null);
    const E = specificEnergy(FLAT, w.rock.p, w.rock.v);
    worst = Math.max(worst, Math.abs((E - E0) / E0));
  }
  assert.ok(worst < 0.005, `max drift ${(worst * 100).toFixed(5)}%`);
  assert.equal(w.rock.mode, 'flying');
});

test('6. 180 s all-bot round: 24 rocks conserved, no NaN, ends by winner or timer', () => {
  const st = createMatch({ seed: 12345, seats: [0, 1, 2, 3].map(() => ({ kind: 'bot' })), rules: { countdown: 0, world: 'flat' } });
  const total0 = st.rocks.length;
  let conserved = true, nan = false, steps = 0, hits = 0, throws = 0;
  const maxSteps = Math.round((st.rules.roundTime + 1) / C.DT);
  while (st.phase === 'play' && steps < maxSteps) {
    for (const ev of step(st, null)) {
      if (ev.type === 'hit') hits++;
      if (ev.type === 'thrown') throws++;
    }
    steps++;
    const c = countRocks(st);
    const carried = st.players.reduce((a, p) => a + p.carried, 0);
    if (c.ground + c.held + c.flying + c.incoming !== total0 || c.held !== carried) conserved = false;
    if (hasNaN(st)) { nan = true; break; }
  }
  const ended = st.phase !== 'play' && (st.endReason === 'time' || st.endReason === 'last') && st.winners.length >= 1;
  assert.equal(total0, 24);
  assert.ok(conserved, 'rocks conserved');
  assert.ok(!nan, 'no NaN');
  assert.ok(ended, `ended: t=${st.t.toFixed(1)} reason=${st.endReason} winners=${JSON.stringify(st.winners)} throws=${throws} hits=${hits}`);
});

test('7. predictor agrees with the sim (same landing point) and zone speeds are ordered', () => {
  const w = worldWithThrow(6.5);
  const pred = predictPath(FLAT, w.rock.p, w.rock.v, { duration: 12 });
  while (w.rock.mode === 'flying') step(w.st, null);
  const d = dist(pred.landPoint, w.rock.p);
  const z = [FLAT.minThrow, LAND_LIMIT_SPEED, CIRCULAR_SPEED, LOST_SPEED, ESCAPE_SPEED, C.MAX_THROW_SPEED];
  const outcome = (v) => { const ls = launchState(FLAT, [0, 0, 1], [1, 0, 0], v); return predictPath(FLAT, ls.p, ls.v).outcome; };
  assert.ok(d < 1e-9, `landing diff ${d.toExponential(1)}`);
  assert.equal(pred.outcome, 'land');
  assert.ok(z.every((x, i) => i === 0 || z[i - 1] < x), 'zones ordered');
  assert.equal(outcome(7.0), 'land');
  assert.equal(outcome(8.5), 'orbit');
  assert.equal(outcome(11), 'escape');
});

test('8. hits: rock within 0.75 costs a life, gives invulnerability, drops; thrower immune for 0.4 s', () => {
  const make = () => createMatch({ seed: 3, seats: [{ kind: 'human' }, { kind: 'human' }],
    rules: { rocksPerSeat: 1, startCarried: 1, countdown: 0, world: 'flat' } });
  const st = make();
  st.players[0].u = [0, 0, 1]; st.players[1].u = norm([0.12, 0, 1]); // about 1.2 units apart
  // A throws straight at B with a slow drop that should hit B's body.
  let hitB = false;
  for (const sp of [2.5, 3, 3.5, 4]) {
    const s2 = JSON.parse(JSON.stringify(st));
    step(s2, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: sp, seq: 1 }]);
    for (let i = 0; i < 90; i++) step(s2, null); // 0.75 s: still invulnerable
    if (s2.players[1].lives === 2 && s2.players[1].invuln > 0 && s2.players[0].lives === 3) { hitB = true; break; }
  }
  // Thrower immunity: a rock thrown from A's hand does not hit A at once.
  const s3 = make();
  s3.players[0].u = [0, 0, 1]; s3.players[1].u = [0, 0, -1];
  step(s3, [{ seat: 0, type: 'throw', dir: [1, 0, 0], power: 2.5, seq: 1 }]);
  for (let i = 0; i < 120; i++) step(s3, null);
  assert.ok(hitB, 'B was hit');
  assert.equal(s3.players[0].lives, 3, 'thrower unhurt');
});
