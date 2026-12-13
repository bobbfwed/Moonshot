// Walking over terrain, one fixed step at a time. The host moves every player with walkStep(),
// and a client predicts its own player with the very same functions, so prediction matches the
// host. A walker is any object with:
//   u [3]        unit vector to the feet (changed in place)
//   vel [3]      velocity along the ground (units/s; it matters on ice, where walkers slide)
//   facing [3]   unit tangent the walker faces
//   mdir [3]     storage for the direction of movement; moveDir is mdir while moving, else null
//   target       final walk target (unit vector) or null; path, pathI: the waypoints to it
//   aiming       true while standing to aim (no walking)
//   gh           height of the feet above the world's radius: the ground's, unless in the air
//   air, fp, fv  in the air, and the feet's position and velocity there; jumpTick: no jump before it
// Rules: slopes slow a walker uphill (to SLOPE_FLOOR) and speed him a little downhill; dust slows
// him; on ice he keeps his momentum (velocity changes at most ICE_ACCEL) and slides past his
// target; cover and lava stop him (he turns along them, or stops). Nothing here makes objects
// per step; setWalkTarget() makes a path when a command is applied.
// A path that goes round something is planned again every REPLAN_EVERY steps from the feet and
// target rounded as a snapshot rounds them (the host sends a snapshot on those very steps), so a
// client starting its prediction from a snapshot plans exactly the path the host is following.
// Jumps (0.0.07) are here too, for the same reason: a walker in the air (air true) is a body under
// the planet's gravity (the moon does not pull players), integrated like a rock from its feet
// fp [3] and velocity fv [3]; gh is then the feet's height above the world's radius, so everything
// that adds a height to gh (the hand, the body centre) follows him up. He lands where his feet
// meet the ground; on cover he slides to the nearest free ground; in lava he is put on the nearest
// free ground too (what that costs is the rules' business: airStep says which happened).
import { C, ticksFor } from './constants.js';
import { height, zoneAt, blockedXYZ, findPath, freePoint, slopeAlong, onCover, ZONE } from './terrain.js';
import { rockStep } from './physics.js';

/** What a step in the air ended with (airStep, walkStep). */
export const AIR = Object.freeze({ NONE: 0, FLYING: 1, LANDED: 2, COVER: 3, LAVA: 4 });

/** Turns tried (radians) when the next step would enter cover or lava. */
const TURNS = [0.5, -0.5, 1.0, -1.0, 1.5, -1.5];

/** Starts a walk to unit `target` (moved off cover or lava first): plans the path. Returns the target used. */
export function setWalkTarget(W, wk, target) {
  // A little clear of the edge, so the rounded copy a snapshot carries is free ground too.
  const t = blockedXYZ(W, target[0], target[1], target[2], 0) ? freePoint(W, target, C.TARGET_CLEAR) : [target[0], target[1], target[2]];
  wk.target = t;
  wk.path = findPath(W, wk.u, t);
  wk.pathI = 0;
  wk.aiming = false;
  return t;
}

const r4 = (x) => Math.round(x * 10000) / 10000;
/** A vector rounded as a snapshot rounds it, then made unit length again (into `out`). */
function r4unit(v, out) {
  const x = r4(v[0]), y = r4(v[1]), z = r4(v[2]);
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return out;
}
const ru = [0, 0, 0], rt = [0, 0, 0];

/**
 * Plans the path again from the rounded feet to the rounded target (see the top of this file).
 * findPath copies what it keeps, so the two scratch vectors can be reused (a client does this
 * every frame while walking: no objects are made when the path is already known).
 */
function replan(W, wk) {
  wk.path = findPath(W, r4unit(wk.u, ru), r4unit(wk.target, rt));
  wk.pathI = 0;
}

/** Ends any walk (a walker on ice keeps sliding). */
export function stopWalk(wk) {
  wk.target = null;
  wk.path = null;
  wk.pathI = 0;
}

/** A fresh walker record (for a client's prediction; players carry the same fields). */
export function makeWalker() {
  return { u: [0, 0, 1], vel: [0, 0, 0], facing: [1, 0, 0], mdir: [1, 0, 0], moveDir: null, target: null, path: null, pathI: 0, aiming: false, gh: 0,
    air: false, fp: [0, 0, 0], fv: [0, 0, 0], jumpTick: -1e9 };
}

// ---- Jumps ------------------------------------------------------------------------------------

/**
 * The launch velocity of a jump with `charge` (0..1) from where the walker stands, written into
 * `out`: an upward speed that lifts the feet JUMP_APEX above the ground (exact under inverse-square
 * gravity, from the feet's radius), plus the walking velocity and up to JUMP_CHARGE_SPEED along the
 * heading (the way he walks, or faces when still); the forward part is cut so the whole speed stays
 * under JUMP_MAX_RING of the world's ring speed. Makes no objects.
 */
export function jumpVelocity(W, wk, charge, out) {
  const u = wk.u, vel = wk.vel;
  const r1 = W.radius + wk.gh;
  const up = Math.sqrt(Math.max(0, 2 * W.mu * (1 / r1 - 1 / (r1 + C.JUMP_APEX))));
  const sp = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
  let hx, hy, hz;
  if (sp > 0.05) { hx = vel[0] / sp; hy = vel[1] / sp; hz = vel[2] / sp; } else { hx = wk.facing[0]; hy = wk.facing[1]; hz = wk.facing[2]; }
  const c = Math.max(0, Math.min(1, charge || 0)) * C.JUMP_CHARGE_SPEED;
  let fx = vel[0] + hx * c, fy = vel[1] + hy * c, fz = vel[2] + hz * c;
  // Along the ground only (the heading and the velocity are tangents; this removes any rounding).
  const d = fx * u[0] + fy * u[1] + fz * u[2];
  fx -= u[0] * d; fy -= u[1] * d; fz -= u[2] * d;
  const cap = C.JUMP_MAX_RING * W.ring;
  const fMax = Math.sqrt(Math.max(0, cap * cap - up * up));
  const fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (fl > fMax) { const k = fMax / fl; fx *= k; fy *= k; fz *= k; }
  out[0] = fx + u[0] * up; out[1] = fy + u[1] * up; out[2] = fz + u[2] * up;
  return out;
}

/** Puts a walker in the air with velocity (vx, vy, vz) from where he stands: no walking until he lands. */
export function launch(W, wk, vx, vy, vz) {
  const r = W.radius + wk.gh;
  wk.fp[0] = wk.u[0] * r; wk.fp[1] = wk.u[1] * r; wk.fp[2] = wk.u[2] * r;
  wk.fv[0] = vx; wk.fv[1] = vy; wk.fv[2] = vz;
  wk.air = true;
  stopWalk(wk);
  wk.aiming = false;
  wk.moveDir = null;
}

const jv = [0, 0, 0];
/** A jump with `charge` (0..1) starts now. */
export function startJump(W, wk, charge) {
  jumpVelocity(W, wk, charge, jv);
  launch(W, wk, jv[0], jv[1], jv[2]);
}

/**
 * How long a standing hop from level ground takes to reach its top on world W (s), flown with the
 * integrator once and kept on the world: the ring shot it clears should pass then.
 */
export function hopApexTime(W) {
  if (W.hopApexT) return W.hopApexT;
  const wk = makeWalker();
  wk.u = [0, 0, 1]; wk.gh = 0;
  startJump(W, wk, 0);
  let t = 0;
  while (t < 5 && wk.fv[0] * wk.u[0] + wk.fv[1] * wk.u[1] + wk.fv[2] * wk.u[2] > 0) { rockStep(wk.fp, wk.fv, C.DT, W, 0, false); t += C.DT; const r = Math.hypot(...wk.fp); wk.u[0] = wk.fp[0] / r; wk.u[1] = wk.fp[1] / r; wk.u[2] = wk.fp[2] / r; }
  W.hopApexT = t;
  return t;
}

/** True if the walker could start a jump at step `tick` (on the ground, the landing's pause over). */
export const canJumpAt = (wk, tick) => !wk.air && tick >= wk.jumpTick;

/**
 * One step in the air: gravity (the planet's only), then has he landed? Feet at or below the ground
 * while coming down: he stands there, still, his walk cleared; on cover he slides to the nearest free
 * ground first, in lava he is put on the nearest free ground. He may jump again JUMP_COOLDOWN after
 * landing (at step `tick`). Returns AIR.FLYING, LANDED, COVER or LAVA.
 */
export function airStep(W, wk, dt, tick = 0) {
  const p = wk.fp, v = wk.fv;
  rockStep(p, v, dt, W, 0, false);
  const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]) || 1;
  const u = wk.u;
  u[0] = p[0] / r; u[1] = p[1] / r; u[2] = p[2] / r;
  wk.gh = r - W.radius;
  fixFacing(wk);
  const g = height(W, u);
  if (wk.gh > g || v[0] * u[0] + v[1] * u[1] + v[2] * u[2] > 0) return AIR.FLYING;
  let code = AIR.LANDED;
  if (zoneAt(W, u) === ZONE.LAVA) code = AIR.LAVA;
  else if (onCover(W, u)) code = AIR.COVER;
  if (code !== AIR.LANDED) {
    const f = freePoint(W, u, C.JUMP_LAND_CLEAR);
    u[0] = f[0]; u[1] = f[1]; u[2] = f[2];
  }
  wk.air = false;
  wk.gh = height(W, u);
  v[0] = 0; v[1] = 0; v[2] = 0;
  wk.vel[0] = 0; wk.vel[1] = 0; wk.vel[2] = 0;
  stopWalk(wk);
  wk.moveDir = null;
  wk.jumpTick = tick + ticksFor(C.JUMP_COOLDOWN);
  fixFacing(wk);
  return code;
}

/**
 * Where a jump of `charge` from the walker's place would go, without moving him: the flight is
 * flown with airStep on a copy (scratch `tmp`, a walker from makeWalker), stepping C.DT. Writes up
 * to out.length / 3 feet positions (one every `every` steps) into `out` and the landing point (unit)
 * into `land`. Returns { count, code, time } in `res` (reused). For the aiming arc of a jump and for
 * the computer players.
 */
export function predictJump(W, wk, charge, tmp, out, land, res, every = 2, vel = null) {
  tmp.u[0] = wk.u[0]; tmp.u[1] = wk.u[1]; tmp.u[2] = wk.u[2];
  tmp.vel[0] = wk.vel[0]; tmp.vel[1] = wk.vel[1]; tmp.vel[2] = wk.vel[2];
  tmp.facing[0] = wk.facing[0]; tmp.facing[1] = wk.facing[1]; tmp.facing[2] = wk.facing[2];
  tmp.gh = wk.gh; tmp.target = null; tmp.path = null; tmp.aiming = false;
  if (vel) launch(W, tmp, vel[0], vel[1], vel[2]); else startJump(W, tmp, charge);
  const cap = out ? Math.floor(out.length / 3) : 0;
  let count = 0, code = AIR.FLYING, i = 0;
  if (count < cap) { out[0] = tmp.fp[0]; out[1] = tmp.fp[1]; out[2] = tmp.fp[2]; count++; }
  const max = Math.ceil(12 / C.DT);
  while (code === AIR.FLYING && i < max) {
    i++;
    code = airStep(W, tmp, C.DT, 0);
    if (count < cap && (i % every === 0 || code !== AIR.FLYING)) {
      const r = W.radius + tmp.gh;
      out[count * 3] = tmp.u[0] * r; out[count * 3 + 1] = tmp.u[1] * r; out[count * 3 + 2] = tmp.u[2] * r;
      count++;
    }
  }
  land[0] = tmp.u[0]; land[1] = tmp.u[1]; land[2] = tmp.u[2];
  res.count = count; res.code = code; res.time = i * C.DT;
  return res;
}

/** Keeps a walker's facing a unit tangent at its feet. */
function fixFacing(wk) {
  const u = wk.u, f = wk.facing;
  const d = f[0] * u[0] + f[1] * u[1] + f[2] * u[2];
  let x = f[0] - u[0] * d, y = f[1] - u[1] * d, z = f[2] - u[2] * d;
  let l = Math.sqrt(x * x + y * y + z * z);
  if (l < 1e-6) {
    // Any tangent will do.
    const ax = Math.abs(u[0]) < 0.9;
    x = ax ? 0 : -u[2]; y = ax ? u[2] : 0; z = ax ? -u[1] : u[0];
    l = Math.sqrt(x * x + y * y + z * z) || 1;
  }
  f[0] = x / l; f[1] = y / l; f[2] = z / l;
}

/**
 * One step of dt seconds: toward the current waypoint at the speed the ground allows, sliding
 * on ice, turning along cover and lava. Arrives exactly on the target off ice. `tick` is the
 * step's number (paths round obstacles are planned again on every REPLAN_EVERY-th).
 */
export function walkStep(W, wk, dt, tick = -1) {
  if (wk.air) return airStep(W, wk, dt, tick);
  walkGround(W, wk, dt, tick);
  return AIR.NONE;
}

/** walkStep on the ground. */
function walkGround(W, wk, dt, tick) {
  const u = wk.u, vel = wk.vel, R = W.radius;
  if (wk.target && tick >= 0 && tick % C.REPLAN_EVERY === 0 && wk.path && wk.path.length > 1) replan(W, wk);
  wk.moveDir = null;
  const zone = zoneAt(W, u);
  const ice = zone === ZONE.ICE;
  let dx = 0, dy = 0, dz = 0, want = 0;
  if (wk.target && !wk.aiming) {
    const path = wk.path;
    let wp = path && wk.pathI < path.length ? path[wk.pathI] : wk.target;
    let last = !path || wk.pathI >= path.length - 1;
    let dd = Math.max(-1, Math.min(1, u[0] * wp[0] + u[1] * wp[1] + u[2] * wp[2]));
    if (!last && Math.acos(dd) * R <= C.WAYPOINT_REACH) {
      wk.pathI++;
      wp = path[wk.pathI];
      last = wk.pathI >= path.length - 1;
      dd = Math.max(-1, Math.min(1, u[0] * wp[0] + u[1] * wp[1] + u[2] * wp[2]));
    }
    const left = Math.acos(dd) * R;
    let tx = wp[0] - u[0] * dd, ty = wp[1] - u[1] * dd, tz = wp[2] - u[2] * dd;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    if (tl > 1e-9) { dx = tx / tl; dy = ty / tl; dz = tz / tl; } else { dx = wk.facing[0]; dy = wk.facing[1]; dz = wk.facing[2]; }
    const grade = slopeAlong(W, u, wk.gh, dx, dy, dz);
    let f = grade > 0 ? Math.max(C.SLOPE_FLOOR, 1 - C.SLOPE_UP * grade) : Math.min(C.SLOPE_CEIL, 1 - C.SLOPE_DOWN * grade);
    if (zone === ZONE.DUST) f *= C.DUST_SPEED;
    want = C.WALK_SPEED * f;
    if (last) {
      if (ice) {
        if (left <= C.ICE_ARRIVE) { stopWalk(wk); want = 0; }
      } else if (left <= want * dt || left <= C.ARRIVE_NEAR) {
        u[0] = wp[0]; u[1] = wp[1]; u[2] = wp[2];
        vel[0] = 0; vel[1] = 0; vel[2] = 0;
        stopWalk(wk);
        wk.gh = height(W, u);
        fixFacing(wk);
        return;
      }
    }
  }
  if (ice) {
    let ex = dx * want - vel[0], ey = dy * want - vel[1], ez = dz * want - vel[2];
    const el = Math.sqrt(ex * ex + ey * ey + ez * ez), lim = C.ICE_ACCEL * dt;
    if (el > lim) { const k = lim / el; ex *= k; ey *= k; ez *= k; }
    vel[0] += ex; vel[1] += ey; vel[2] += ez;
  } else {
    vel[0] = dx * want; vel[1] = dy * want; vel[2] = dz * want;
  }
  const vd = vel[0] * u[0] + vel[1] * u[1] + vel[2] * u[2];
  vel[0] -= u[0] * vd; vel[1] -= u[1] * vd; vel[2] -= u[2] * vd;
  let sp = Math.sqrt(vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
  if (sp < 1e-6) {
    vel[0] = 0; vel[1] = 0; vel[2] = 0;
    if (want > 0 && !wk.aiming) { wk.facing[0] = dx; wk.facing[1] = dy; wk.facing[2] = dz; }
    fixFacing(wk);
    return;
  }
  let mx = vel[0] / sp, my = vel[1] / sp, mz = vel[2] / sp;
  const a = sp * dt / R, cs = Math.cos(a), sn = Math.sin(a);
  if (blockedXYZ(W, u[0] * cs + mx * sn, u[1] * cs + my * sn, u[2] * cs + mz * sn, 0)) {
    // Something in the way: turn along it if a nearby heading is free, else stop.
    let ok = false;
    const cx = u[1] * mz - u[2] * my, cy = u[2] * mx - u[0] * mz, cz = u[0] * my - u[1] * mx; // u x m
    for (let i = 0; i < TURNS.length && !ok; i++) {
      const c = Math.cos(TURNS[i]), s = Math.sin(TURNS[i]);
      const qx = mx * c + cx * s, qy = my * c + cy * s, qz = mz * c + cz * s;
      if (!blockedXYZ(W, u[0] * cs + qx * sn, u[1] * cs + qy * sn, u[2] * cs + qz * sn, 0)) { mx = qx; my = qy; mz = qz; ok = true; }
    }
    if (!ok) {
      vel[0] = 0; vel[1] = 0; vel[2] = 0;
      fixFacing(wk);
      return;
    }
    if (ice) sp *= 0.5;
  }
  // Move along the great circle; the heading is carried along with it.
  let nx = u[0] * cs + mx * sn, ny = u[1] * cs + my * sn, nz = u[2] * cs + mz * sn;
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
  nx /= nl; ny /= nl; nz /= nl;
  let hx = mx * cs - u[0] * sn, hy = my * cs - u[1] * sn, hz = mz * cs - u[2] * sn;
  const hl = Math.sqrt(hx * hx + hy * hy + hz * hz) || 1;
  hx /= hl; hy /= hl; hz /= hl;
  u[0] = nx; u[1] = ny; u[2] = nz;
  vel[0] = hx * sp; vel[1] = hy * sp; vel[2] = hz * sp;
  const md = wk.mdir;
  md[0] = hx; md[1] = hy; md[2] = hz;
  wk.moveDir = md;
  if (!wk.aiming) {
    if (want > 0) { wk.facing[0] = dx; wk.facing[1] = dy; wk.facing[2] = dz; } else { wk.facing[0] = hx; wk.facing[1] = hy; wk.facing[2] = hz; }
  }
  wk.gh = height(W, u);
  fixFacing(wk);
}

/** Steps a walker over whole steps from sim time a to sim time b (for a client's prediction). */
export function walkBetween(W, wk, a, b) {
  const k0 = Math.round(a / C.DT), n = Math.round(b / C.DT) - k0;
  for (let i = 0; i < n; i++) walkStep(W, wk, C.DT, k0 + i);
}

/**
 * Sets a walker up from what a snapshot says (feet, walk target, aiming) for a client's
 * prediction, with a velocity estimated from the feet one snapshot earlier (uPrev, dtPrev s
 * before): it matters only on ice. The path to the target is planned from here (cached).
 */
export function walkerFrom(W, wk, u, target, aiming, uPrev, dtPrev, air = null) {
  wk.u[0] = u[0]; wk.u[1] = u[1]; wk.u[2] = u[2];
  wk.gh = height(W, wk.u);
  wk.aiming = !!aiming;
  wk.vel[0] = 0; wk.vel[1] = 0; wk.vel[2] = 0;
  wk.air = false;
  wk.jumpTick = -1e9;
  if (air) {
    // In the air (the snapshot's height above the ground and velocity): flown on from here.
    wk.gh += air.alt;
    const r = W.radius + wk.gh;
    wk.fp[0] = u[0] * r; wk.fp[1] = u[1] * r; wk.fp[2] = u[2] * r;
    wk.fv[0] = air.v[0]; wk.fv[1] = air.v[1]; wk.fv[2] = air.v[2];
    wk.air = true;
    stopWalk(wk);
    wk.aiming = false;
    return wk;
  }
  if (uPrev && dtPrev > 0 && zoneAt(W, wk.u) === ZONE.ICE) {
    const k = W.radius / dtPrev;
    let vx = (u[0] - uPrev[0]) * k, vy = (u[1] - uPrev[1]) * k, vz = (u[2] - uPrev[2]) * k;
    const d = vx * u[0] + vy * u[1] + vz * u[2];
    vx -= u[0] * d; vy -= u[1] * d; vz -= u[2] * d;
    if (Math.sqrt(vx * vx + vy * vy + vz * vz) < C.WALK_SPEED * 1.5) { wk.vel[0] = vx; wk.vel[1] = vy; wk.vel[2] = vz; }
  }
  if (target) {
    wk.target = target;
    replan(W, wk); // the same plan the host made on this snapshot's step
  } else stopWalk(wk);
  return wk;
}
