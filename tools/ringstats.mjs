// Ring shots in all-computer matches (0.0.09): plays N four-seat Respawn matches between normal
// computer players on every world and reports, per world, hits per minute, ring shots per match
// (a hit by a rock that swept from 270 to 450 degrees round the world since it was thrown: its
// first pass round), and the share of the points that came from ring shots. The sweep is measured here, from
// the outside (the angle each flying rock turns about the world's centre, step by step), so the
// same script measures a copy of the game from before ring shots existed (--sim=<its
// src/sim/index.js>) and the game now; with the game now it also checks its own count against the
// simulation's.
//
// Usage: node tools/ringstats.mjs [--sim=path/to/src/sim/index.js] [--matches=20] [--worlds=a,b]
//   Prints one line per world and a total. Deterministic (fixed seeds).
import { pathToFileURL, fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const arg = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const simPath = resolve(arg('sim', fileURLToPath(new URL('../src/sim/index.js', import.meta.url))));
const MATCHES = Number(arg('matches', '20'));
const sim = await import(pathToFileURL(simPath).href);
const { C, createMatch, step, WORLD_IDS } = sim;
const WORLDS = arg('worlds', '') ? arg('worlds', '').split(',') : WORLD_IDS.slice();
// The sweeps that make a ring shot, for this script's own count: the game's (C.RING_SHOT_MIN..C.RING_SHOT_MAX,
// 270 to 450 degrees; a copy from before they existed gets those numbers), or others with --sweep= and --max= (degrees).
const DEG = 180 / Math.PI;
const RING = Number(arg('sweep', String((C.RING_SHOT_MIN || 1.5 * Math.PI) * DEG))) / DEG;
const RING_MAX = Number(arg('max', String((C.RING_SHOT_MAX || 2.5 * Math.PI) * DEG))) / DEG;

/** Angle (rad) between two points about the centre. */
function angle(ax, ay, az, bx, by, bz) {
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  return Math.atan2(Math.hypot(cx, cy, cz), ax * bx + ay * by + az * bz);
}

/** One match: { secs, hits, rings, ringPts, pts, simRings }. */
function play(world, k) {
  const seats = [0, 1, 2, 3].map(() => ({ kind: 'bot', level: 'normal' }));
  const st = createMatch({ seed: 4000 + k * 31, seats, rules: { mode: 'respawn', world, worldSeed: 1 + k, countdown: 0 } });
  const nR = st.rocks.length, nF = st.frags ? st.frags.length : 0;
  const sweep = new Float64Array(nR), prev = new Float64Array(nR * 3);
  const fsweep = new Float64Array(nF), fprev = new Float64Array(nF * 3), fWas = new Uint8Array(nF);
  const wasFlying = new Uint8Array(nR);
  let hits = 0, rings = 0, ringPts = 0, pts = 0, simRings = 0, steps = 0, opp = 0;
  while (st.phase !== 'matchEnd' && steps < 1e6) {
    for (let f = 0; f < nF; f++) fWas[f] = st.frags[f].mode === 'flying' ? 1 : 0;
    const evs = step(st, null);
    steps++;
    // Rocks thrown this step start a new sweep; splitter parts start with their splitter's.
    for (const e of evs) {
      if (e.type === 'thrown') { sweep[e.rock] = 0; const p = st.rocks[e.rock].p; prev[e.rock * 3] = p[0]; prev[e.rock * 3 + 1] = p[1]; prev[e.rock * 3 + 2] = p[2]; wasFlying[e.rock] = 2; }
      if (e.type === 'split') {
        const r = st.rocks[e.rock];
        for (let j = 0; j < 3; j++) { const f = r.frag0 + j; fsweep[f] = sweep[e.rock]; fprev[f * 3] = e.at[0]; fprev[f * 3 + 1] = e.at[1]; fprev[f * 3 + 2] = e.at[2]; }
      }
    }
    // Hits: a rock hit lies where it hit (its position is the impact), so its sweep is brought up to there first.
    for (const e of evs) {
      if (e.type !== 'hit') continue;
      hits++;
      if (e.by < 0 || e.meteor || e.cause) { continue; }
      let s = 0;
      if (e.frag) {
        const r = st.rocks[e.rock];
        for (let j = 0; j < 3; j++) { const f = r.frag0 + j; if (fWas[f] && st.frags[f].mode !== 'flying') s = Math.max(s, fsweep[f] + angle(fprev[f * 3], fprev[f * 3 + 1], fprev[f * 3 + 2], e.at[0], e.at[1], e.at[2])); }
      } else s = sweep[e.rock] + angle(prev[e.rock * 3], prev[e.rock * 3 + 1], prev[e.rock * 3 + 2], e.at[0], e.at[1], e.at[2]);
      const other = e.seat !== e.by;
      if (other) opp++;
      if (e.ring) simRings++;
      if (other && s >= RING && s <= RING_MAX) { rings++; }
    }
    // Score points from the simulation itself: every change of score, and how much of it came with a ring shot.
    for (const e of evs) {
      if (e.type !== 'hit' || e.by < 0 || e.meteor || e.cause || e.seat === e.by) continue;
      // (A hit on someone else in free-for-all: 2 points with the ring rule, 1 before it.)
      const got = e.ring ? 2 : 1;
      pts += got;
      let s = 0;
      if (e.frag) { const r = st.rocks[e.rock]; for (let j = 0; j < 3; j++) { const f = r.frag0 + j; if (fWas[f] && st.frags[f].mode !== 'flying') s = Math.max(s, fsweep[f] + angle(fprev[f * 3], fprev[f * 3 + 1], fprev[f * 3 + 2], e.at[0], e.at[1], e.at[2])); } } else s = sweep[e.rock] + angle(prev[e.rock * 3], prev[e.rock * 3 + 1], prev[e.rock * 3 + 2], e.at[0], e.at[1], e.at[2]);
      if (s >= RING && s <= RING_MAX) ringPts += got;
    }
    // Every rock and part still flying turns on.
    for (let i = 0; i < nR; i++) {
      const r = st.rocks[i];
      if (r.mode !== 'flying' || r.meteor || r.owner < 0) { wasFlying[i] = 0; continue; }
      const p = r.p;
      if (wasFlying[i] === 1) sweep[i] += angle(prev[i * 3], prev[i * 3 + 1], prev[i * 3 + 2], p[0], p[1], p[2]);
      wasFlying[i] = 1;
      prev[i * 3] = p[0]; prev[i * 3 + 1] = p[1]; prev[i * 3 + 2] = p[2];
    }
    for (let f = 0; f < nF; f++) {
      const q = st.frags[f];
      if (q.mode !== 'flying') continue;
      if (fWas[f]) fsweep[f] += angle(fprev[f * 3], fprev[f * 3 + 1], fprev[f * 3 + 2], q.p[0], q.p[1], q.p[2]);
      fprev[f * 3] = q.p[0]; fprev[f * 3 + 1] = q.p[1]; fprev[f * 3 + 2] = q.p[2];
    }
  }
  // Points as the simulation scored them (whatever its rule), for the share.
  let total = 0;
  for (const p of st.players) total += Math.max(0, p.score);
  return { secs: steps * C.DT, hits, rings, ringPts, pts, simRings, opp, total, simCount: st.players.reduce((a, p) => a + (p.rings || 0), 0) };
}

const t0 = Date.now();
console.log(`ring shots: ${MATCHES} four-seat Respawn matches of normal computer players per world (${simPath})`);
console.log(`ring shot: a sweep of ${(RING * 180 / Math.PI).toFixed(0)} degrees or more${Number.isFinite(RING_MAX) ? `, up to ${(RING_MAX * 180 / Math.PI).toFixed(0)}` : ''}`);
console.log('world      hits/min  rings/match  ring share of points  (rings counted by the sim)  rings among hits on others, and their share of the points if each were worth 2');
const two = (a) => { const r = a.rings / Math.max(1, a.opp); return `${(100 * r).toFixed(1)}% -> ${(100 * 2 * r / (1 + r)).toFixed(1)}%`; };
const all = { secs: 0, hits: 0, rings: 0, ringPts: 0, pts: 0, sim: 0, opp: 0, n: 0 };
for (const w of WORLDS) {
  const a = { secs: 0, hits: 0, rings: 0, ringPts: 0, pts: 0, sim: 0, opp: 0 };
  for (let k = 0; k < MATCHES; k++) {
    const m = play(w, k);
    a.secs += m.secs; a.hits += m.hits; a.rings += m.rings; a.ringPts += m.ringPts; a.pts += m.pts; a.sim += m.simCount; a.opp += m.opp;
  }
  for (const k of Object.keys(a)) all[k] += a[k];
  all.n += MATCHES;
  console.log(`${w.padEnd(10)} ${(a.hits / (a.secs / 60)).toFixed(1).padStart(8)}  ${(a.rings / MATCHES).toFixed(2).padStart(11)}  ${(100 * a.ringPts / Math.max(1, a.pts)).toFixed(1).padStart(19)}%  (${a.sim})  ${two(a)}`);
}
console.log(`${'all'.padEnd(10)} ${(all.hits / (all.secs / 60)).toFixed(1).padStart(8)}  ${(all.rings / all.n).toFixed(2).padStart(11)}  ${(100 * all.ringPts / Math.max(1, all.pts)).toFixed(1).padStart(19)}%  (${all.sim})  ${two(all)}   ${((Date.now() - t0) / 1000).toFixed(0)} s`);
