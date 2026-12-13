// The kinds of rock, as data (0.0.07). About three in four rocks are plain; the rest are heavy,
// splitters or mines. A rock's kind belongs to the rock for the whole match (rock ids never change),
// chosen from the world's seed when the match is made (assignKinds), so the same world always has
// the same rocks; where they lie at a round's start is the spawn code's business (src/sim/sim.js keeps
// specials away from the spawns). The rules code (src/sim/sim.js) reads what a kind does from this
// table: how fast it leaves the hand, how close it hits, whether it knocks back, splits or arms; it
// keeps one small table of functions per kind behaviour, not a scattering of ifs.
//
//   ROCK_KINDS[id]       { id, name, share, speed, ringCap, hitR, knock, split, mine }
//     share    of all rocks (special kinds); plain takes the rest
//     speed    the throw's speed is the drag's power times this...
//     ringCap  ...but never more than this share of the world's ring speed
//     hitR     a rock this close to a body centre hits it
//     knock    a hit (or a catch) knocks the player back (C.KNOCK_*)
//     split    { after (s of flight), parts, fan (radians each side), hitR (a part's) } or null
//     mine     { arm (s after landing), reach (units), life (s armed) } or null
//   assignKinds(rules, n)   the kind of each of n rocks (a Uint8Array of ids), from rules.worldSeed
//   throwSpeed(W, kind, power)   the speed a throw of that drag power leaves the hand with
import { C } from './constants.js';
import { rand } from './vec.js';

/** Kind ids. */
export const KIND = Object.freeze({ PLAIN: 0, HEAVY: 1, SPLITTER: 2, MINE: 3 });

/** Hit distance for a rock of radius r (a body is a sphere of HIT_RADIUS - ROCK_RADIUS). */
const hitFor = (r) => C.HIT_RADIUS - C.ROCK_RADIUS + r;

export const ROCK_KINDS = Object.freeze([
  Object.freeze({ id: 0, name: 'plain', share: 0, speed: 1, ringCap: Infinity, hitR: C.HIT_RADIUS, knock: false, split: null, mine: null }),
  // Heavy: larger and dark with an amber band. The same drag throws it at 80% of the speed, and
  // never much past ring speed: it cannot escape, and only just goes round.
  Object.freeze({ id: 1, name: 'heavy', share: 0.10, speed: 0.8, ringCap: 1.03, hitR: hitFor(0.45), knock: true, split: null, mine: null }),
  // Splitter: three lobes with teal seams. After 1.2 s of flight, three smaller parts fanning out
  // 8 degrees each side at the same speed; parts cannot be picked up and are gone when they land.
  Object.freeze({ id: 2, name: 'splitter', share: 0.08, speed: 1, ringCap: Infinity, hitR: C.HIT_RADIUS, knock: false,
    split: Object.freeze({ after: 1.2, parts: 3, fan: 8 * Math.PI / 180, hitR: hitFor(0.25) }), mine: null }),
  // Mine: a flat disc with a small light. Thrown like any rock; once it lands it arms after 1.5 s
  // and goes off when anyone comes within 1.6 (everyone that close is hit); gone after 30 s armed.
  Object.freeze({ id: 3, name: 'mine', share: 0.07, speed: 1, ringCap: Infinity, hitR: C.HIT_RADIUS, knock: false, split: null,
    mine: Object.freeze({ arm: 1.5, reach: 1.6, life: 30 }) }),
]);
/** Kind names, by id. */
export const KIND_NAMES = Object.freeze(ROCK_KINDS.map((k) => k.name));
/** The special kinds (every kind but plain). */
const SPECIAL = ROCK_KINDS.filter((k) => k.share > 0);

/** The kind record of a kind id (plain for anything unknown). */
export const kindOf = (id) => ROCK_KINDS[id] || ROCK_KINDS[0];

/** At least this many rocks in each eight are special (when special rocks are on). */
const MIN_SPECIAL_PER = 8;

/**
 * The kind of each of `n` rocks for a match with these rules: all plain when rules.specialRocks is
 * off; otherwise each special kind's share of n (rounded), at least one special in every eight,
 * placed among the ids by a generator seeded from the world's seed. Deterministic.
 */
export function assignKinds(rules, n) {
  const out = new Uint8Array(Math.max(0, n | 0));
  if (!rules || rules.specialRocks === false || n <= 0) return out;
  const counts = SPECIAL.map((k) => Math.round(k.share * n));
  let total = counts.reduce((a, b) => a + b, 0);
  for (let i = 0; total < Math.ceil(n / MIN_SPECIAL_PER); i = (i + 1) % counts.length) { counts[i]++; total++; }
  const g = { rng: (Math.imul(((rules.worldSeed >>> 0) ^ 0x9E3779B9) + 1, 2654435761) ^ Math.imul(n + 17, 40503)) >>> 0 };
  for (let i = 0; i < 3; i++) rand(g);
  let k = 0;
  for (let s = 0; s < SPECIAL.length; s++) for (let c = 0; c < counts[s] && k < n; c++) out[k++] = SPECIAL[s].id;
  // A shuffle (Fisher-Yates) spreads them over the ids, so each seat's share of the supply differs.
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand(g) * (i + 1));
    const t = out[i]; out[i] = out[j]; out[j] = t;
  }
  return out;
}

/** The speed a throw of drag `power` (already within the world's range) leaves the hand with. */
export function throwSpeed(W, kind, power) {
  const k = kindOf(kind);
  return Math.min(power * k.speed, k.ringCap * W.ring);
}
