// Worlds: the presets a host can choose, and createWorld(id, seed), which builds a world the same
// way on the host and on every browser from only its id and seed (seeded random numbers, no
// Math.random), so nothing but those two numbers has to be sent. A world is plain data (its
// size, gravity, terrain features, cover, hazard ground, an optional moon, a palette) plus what
// follows from it: the speeds (ring, escape, the throw range), the cell lists that make terrain
// questions cheap (terrain.js) and the walking grid. See docs/WORLDS.md.
//
//   createWorld(id, seed)   a new world (about 10-40 ms); getWorld() caches them
//   getWorld(id, seed)      the cached world for an id and seed
//   worldOf(stateOrView)    the world a match state or a client's view is played on (its rules)
//   moonAt(W, t, out)       the moon's centre at sim time t
import { C } from './constants.js';
import { rand, randUnit } from './vec.js';
import { buildTerrain, buildNav, height, ZONE, zoneXYZ, blockedXYZ } from './terrain.js';

// ---- Small helpers for the generators ---------------------------------------------------------------

const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
/** A random number in [lo, hi). */
const rr = (g, lo, hi) => lo + (hi - lo) * rand(g);
/** A random whole number in [lo, hi]. */
const ri = (g, lo, hi) => lo + Math.floor(rand(g) * (hi - lo + 1));
/** A random unit tangent at u. */
function randTangent(g, u) {
  const v = randUnit(g);
  const d = dot(u, v);
  return unit([v[0] - u[0] * d, v[1] - u[1] * d, v[2] - u[2] * d]);
}
/** u moved along unit tangent w by `dist` units on a world of radius R. */
function walkArc(u, w, dist, R) {
  const a = dist / R, c = Math.cos(a), s = Math.sin(a);
  return unit([u[0] * c + w[0] * s, u[1] * c + w[1] * s, u[2] * c + w[2] * s]);
}
/** A random direction at least `minAng` radians from every point in `others` (best of 60 tries). */
function spread(g, others, minAng) {
  let best = null, bestD = -1;
  for (let i = 0; i < 60; i++) {
    const p = randUnit(g);
    let d = Math.PI;
    for (const o of others) d = Math.min(d, ang(p, o));
    if (d >= minAng) return p;
    if (d > bestD) { bestD = d; best = p; }
  }
  return best;
}
/** Random wobble waves for a zone edge. */
const waves = (g) => [ri(g, 2, 4), rr(g, 0, 6.283), ri(g, 5, 8), rr(g, 0, 6.283)];

// Shared pieces of the generators.
function addHills(g, w, n, rMin, rMax, hMin, hMax) {
  const at = [];
  for (let i = 0; i < n; i++) {
    const radius = rr(g, rMin, rMax);
    const p = spread(g, at, (radius * 1.4) / w.radius);
    at.push(p);
    w.features.push({ type: 'peak', at: p, radius, height: rr(g, hMin, hMax) });
  }
}
function addBoulders(g, w, n, avoid = []) {
  const at = avoid.slice();
  for (let i = 0; i < n; i++) {
    const p = spread(g, at, 4.5 / w.radius);
    at.push(p);
    w.cover.push({ type: 'boulder', at: p, radius: rr(g, 0.7, 1.1), height: rr(g, 1.4, 2.2) });
  }
}

// ---- The presets ----------------------------------------------------------------------------------------

/**
 * Each preset: a display name, size and gravity, the players it suits, a palette (drawing only),
 * a generator that fills `w.features`, `w.cover`, `w.zones` and `w.moon` from the random
 * generator `g`, and the least share of great circles a ring shot must be able to follow
 * (`ringMin`, checked on every world made). `hidden` worlds are for tests only.
 */
export const WORLD_DEFS = Object.freeze({
  standard: {
    name: 'Standard', blurb: 'the game as first built', radius: 10, g0: 6, players: [2, 4], ringMin: 0.45,
    palette: { ground: 0x2B3550, low: 0x232B44, high: 0x3B4868, cover: 0x56607A, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0x4FA8FF },
    generate(g, w) {
      addHills(g, w, ri(g, 8, 10), 2.5, 4.5, 0.2, 0.42);
      for (let i = 0, n = ri(g, 1, 2); i < n; i++) {
        w.features.push({ type: 'crater', at: randUnit(g), radius: rr(g, 1.6, 2.2), depth: rr(g, 0.7, 1.0), rim: rr(g, 0.2, 0.35) });
      }
      addBoulders(g, w, ri(g, 4, 6));
    },
  },
  pebble: {
    name: 'Pebble', blurb: 'a small, fast moon with nowhere to hide', radius: 7, g0: 5, players: [2, 3], ringMin: 0.4,
    palette: { ground: 0x3A3346, low: 0x2B2636, high: 0x4C4560, cover: 0x6A6280, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0xB38BFF },
    generate(g, w) {
      const at = [];
      for (let i = 0, n = ri(g, 3, 4); i < n; i++) {
        const radius = rr(g, 1.7, 2.4);
        const p = spread(g, at, (radius * 2.6) / w.radius);
        at.push(p);
        w.features.push({ type: 'crater', at: p, radius, depth: rr(g, 1.5, 1.9), rim: rr(g, 0.35, 0.55) });
      }
      addHills(g, w, 3, 1.5, 2.5, 0.2, 0.4);
      addBoulders(g, w, ri(g, 1, 2), at);
    },
  },
  giant: {
    name: 'Giant', blurb: 'slow orbits, long walks, mountain ranges with passes', radius: 16, g0: 5, players: [4, 8], ringMin: 0.1,
    palette: { ground: 0x2F3B4A, low: 0x26303E, high: 0x5B6C82, cover: 0x66738A, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0x6FB8FF },
    generate(g, w) {
      const R = w.radius;
      const mids = [];
      for (let r = 0; r < 3; r++) {
        // A range: three ridge segments along one great-circle arc, with two passes between them.
        const mid = spread(g, mids, 1.25);
        mids.push(mid);
        const dir = randTangent(g, mid);
        const total = rr(g, 20, 26);
        const start = walkArc(mid, dir, -total / 2, R);
        const along = unit(cross(cross(start, mid), start)); // tangent at start toward mid
        const gap = () => rr(g, 5.5, 6.5);
        const cuts = [total * rr(g, 0.28, 0.38), total * rr(g, 0.62, 0.72)];
        const g1 = gap(), g2 = gap();
        const spans = [[0, cuts[0] - g1 / 2], [cuts[0] + g1 / 2, cuts[1] - g2 / 2], [cuts[1] + g2 / 2, total]];
        const width = rr(g, 2.2, 2.8);
        for (const [s0, s1] of spans) {
          w.features.push({ type: 'ridge', from: walkArc(start, along, s0 + 0.6, R), to: walkArc(start, along, s1 - 0.6, R), width, height: rr(g, 2.6, 4.0) });
        }
      }
      addHills(g, w, ri(g, 3, 5), 3, 5, 0.25, 0.5);
      addBoulders(g, w, ri(g, 3, 5));
    },
  },
  rift: {
    name: 'Rift', blurb: 'deep trenches to shelter in, walls to hide behind', radius: 10, g0: 6, players: [2, 4], ringMin: 0.35,
    palette: { ground: 0x3B3230, low: 0x2A2322, high: 0x4E4340, cover: 0x6E625C, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0xFF9A6B },
    generate(g, w) {
      const R = w.radius;
      const mids = [];
      for (let i = 0, n = ri(g, 2, 3); i < n; i++) {
        const mid = spread(g, mids, 1.0);
        mids.push(mid);
        const dir = randTangent(g, mid);
        const len = rr(g, 14, 22);
        w.features.push({ type: 'trench', from: walkArc(mid, dir, -len / 2, R), to: walkArc(mid, dir, len / 2, R), width: rr(g, 1.5, 1.9), depth: rr(g, 1.6, 2.0) });
      }
      addHills(g, w, 4, 2, 3.5, 0.15, 0.35);
      const at = [];
      for (let i = 0, n = ri(g, 3, 4); i < n; i++) {
        const mid = spread(g, at, 5 / R);
        at.push(mid);
        const dir = randTangent(g, mid);
        const len = rr(g, 3, 5);
        w.cover.push({ type: 'wall', from: walkArc(mid, dir, -len / 2, R), to: walkArc(mid, dir, len / 2, R), thickness: 0.5, height: 2.2 });
      }
    },
  },
  cinder: {
    name: 'Cinder', blurb: 'lava seas shape where anyone can go', radius: 12, g0: 5.5, players: [2, 6], ringMin: 0.2,
    palette: { ground: 0x3A302E, low: 0x2C2423, high: 0x5A4844, cover: 0x6E605C, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0xFF7A3C },
    generate(g, w) {
      const R = w.radius;
      const n = ri(g, 2, 3);
      const rho = Math.acos(1 - 2 * (0.25 / n)) * 1.03;
      const seas = [];
      for (let i = 0; i < n; i++) {
        const c = spread(g, seas, 2 * rho + 0.35);
        seas.push(c);
        w.zones.push({ type: 'lava', at: c, radius: rho * R, wobble: 0.12, waves: waves(g) });
        // The sea sits in a shallow basin.
        w.features.push({ type: 'crater', at: c, radius: rho * R * 1.05, depth: 0.45, rim: 0 });
      }
      // Ridges on the land between the seas.
      const ridges = [];
      for (let i = 0; i < 3; i++) {
        let mid = null;
        for (let t = 0; t < 40 && !mid; t++) {
          const p = spread(g, ridges, 0.6);
          if (seas.every((c) => ang(p, c) > rho + 0.45)) mid = p;
        }
        if (!mid) continue;
        ridges.push(mid);
        const dir = randTangent(g, mid);
        const len = rr(g, 7, 11);
        w.features.push({ type: 'ridge', from: walkArc(mid, dir, -len / 2, R), to: walkArc(mid, dir, len / 2, R), width: rr(g, 1.6, 2.2), height: rr(g, 1.6, 3.0) });
      }
      addBoulders(g, w, ri(g, 2, 3), seas);
    },
  },
  frost: {
    name: 'Frost', blurb: 'ice plains to slide on, dust that slows you down', radius: 12, g0: 5.5, players: [2, 6], ringMin: 0.35,
    palette: { ground: 0x2C3A4C, low: 0x23303F, high: 0x40536A, cover: 0x5F7088, lava: 0xFF6A2A, ice: 0xA9CFE6, dust: 0x938B7A, atmo: 0x9FD8FF },
    generate(g, w) {
      const R = w.radius;
      const ice = [];
      const n = 3;
      const rho = Math.acos(1 - 2 * 0.155);
      for (let i = 0; i < n; i++) {
        const c = spread(g, ice, 1.5 * rho);
        ice.push(c);
        w.zones.push({ type: 'ice', at: c, radius: rho * R, wobble: 0.15, waves: waves(g) });
      }
      const dust = [];
      for (let i = 0, m = ri(g, 3, 4); i < m; i++) {
        const c = spread(g, dust, 0.7);
        dust.push(c);
        w.zones.push({ type: 'dust', at: c, radius: rr(g, 3, 4.5), wobble: 0.2, waves: waves(g) });
      }
      addHills(g, w, 4, 2.5, 4, 0.2, 0.4);
      addBoulders(g, w, ri(g, 6, 8));
    },
  },
  twin: {
    name: 'Twin', blurb: 'a moon of its own bends the long shots', radius: 10, g0: 6, players: [2, 4], ringMin: 0.45,
    palette: { ground: 0x2B3550, low: 0x232B44, high: 0x3B4868, cover: 0x56607A, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0x4FA8FF, moon: 0x8D93A3 },
    generate(g, w) {
      addHills(g, w, ri(g, 6, 8), 2.5, 4, 0.2, 0.38);
      addBoulders(g, w, 2);
      const e1 = randUnit(g);
      const e2 = randTangent(g, e1);
      w.moon = { radius: 2, orbit: 24, phase: rr(g, 0, 6.283), e1, e2 };
    },
  },
  flat: {
    name: 'Flat', blurb: 'a smooth sphere (tests)', radius: 10, g0: 6, players: [2, 8], ringMin: 0, hidden: true,
    palette: { ground: 0x2B3550, low: 0x232B44, high: 0x3B4868, cover: 0x56607A, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x8A8476, atmo: 0x4FA8FF },
    generate() {},
  },
});

/** The presets a host can choose, in menu order. */
export const WORLD_IDS = Object.freeze(Object.keys(WORLD_DEFS).filter((id) => !WORLD_DEFS[id].hidden));
/** Every built-in world id (the presets and the test world 'flat'). */
export const ALL_WORLD_IDS = Object.freeze(Object.keys(WORLD_DEFS));

/** Worlds added at run time (registerWorld): tests and experiments. */
const EXTRA_DEFS = {};

/**
 * Adds a world definition under a new id (same shape as a WORLD_DEFS entry; it is hidden from
 * the presets list). Every browser in a match must register it the same way. Returns false if
 * the id is taken.
 */
export function registerWorld(id, def) {
  if (typeof id !== 'string' || !id || WORLD_DEFS[id] || EXTRA_DEFS[id]) return false;
  EXTRA_DEFS[id] = Object.freeze({ name: id, blurb: '', radius: 10, g0: 6, ringMin: 0, players: [2, 8], palette: WORLD_DEFS.flat.palette, ...def, hidden: true });
  return true;
}

/** The definition of a world id, or undefined. */
const defOf = (id) => WORLD_DEFS[id] || EXTRA_DEFS[id];

/** True if `id` names a world (built in or registered). */
export const isWorldId = (id) => typeof id === 'string' && !!defOf(id);
/** For a lobby: { id, name, blurb, players: [min, max] } of each preset. */
export const WORLD_INFO = Object.freeze(WORLD_IDS.map((id) => Object.freeze({ id, name: WORLD_DEFS[id].name, blurb: WORLD_DEFS[id].blurb, players: WORLD_DEFS[id].players.slice() })));

// ---- Speeds and the moon --------------------------------------------------------------------------------

/** Writes the speeds and radii that follow from a world's size and gravity onto it. */
function setSpeeds(w) {
  const R = w.radius;
  w.mu = w.g0 * R * R;
  w.r0 = R + C.HAND_HEIGHT;
  w.landR = R + C.ROCK_RADIUS;
  w.ring = Math.sqrt(w.mu / w.r0);
  w.escape = Math.sqrt(2 * w.mu / w.r0);
  w.landLimit = Math.sqrt(2 * w.mu * w.landR / (w.r0 * (w.r0 + w.landR)));
  w.escapeR = C.ESCAPE_R;
  w.lost = Math.sqrt(2 * w.mu * w.escapeR / (w.r0 * (w.r0 + w.escapeR)));
  w.minThrow = C.THROW_MIN_RING * w.ring;
  w.maxThrow = C.THROW_MAX_RING * w.ring;
  w.period = 2 * Math.PI * w.r0 / w.ring;
}

/** Fills in a moon's orbit (period from Kepler's law, pull from MOON_MU_SHARE). */
function setMoon(w) {
  const m = w.moon;
  if (!m) return;
  m.mu = C.MOON_MU_SHARE * w.mu;
  m.period = 2 * Math.PI * Math.sqrt(m.orbit ** 3 / w.mu);
  m.omega = 2 * Math.PI / m.period;
}

/** The moon's centre at sim time t, written into `out` (no objects made). */
export function moonAt(W, t, out) {
  const m = W.moon;
  const a = m.phase + m.omega * t, c = Math.cos(a) * m.orbit, s = Math.sin(a) * m.orbit;
  out[0] = m.e1[0] * c + m.e2[0] * s;
  out[1] = m.e1[1] * c + m.e2[1] * s;
  out[2] = m.e1[2] * c + m.e2[2] * s;
  return out;
}

// ---- Checks every generated world must pass ----------------------------------------------------------

/** Evenly spread unit vectors (a Fibonacci sphere). */
export function spherePoints(n) {
  const out = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const z = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - z * z);
    out.push([r * Math.cos(ga * i), r * Math.sin(ga * i), z]);
  }
  return out;
}

/** True if a ring shot (at hand height over level ground) can follow the great circle with this normal. */
export function ringClear(W, n) {
  const e1 = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])), e2 = cross(n, e1);
  const steps = Math.ceil(2 * Math.PI * W.radius / 0.3);
  const top = C.HAND_HEIGHT - C.ROCK_RADIUS - 0.05;
  for (let i = 0; i < steps; i++) {
    const a = 2 * Math.PI * i / steps, c = Math.cos(a), s = Math.sin(a);
    if (height(W, [e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s]) > top) return false;
  }
  return true;
}

/** The share of great circles a ring shot can follow all the way round (of `n` spread ones). */
export function ringShare(W, n = 48) {
  let ok = 0;
  for (const p of spherePoints(n)) if (ringClear(W, p)) ok++;
  return ok / n;
}

/** Shares of the ground (sampled on the walking grid): lava, ice, dust, blocked. */
function groundShares(W) {
  const nav = W.nav, out = { lava: 0, ice: 0, dust: 0, blocked: 0 };
  for (let i = 0; i < nav.n; i++) {
    const x = nav.pos[i * 3], y = nav.pos[i * 3 + 1], z = nav.pos[i * 3 + 2];
    const k = zoneXYZ(W, x, y, z);
    if (k === ZONE.LAVA) out.lava++; else if (k === ZONE.ICE) out.ice++; else if (k === ZONE.DUST) out.dust++;
    if (blockedXYZ(W, x, y, z, 0)) out.blocked++;
  }
  for (const k in out) out[k] /= nav.n;
  return out;
}

/** Why a generated world is not good enough, or '' if it is. */
function problems(W) {
  const nav = W.nav, def = defOf(W.id);
  if (nav.mainSize < 0.92 * nav.freeCount) return 'split';
  const sh = groundShares(W);
  W.shares = sh;
  if (W.id === 'cinder' && (sh.lava < 0.19 || sh.lava > 0.32)) return 'lava share';
  if (W.id === 'frost' && (sh.ice < 0.3 || sh.ice > 0.5)) return 'ice share';
  W.ringShare = ringShare(W);
  if (W.ringShare < def.ringMin) return 'rings';
  return '';
}

// ---- Making worlds ---------------------------------------------------------------------------------------

/** A string's 32-bit hash (FNV-1a). */
function hashStr(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * Builds the world `id` (a built-in or registered id; anything else gives 'standard') varied by `seed`.
 * Deterministic. The generator is retried with a derived seed until the world passes its checks
 * (the main walkable region holds nearly all free ground, ring shots stay possible, hazard
 * shares are in range), at most 10 times.
 */
export function createWorld(id, seed = 1) {
  if (!defOf(id)) id = 'standard';
  const def = defOf(id);
  const s0 = seed >>> 0;
  let w = null;
  for (let attempt = 0; attempt < 10; attempt++) {
    const g = { rng: (hashStr(id) ^ Math.imul(s0 + 1, 2654435761) ^ Math.imul(attempt, 40503)) >>> 0 };
    for (let i = 0; i < 4; i++) rand(g);
    w = { id, seed: s0, name: def.name, radius: def.radius, g0: def.g0, players: def.players.slice(), palette: { ...def.palette },
      features: [], cover: [], zones: [], moon: null, attempt };
    def.generate(g, w);
    setSpeeds(w);
    setMoon(w);
    buildTerrain(w);
    buildNav(w);
    w.problem = problems(w);
    if (!w.problem) break;
  }
  w.maxH = w.terrain.maxH;
  w.contactR = w.radius + w.maxH + C.ROCK_RADIUS;
  // How long a meteor takes to fall from METEOR_START_ALT to level ground (worked out with the
  // integrator's own step, for the threat finder's warning times).
  {
    let r = w.radius + C.METEOR_START_ALT, v = -C.METEOR_START_SPEED, t = 0;
    while (r > w.landR && t < 10) {
      const a0 = -w.mu / (r * r);
      r += v * C.DT + 0.5 * a0 * C.DT * C.DT;
      v += 0.5 * (a0 - w.mu / (r * r)) * C.DT;
      t += C.DT;
    }
    w.meteorFall = t;
  }
  w.key = `${id}:${s0}`;
  return w;
}

const cache = new Map();
let last = null;

/** The world for an id and seed, made once and kept (the last few are remembered). */
export function getWorld(id = 'standard', seed = 1) {
  if (last && last.id === id && last.seed === (seed >>> 0)) return last;
  const key = `${defOf(id) ? id : 'standard'}:${seed >>> 0}`;
  let w = cache.get(key);
  if (!w) {
    w = createWorld(id, seed);
    cache.set(key, w);
    if (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  last = w;
  return w;
}

/** The world named by a set of match rules ({ world, worldSeed }). */
export function worldOfRules(rules) {
  return rules ? getWorld(rules.world, rules.worldSeed) : getWorld('standard', 1);
}

/** The world a match state (or a client's view, which carries the rules) is played on. */
export function worldOf(s) {
  return worldOfRules(s && s.rules);
}
