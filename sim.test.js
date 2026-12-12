/* Moonshot physics tests. Run: node sim.test.js  (no framework) */
'use strict';
const S = require('./sim.js');
const C = S.C;
const V = S.vec;

let failures = 0;
function report(name, ok, detail) {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  (' + detail + ')' : ''));
  if (!ok) failures++;
}
function run(name, fn) {
  try {
    const r = fn();
    report(name, r.ok, r.detail);
  } catch (e) {
    report(name, false, 'threw: ' + (e && e.stack || e));
  }
}

// An empty world (no players, no rocks) with one rock thrown horizontally from r0.
function worldWithThrow(speed) {
  const st = S.createState({ seed: 7, numPlayers: 0, roundTime: 1e9 });
  const u = [0, 0, 1];
  const ls = S.launchState(u, [1, 0, 0], speed);
  const rock = S.spawnFlyingRock(st, ls.p, ls.v, -1);
  return { st: st, rock: rock, start: ls.p.slice() };
}
function stepN(st, n) { for (let i = 0; i < n; i++) S.step(st, null); }

const vc = S.CIRCULAR_SPEED;
const period = 2 * Math.PI * S.R0 / vc;

run('1. circular throw: radius within 1% for 3 orbits, back within 0.3 after one period', function () {
  const w = worldWithThrow(vc);
  const stepsPerPeriod = Math.round(period / C.DT);
  let minR = Infinity, maxR = 0, back = Infinity;
  for (let i = 1; i <= stepsPerPeriod * 3; i++) {
    S.step(w.st, null);
    const r = V.len(w.rock.p);
    minR = Math.min(minR, r); maxR = Math.max(maxR, r);
    if (i === stepsPerPeriod) back = V.dist(w.rock.p, w.start);
  }
  const dev = Math.max(S.R0 - minR, maxR - S.R0) / S.R0;
  return { ok: dev < 0.01 && back < 0.3 && w.rock.mode === 'flying',
    detail: 'vc=' + vc.toFixed(3) + ' T=' + period.toFixed(2) + 's maxDev=' + (dev * 100).toFixed(4) + '% back=' + back.toFixed(4) };
});

run('2. throws at 4,5,6,7 u/s land, landing distance increases with speed', function () {
  const out = [];
  for (const v of [4, 5, 6, 7]) {
    const w = worldWithThrow(v);
    let n = 0;
    while (w.rock.mode === 'flying' && n < 120 * 30) { S.step(w.st, null); n++; }
    if (w.rock.mode !== 'ground') return { ok: false, detail: v + ' u/s did not land' };
    out.push(V.surfaceDist([0, 0, 1], V.norm(w.rock.p)));
  }
  const inc = out[0] < out[1] && out[1] < out[2] && out[2] < out[3];
  return { ok: inc, detail: 'ranges ' + out.map(function (d) { return d.toFixed(2); }).join(', ') };
});

run('3. 8.5 u/s ellipse returns within 0.4 of launch point after one orbit', function () {
  const v = 8.5;
  const E = 0.5 * v * v - S.MU / S.R0;
  const a = -S.MU / (2 * E);
  const T = 2 * Math.PI * Math.sqrt(a * a * a / S.MU);
  const w = worldWithThrow(v);
  const n = Math.round(T / C.DT);
  let maxR = 0, best = Infinity;
  for (let i = 1; i <= n + 60; i++) {
    S.step(w.st, null);
    maxR = Math.max(maxR, V.len(w.rock.p));
    if (i > n - 60) best = Math.min(best, V.dist(w.rock.p, w.start));
  }
  return { ok: best < 0.4 && w.rock.mode === 'flying',
    detail: 'T=' + T.toFixed(2) + 's apoapsis=' + maxR.toFixed(2) + ' closest=' + best.toFixed(4) };
});

run('4. 11.5 u/s escapes past r=60, is removed, meteor lands within 6 s', function () {
  const w = worldWithThrow(11.5);
  let n = 0;
  while (w.rock.mode === 'flying' && n < 120 * 60) { S.step(w.st, null); n++; }
  if (w.rock.mode !== 'incoming') return { ok: false, detail: 'mode=' + w.rock.mode };
  const removedAt = w.st.t;
  let m = 0, sawMeteor = false;
  while (w.rock.mode !== 'ground' && m < 120 * 10) {
    S.step(w.st, null); m++;
    if (w.rock.mode === 'flying' && w.rock.meteor) sawMeteor = true;
  }
  const dt = w.st.t - removedAt;
  const onSurface = Math.abs(V.len(w.rock.p) - C.R) < 1e-6;
  return { ok: w.rock.mode === 'ground' && sawMeteor && dt <= 6 && onSurface && w.st.rocks.length === 1,
    detail: 'removed at t=' + removedAt.toFixed(2) + 's, meteor landed ' + dt.toFixed(2) + 's later' };
});

run('5. orbit energy drifts < 0.5% over 60 s', function () {
  const w = worldWithThrow(8.5);
  const E0 = S.specificEnergy(w.rock.p, w.rock.v);
  let worst = 0;
  for (let i = 0; i < 60 * 120; i++) {
    S.step(w.st, null);
    const E = S.specificEnergy(w.rock.p, w.rock.v);
    worst = Math.max(worst, Math.abs((E - E0) / E0));
  }
  return { ok: worst < 0.005 && w.rock.mode === 'flying', detail: 'max drift ' + (worst * 100).toFixed(5) + '%' };
});

run('6. 180 s all-bot match: 24 rocks conserved, no NaN, ends by winner or timer', function () {
  const seed = 12345;
  const st = S.createState({ seed: seed });
  const bots = st.players.map(function (p) { return S.createBot(p.seat, seed); });
  const total0 = st.rocks.length;
  let conserved = true, nan = false, steps = 0, hits = 0, throws = 0, lastSeq = 0;
  const inputs = [];
  const maxSteps = Math.round((C.ROUND_TIME + 1) / C.DT);
  while (!st.over && steps < maxSteps) {
    for (let i = 0; i < bots.length; i++) inputs[i] = S.botInput(bots[i], st);
    S.step(st, inputs);
    steps++;
    const c = S.countRocks(st);
    const carried = st.players.reduce(function (a, p) { return a + p.carried; }, 0);
    if (c.ground + c.held + c.flying + c.incoming !== total0 || c.held !== carried) conserved = false;
    if (S.hasNaN(st)) { nan = true; break; }
    for (const ev of st.events) {
      if (ev.seq <= lastSeq) continue;
      lastSeq = ev.seq;
      if (ev.type === 'hit') hits++;
      if (ev.type === 'throw') throws++;
    }
  }
  const ended = st.over && (st.endReason === 'time' || st.endReason === 'last') && st.winners.length >= 1;
  return { ok: total0 === 24 && conserved && !nan && ended,
    detail: 'rocks=' + total0 + ' t=' + st.t.toFixed(1) + 's reason=' + st.endReason + ' winners=' + JSON.stringify(st.winners) +
      ' throws=' + throws + ' hits=' + hits + ' lives=' + st.players.map(function (p) { return p.lives; }).join('/') };
});

// Extra checks of the shared predictor and the gauge zones.
run('7. predictor agrees with the sim (same landing point) and zone speeds are ordered', function () {
  const w = worldWithThrow(6.5);
  const pred = S.predictPath(w.rock.p, w.rock.v, { duration: 12 });
  while (w.rock.mode === 'flying') S.step(w.st, null);
  const d = V.dist(pred.landPoint, w.rock.p);
  const z = [C.MIN_THROW_SPEED, S.LAND_LIMIT_SPEED, S.CIRCULAR_SPEED, S.LOST_SPEED, S.ESCAPE_SPEED, C.MAX_THROW_SPEED];
  const ordered = z.every(function (x, i) { return i === 0 || z[i - 1] < x; });
  const o1 = S.predictPath(S.launchState([0, 0, 1], [1, 0, 0], 7.0).p, S.launchState([0, 0, 1], [1, 0, 0], 7.0).v).outcome;
  const o2 = S.predictPath(S.launchState([0, 0, 1], [1, 0, 0], 8.5).p, S.launchState([0, 0, 1], [1, 0, 0], 8.5).v).outcome;
  const o3 = S.predictPath(S.launchState([0, 0, 1], [1, 0, 0], 11).p, S.launchState([0, 0, 1], [1, 0, 0], 11).v).outcome;
  return { ok: d < 1e-9 && pred.outcome === 'land' && ordered && o1 === 'land' && o2 === 'orbit' && o3 === 'escape',
    detail: 'landing diff ' + d.toExponential(1) + '; zones drop<' + S.LAND_LIMIT_SPEED.toFixed(2) + ' orbit<' +
      S.LOST_SPEED.toFixed(2) + ' (escape speed ' + S.ESCAPE_SPEED.toFixed(2) + ')' };
});

run('8. hits: rock within 0.75 costs a life, gives invulnerability, drops; thrower immune for 0.4 s', function () {
  const st = S.createState({ seed: 3, numPlayers: 2, rocksPerPlayer: 1, startCarried: 1 });
  const a = st.players[0], b = st.players[1];
  a.u = [0, 0, 1]; b.u = V.norm([0.12, 0, 1]);           // about 1.2 units apart
  // A throws straight at B with a slow drop that should hit B's body.
  let hitB = false;
  for (const sp of [2.5, 3, 3.5, 4]) {
    const s2 = JSON.parse(JSON.stringify(st));
    const inputs = [{ throwDir: [1, 0, 0], throwSpeed: sp }, {}];
    S.step(s2, inputs);
    for (let i = 0; i < 90; i++) S.step(s2, [{}, {}]);   // 0.75 s: still invulnerable
    if (s2.players[1].lives === 2 && s2.players[1].invuln > 0 && s2.players[0].lives === 3) { hitB = true; break; }
  }
  // Thrower immunity: a rock spawned at A's hand does not hit A at once.
  const s3 = S.createState({ seed: 3, numPlayers: 2, rocksPerPlayer: 1, startCarried: 1 });
  s3.players[0].u = [0, 0, 1]; s3.players[1].u = [0, 0, -1];
  S.step(s3, [{ throwDir: [1, 0, 0], throwSpeed: 2.5 }, {}]);
  for (let i = 0; i < 120; i++) S.step(s3, [{}, {}]);
  return { ok: hitB && s3.players[0].lives === 3, detail: 'hitB=' + hitB + ' selfLives=' + s3.players[0].lives };
});

console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED');
process.exit(failures === 0 ? 0 : 1);
