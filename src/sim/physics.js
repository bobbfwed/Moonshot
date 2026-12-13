// Rock flight under inverse-square gravity: the one integrator everything uses (the host's
// simulation, the aiming preview, the bots, and clients carrying rocks forward between
// snapshots), the one contact test (ground, lava, the moon, escape), the orbit classifier, and
// the threat finder used by the radar warning and the bots. Every function takes the world
// (src/sim/worlds.js) and, where a moon may be moving, the sim time.
import { C } from './constants.js';
import { dot, len, cross, scale, tangentOf } from './vec.js';
import { heightXYZ, cellMaxHeight, zoneXYZ, height, ZONE } from './terrain.js';
import { moonAt, worldOf } from './worlds.js';

/** What a flying rock has run into (rockContact). */
export const CONTACT = Object.freeze({ NONE: 0, GROUND: 1, LAVA: 2, ESCAPE: 3, MOON: 4 });

const mA = [0, 0, 0];

/**
 * One velocity-Verlet step, in place: gravity from the planet (and the moon, if the world has
 * one, at sim time t and t + dt; `withMoon` false leaves it out: the moon does not pull players
 * in the air). Symplectic, so orbits keep their energy and do not spiral.
 */
export function rockStep(p, v, dt, W, t = 0, withMoon = true) {
  const mu = W.mu, moon = withMoon ? W.moon : null;
  let r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  let k = -mu / (r2 * Math.sqrt(r2));
  let ax = k * p[0], ay = k * p[1], az = k * p[2];
  if (moon) {
    moonAt(W, t, mA);
    const dx = p[0] - mA[0], dy = p[1] - mA[1], dz = p[2] - mA[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const km = -moon.mu / (d2 * Math.sqrt(d2));
    ax += km * dx; ay += km * dy; az += km * dz;
  }
  const h = 0.5 * dt * dt;
  p[0] += v[0] * dt + ax * h;
  p[1] += v[1] * dt + ay * h;
  p[2] += v[2] * dt + az * h;
  r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  k = -mu / (r2 * Math.sqrt(r2));
  let bx = k * p[0], by = k * p[1], bz = k * p[2];
  if (moon) {
    moonAt(W, t + dt, mA);
    const dx = p[0] - mA[0], dy = p[1] - mA[1], dz = p[2] - mA[2];
    const d2 = dx * dx + dy * dy + dz * dz;
    const km = -moon.mu / (d2 * Math.sqrt(d2));
    bx += km * dx; by += km * dy; bz += km * dz;
  }
  v[0] += 0.5 * (ax + bx) * dt;
  v[1] += 0.5 * (ay + by) * dt;
  v[2] += 0.5 * (az + bz) * dt;
}

/**
 * Has a rock at p (sim time t) met anything? The ground (a rock's centre within ROCK_RADIUS of
 * it: cover counts as ground), lava (ground in a lava zone), the moon, or the escape radius.
 * The terrain is only looked at when the rock is low enough to touch it. Makes no objects.
 */
export function rockContact(W, p, t) {
  const x = p[0], y = p[1], z = p[2];
  const r2 = x * x + y * y + z * z;
  if (r2 > W.escapeR * W.escapeR) return CONTACT.ESCAPE;
  if (W.moon) {
    moonAt(W, t, mA);
    const dx = x - mA[0], dy = y - mA[1], dz = z - mA[2];
    const lim = W.moon.radius + C.ROCK_RADIUS;
    if (dx * dx + dy * dy + dz * dz < lim * lim) return CONTACT.MOON;
  }
  if (r2 > W.contactR * W.contactR) return CONTACT.NONE;
  const r = Math.sqrt(r2);
  const ux = x / r, uy = y / r, uz = z / r;
  const top = W.radius + C.ROCK_RADIUS;
  if (r > top + cellMaxHeight(W, ux, uy, uz)) return CONTACT.NONE;
  if (r > top + heightXYZ(W, ux, uy, uz)) return CONTACT.NONE;
  return zoneXYZ(W, ux, uy, uz) === ZONE.LAVA ? CONTACT.LAVA : CONTACT.GROUND;
}

/** Writes the ground point below p (on the terrain) into `out`. */
export function groundBelow(W, p, out) {
  const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]) || 1;
  const x = p[0] / r, y = p[1] / r, z = p[2] / r;
  const g = W.radius + heightXYZ(W, x, y, z);
  out[0] = x * g; out[1] = y * g; out[2] = z * g;
  return out;
}

/** Orbital energy per unit mass (the planet's gravity only). */
export function specificEnergy(W, p, v) {
  return 0.5 * dot(v, v) - W.mu / len(p);
}

/**
 * Classifies an orbit analytically (planet only, level ground): 'land' if its periapsis is below
 * contact radius, 'escape' if it is unbound or its apoapsis passes the escape radius, else
 * 'orbit'.
 */
export function classifyOrbit(W, p, v) {
  const mu = W.mu;
  const E = specificEnergy(W, p, v);
  const h = len(cross(p, v));
  const e = Math.sqrt(Math.max(0, 1 + 2 * E * h * h / (mu * mu)));
  const rp = (h * h / mu) / (1 + e);
  if (rp <= W.landR && dot(p, v) < 0) return 'land';
  if (E >= 0) return 'escape';
  const a = -mu / (2 * E);
  if (a * (1 + e) > W.escapeR) return 'escape';
  if (rp <= W.landR) return 'land';
  return 'orbit';
}

const pp = [0, 0, 0], pv = [0, 0, 0];

/**
 * Predicts a rock's free flight with exactly the integrator and contact test the simulation uses.
 * p0, v0: start position and velocity. opts.t0 (sim time at the start, for the moon),
 * opts.duration (s), opts.sampleEvery (steps between stored points), opts.out (Float32Array for
 * xyz points; optional), opts.onStep(p, time, v) (optional; return true to stop early).
 * Returns { outcome: 'land'|'orbit'|'escape', lost: ''|'lava'|'moon'|'escape', count, landPoint,
 * landTime, endTime }. A rock that lands in lava is 'land' (it is lost there); one that hits the
 * moon is 'escape'.
 */
export function predictPath(W, p0, v0, opts = {}) {
  const duration = opts.duration != null ? opts.duration : C.PREDICT_TIME;
  const every = opts.sampleEvery || 2;
  const out = opts.out || null;
  const t0 = opts.t0 || 0;
  const cap = out ? Math.floor(out.length / 3) : 0;
  const p = pp, v = pv;
  p[0] = p0[0]; p[1] = p0[1]; p[2] = p0[2];
  v[0] = v0[0]; v[1] = v0[1]; v[2] = v0[2];
  let count = 0;
  if (count < cap) { out[0] = p[0]; out[1] = p[1]; out[2] = p[2]; count++; }
  const steps = Math.ceil(duration / C.DT - 1e-9);
  let outcome = null, lost = '', landPoint = null, landTime = -1, endTime = duration;
  for (let i = 1; i <= steps; i++) {
    rockStep(p, v, C.DT, W, t0 + (i - 1) * C.DT);
    const time = i * C.DT;
    let store = i % every === 0;
    let stop = false;
    if (opts.onStep && opts.onStep(p, time, v) === true) { endTime = time; outcome = 'stopped'; stop = true; store = true; }
    if (!stop) {
      const c = rockContact(W, p, t0 + time);
      if (c !== CONTACT.NONE) {
        stop = true; store = true; endTime = time;
        if (c === CONTACT.GROUND || c === CONTACT.LAVA) {
          outcome = 'land'; landTime = time;
          landPoint = groundBelow(W, p, [0, 0, 0]);
          if (c === CONTACT.LAVA) lost = 'lava';
        } else { outcome = 'escape'; lost = c === CONTACT.MOON ? 'moon' : 'escape'; }
      }
    }
    if (store && count < cap) { out[count * 3] = p[0]; out[count * 3 + 1] = p[1]; out[count * 3 + 2] = p[2]; count++; }
    if (stop) break;
  }
  if (outcome === null || outcome === 'stopped') outcome = classifyOrbit(W, p, v);
  return { outcome, lost, count, landPoint, landTime, endTime };
}

/** Where a throw leaves the hand: HAND_HEIGHT above the ground at unit u. */
export const handRadius = (W, u) => W.radius + height(W, u) + C.HAND_HEIGHT;

/** Launch position and velocity for a throw from a player standing at unit u. */
export function launchState(W, u, dir, speed) {
  const w = tangentOf(u, dir);
  return { p: scale(u, handRadius(W, u)), v: scale(w, speed), dir: w };
}

/**
 * The centre of a player's hit sphere, written into `out`. gh: the height of his feet above the
 * world's radius, when known (the host's players; it includes a jump's height); a client's view
 * player has alt instead (his feet's height above the ground, 0 unless in the air).
 */
export function bodyCentre(W, pl, out = [0, 0, 0]) {
  const r = W.radius + (pl.gh != null ? pl.gh : height(W, pl.u) + (pl.alt || 0)) + C.BODY_CENTRE_HEIGHT;
  out[0] = pl.u[0] * r; out[1] = pl.u[1] * r; out[2] = pl.u[2] * r;
  return out;
}

const tp = [0, 0, 0], tv = [0, 0, 0], bc = [0, 0, 0], gp = [0, 0, 0];

/**
 * Rocks predicted to pass within `radius` of a player's body centre within `horizon` seconds,
 * assuming the player stands still. Works on the host's state and on a client's view alike (both
 * carry the rules, so the world is known; or pass it). Returns
 * [{ rock (index), time, dist, at, vel, meteor }] in `out` (reused if given).
 */
export function findThreats(state, seat, horizon, radius, out = [], W = worldOf(state)) {
  out.length = 0;
  const pl = state.players[seat];
  if (!pl || !pl.alive) return out;
  bodyCentre(W, pl, bc);
  const r2max = radius * radius;
  const steps = Math.ceil(horizon / C.DT);
  const t0 = state.t || 0;
  // A splitter's parts (the host keeps them apart from the rocks, in state.frags) are threats too:
  // they are numbered after the rocks (index = rocks.length + part slot).
  const nr = state.rocks.length, nf = state.frags ? state.frags.length : 0;
  for (let k = 0; k < nr + nf; k++) {
    const rock = k < nr ? state.rocks[k] : state.frags[k - nr];
    if (rock.mode === 'flying') {
      // Quick reject: in `horizon` seconds a rock moves at most |v|T + g T^2 / 2 (gravity never
      // exceeds the surface value above the lowest ground), so far rocks cannot reach us.
      const sp = len(rock.v);
      const gmax = W.mu / ((W.radius - 2.5) * (W.radius - 2.5)) * 1.1;
      const reach = sp * horizon + 0.5 * gmax * horizon * horizon + radius;
      const ddx = rock.p[0] - bc[0], ddy = rock.p[1] - bc[1], ddz = rock.p[2] - bc[2];
      if (ddx * ddx + ddy * ddy + ddz * ddz > reach * reach) continue;
      tp[0] = rock.p[0]; tp[1] = rock.p[1]; tp[2] = rock.p[2];
      tv[0] = rock.v[0]; tv[1] = rock.v[1]; tv[2] = rock.v[2];
      let best = Infinity, bestT = 0, bx = 0, by = 0, bz = 0;
      for (let i = 0; i <= steps; i++) {
        if (i > 0) rockStep(tp, tv, C.DT, W, t0 + (i - 1) * C.DT);
        const time = i * C.DT;
        const dx = tp[0] - bc[0], dy = tp[1] - bc[1], dz = tp[2] - bc[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        const immune = rock.owner === seat && (t0 - rock.releaseT + time) < C.SELF_IMMUNE_TIME;
        if (!immune && d2 < best) { best = d2; bestT = time; bx = tp[0]; by = tp[1]; bz = tp[2]; }
        if (i > 0 && rockContact(W, tp, t0 + time) !== CONTACT.NONE) break;
      }
      if (best < r2max) {
        out.push({ rock: k, time: bestT, dist: Math.sqrt(best), at: [bx, by, bz], vel: rock.v.slice(), meteor: rock.meteor });
      }
    } else if (rock.mode === 'incoming' && rock.mp && rock.timer + W.meteorFall < horizon) {
      const g = W.radius + height(W, rock.mp);
      gp[0] = rock.mp[0] * g; gp[1] = rock.mp[1] * g; gp[2] = rock.mp[2] * g;
      const d = Math.hypot(gp[0] - bc[0], gp[1] - bc[1], gp[2] - bc[2]) - C.BODY_CENTRE_HEIGHT;
      if (d < radius + C.HIT_RADIUS) {
        out.push({ rock: k, time: rock.timer + W.meteorFall, dist: Math.max(0, d), at: gp.slice(),
          vel: scale(rock.mp, -C.METEOR_START_SPEED), meteor: true });
      }
    }
  }
  return out;
}
