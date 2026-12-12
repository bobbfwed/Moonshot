// Rock flight under inverse-square gravity: the one integrator everything uses (the host's
// simulation, the aiming preview, the bots, and clients carrying rocks forward between
// snapshots), the orbit classifier for the power gauge, and the threat finder used by the
// radar warning and the bots.
import { C, MU, R0, LAND_R } from './constants.js';
import { dot, len, cross, scale, dist, tangentOf } from './vec.js';

/**
 * One velocity-Verlet step under a = -MU * p / |p|^3, in place. Symplectic, so orbits keep their
 * energy and do not spiral.
 */
export function rockStep(p, v, dt) {
  let r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  let k = -MU / (r2 * Math.sqrt(r2));
  const ax = k * p[0], ay = k * p[1], az = k * p[2];
  const h = 0.5 * dt * dt;
  p[0] += v[0] * dt + ax * h;
  p[1] += v[1] * dt + ay * h;
  p[2] += v[2] * dt + az * h;
  r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  k = -MU / (r2 * Math.sqrt(r2));
  v[0] += 0.5 * (ax + k * p[0]) * dt;
  v[1] += 0.5 * (ay + k * p[1]) * dt;
  v[2] += 0.5 * (az + k * p[2]) * dt;
}

/** Orbital energy per unit mass. */
export function specificEnergy(p, v) {
  return 0.5 * dot(v, v) - MU / len(p);
}

/**
 * Classifies an orbit analytically: 'land' if its periapsis is below contact radius, 'escape' if
 * it is unbound or its apoapsis passes ESCAPE_R, else 'orbit'.
 */
export function classifyOrbit(p, v) {
  const E = specificEnergy(p, v);
  const h = len(cross(p, v));
  const e = Math.sqrt(Math.max(0, 1 + 2 * E * h * h / (MU * MU)));
  const rp = (h * h / MU) / (1 + e);
  if (rp <= LAND_R && dot(p, v) < 0) return 'land';
  if (E >= 0) return 'escape';
  const a = -MU / (2 * E);
  if (a * (1 + e) > C.ESCAPE_R) return 'escape';
  if (rp <= LAND_R) return 'land';
  return 'orbit';
}

/**
 * Predicts a rock's free flight with exactly the integrator the simulation uses.
 * p0, v0: start position and velocity. opts.duration (s), opts.sampleEvery (steps between
 * stored points), opts.out (Float32Array for xyz points; optional), opts.onStep(p, time)
 * (optional; return true to stop early).
 * Returns { outcome: 'land'|'orbit'|'escape', count, landPoint, landTime, endTime }.
 */
export function predictPath(p0, v0, opts = {}) {
  const duration = opts.duration != null ? opts.duration : C.PREDICT_TIME;
  const every = opts.sampleEvery || 2;
  const out = opts.out || null;
  const cap = out ? Math.floor(out.length / 3) : 0;
  const p = [p0[0], p0[1], p0[2]];
  const v = [v0[0], v0[1], v0[2]];
  let count = 0;
  const put = () => {
    if (count < cap) {
      out[count * 3] = p[0]; out[count * 3 + 1] = p[1]; out[count * 3 + 2] = p[2];
      count++;
    }
  };
  put();
  const steps = Math.ceil(duration / C.DT - 1e-9);
  let outcome = null, landPoint = null, landTime = -1, endTime = duration;
  for (let i = 1; i <= steps; i++) {
    rockStep(p, v, C.DT);
    const time = i * C.DT;
    if (opts.onStep && opts.onStep(p, time) === true) { put(); endTime = time; outcome = 'stopped'; break; }
    const r = len(p);
    if (r <= LAND_R) {
      put();
      outcome = 'land';
      landPoint = scale(p, C.R / r);
      landTime = time; endTime = time;
      break;
    }
    if (r > C.ESCAPE_R) { put(); outcome = 'escape'; endTime = time; break; }
    if (i % every === 0) put();
  }
  if (outcome === null || outcome === 'stopped') outcome = classifyOrbit(p, v);
  return { outcome, count, landPoint, landTime, endTime };
}

/** Launch position and velocity for a throw from a player standing at unit u. */
export function launchState(u, dir, speed) {
  const w = tangentOf(u, dir);
  return { p: scale(u, R0), v: scale(w, speed), dir: w };
}

/** How long a meteor takes to fall from METEOR_START_ALT (worked out once with the integrator). */
export const METEOR_FALL_TIME = (() => {
  const p = [0, 0, C.R + C.METEOR_START_ALT], v = [0, 0, -C.METEOR_START_SPEED];
  let t = 0;
  while (p[2] > LAND_R && t < 10) { rockStep(p, v, C.DT); t += C.DT; }
  return t;
})();

/** Centre of a player's hit sphere. */
export const bodyCentre = (pl) => scale(pl.u, C.R + C.BODY_CENTRE_HEIGHT);

const tp = [0, 0, 0], tv = [0, 0, 0];

/**
 * Rocks predicted to pass within `radius` of a player's body centre within `horizon` seconds,
 * assuming the player stands still. Works on the host's state and on a client's view alike.
 * Returns [{ rock (index), time, dist, at, vel, meteor }] in `out` (reused if given).
 */
export function findThreats(state, seat, horizon, radius, out = []) {
  out.length = 0;
  const pl = state.players[seat];
  if (!pl || !pl.alive) return out;
  const bc = bodyCentre(pl);
  const r2max = radius * radius;
  const steps = Math.ceil(horizon / C.DT);
  for (let k = 0; k < state.rocks.length; k++) {
    const rock = state.rocks[k];
    if (rock.mode === 'flying') {
      // Quick reject: in `horizon` seconds a rock moves at most |v|T + G0 T^2 / 2 (gravity never
      // exceeds G0 above the surface), so far rocks cannot reach us.
      const sp = len(rock.v);
      const reach = sp * horizon + 0.5 * C.G0 * horizon * horizon + radius;
      const ddx = rock.p[0] - bc[0], ddy = rock.p[1] - bc[1], ddz = rock.p[2] - bc[2];
      if (ddx * ddx + ddy * ddy + ddz * ddz > reach * reach) continue;
      tp[0] = rock.p[0]; tp[1] = rock.p[1]; tp[2] = rock.p[2];
      tv[0] = rock.v[0]; tv[1] = rock.v[1]; tv[2] = rock.v[2];
      let best = Infinity, bestT = 0, bx = 0, by = 0, bz = 0;
      for (let i = 0; i <= steps; i++) {
        if (i > 0) rockStep(tp, tv, C.DT);
        const time = i * C.DT;
        const dx = tp[0] - bc[0], dy = tp[1] - bc[1], dz = tp[2] - bc[2];
        const d2 = dx * dx + dy * dy + dz * dz;
        const immune = rock.owner === seat && (state.t - rock.releaseT + time) < C.SELF_IMMUNE_TIME;
        if (!immune && d2 < best) { best = d2; bestT = time; bx = tp[0]; by = tp[1]; bz = tp[2]; }
        const r2 = tp[0] * tp[0] + tp[1] * tp[1] + tp[2] * tp[2];
        if (r2 <= LAND_R * LAND_R || r2 > C.ESCAPE_R * C.ESCAPE_R) break;
      }
      if (best < r2max) {
        out.push({ rock: k, time: bestT, dist: Math.sqrt(best), at: [bx, by, bz], vel: rock.v.slice(), meteor: rock.meteor });
      }
    } else if (rock.mode === 'incoming' && rock.mp && rock.timer + METEOR_FALL_TIME < horizon) {
      const ground = scale(rock.mp, C.R);
      const d = dist(ground, scale(pl.u, C.R));
      if (d < radius + C.HIT_RADIUS) {
        out.push({ rock: k, time: rock.timer + METEOR_FALL_TIME, dist: d, at: ground,
          vel: scale(rock.mp, -C.METEOR_START_SPEED), meteor: true });
      }
    }
  }
  return out;
}
