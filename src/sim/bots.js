// Bot players. The simulation calls botInput() every step for each bot seat; it returns the
// same kind of plain input a person's commands produce (walk target, aim, throw), so bots play
// by exactly the same rules, and walk by the same paths. A bot's memory lives in the match state
// (player.bot) and its random numbers come from its own seeded generator, so bots are
// deterministic too. They aim with the shared integrator and contact test, so they know the
// terrain and the moon, and prefer shots that actually arrive.
import { C } from './constants.js';
import { rand, randGauss, randUnit, norm, len, scale, add, cross, dot, tangentOf, tangentToward,
  slide, anyPerp, surfaceDist } from './vec.js';
import { rockStep, rockContact, findThreats, CONTACT } from './physics.js';
import { height, blockedAt, nearestNode } from './terrain.js';

/** Bot tuning. Speeds are shares of the world's ring speed. */
export const BOT = Object.freeze({
  REACTION_MIN: 0.3,          // s before a bot reacts to a threat it noticed
  REACTION_MAX: 0.5,
  THINK_MIN: 0.35,            // s between decisions
  THINK_MAX: 0.55,
  THREAT_HORIZON: 1.5,        // look-ahead for dodging (s)
  THREAT_RADIUS: 1.0,
  THREAT_CHECK_EVERY: 0.1,
  DODGE_TIME: 0.9,            // s spent sidestepping
  AIM_MIN: 0.55,              // s spent visibly aiming before release
  AIM_MAX: 0.95,
  SEARCH_SPEEDS: 12,          // coarse power values searched along the direct line
  SEARCH_TOP: 1.05,           // ...up to this share of ring speed (drops and near-circular shots)
  REVERSE: [0.985, 1.0, 1.015, 1.03], // ring-ish speeds tried the long way round
  REFINE_ITERS: 6,
  ACCEPT_MISS: 1.3,           // throw only if the best predicted pass is this close
  SPEED_NOISE: 0.012,         // relative sd of power error
  ANGLE_NOISE: 0.035,         // sd of aim direction error (rad, about 2 degrees)
  TARGET_LEAD_MAX: 1.5,       // s of target movement the bot extrapolates
  GRAB_SECOND_DIST: 3.5,      // fetch a 2nd rock first if one is this close
  APPROACH_STEP: 4,           // units to walk toward a target that is out of reach
  LEADER_WEIGHT: 3,           // preference for targets with more lives
  EVAL_STOP_MARGIN: 4,        // stop evaluating a candidate throw once it is this much past its best pass
  EVAL_TIME: 9,               // s of flight looked at per candidate
  FIRST_THINK_MIN: 0.6,
  FIRST_THINK_MAX: 1.6,
  STUCK_TIME: 2.5,            // walking but moved less than STUCK_DIST in this long: go elsewhere
  STUCK_DIST: 0.4,
  IDLE_TIME: 3,               // nothing to do for this long: wander a little
  SHELTER_DEPTH: -1.3,        // ground this low hides from ring shots...
  SHELTER_RANGE: 4.5,         // ...and is worth running to if this close (units)
  SHELTER_CHANCE: 0.5,        // share of threats met by running for shelter (when there is one)
});

/** A fresh bot brain for a seat, starting to think a moment after time t0. */
export function createBot(seat, seed, t0 = 0, opts = {}) {
  const bot = {
    seat,
    rng: ((seed >>> 0) * 2246822519 + (seat + 1) * 3266489917) >>> 0,
    skill: opts.skill != null ? opts.skill : 1, // multiplies aim noise (1 = default)
    nextThink: 0,
    nextThreatCheck: 0,
    plan: null,             // { dir, speed, miss, target } while aiming
    aimUntil: 0,
    dodgeAt: -1,
    dodgeDir: null,
    dodgeUntil: 0,
    goal: null,             // current walk target (unit vector)
    mayPlan: true,          // false when this step's throw-search budget is spent
    plannedAt: -1,
    lastU: null,            // where it was when it last checked for being stuck, and when
    lastUT: t0,
    busyT: t0,              // the last time it had something to do
  };
  bot.nextThink = t0 + BOT.FIRST_THINK_MIN + rand(bot) * (BOT.FIRST_THINK_MAX - BOT.FIRST_THINK_MIN);
  return bot;
}

const ex = [0, 0, 0];

/**
 * Where a player will likely be after `tau` seconds (unit vector, into `out`), from its current
 * movement only, extrapolated at most TARGET_LEAD_MAX seconds.
 */
function extrapolateInto(W, pl, tau, out) {
  out[0] = pl.u[0]; out[1] = pl.u[1]; out[2] = pl.u[2];
  if (!pl.moveDir) return out;
  const sp = pl.vel ? Math.sqrt(pl.vel[0] * pl.vel[0] + pl.vel[1] * pl.vel[1] + pl.vel[2] * pl.vel[2]) : C.WALK_SPEED;
  let d = sp * Math.min(tau, BOT.TARGET_LEAD_MAX);
  if (pl.target) d = Math.min(d, surfaceDist(pl.u, pl.target, W.radius));
  const a = d / W.radius, c = Math.cos(a), s = Math.sin(a), m = pl.moveDir;
  const x = out[0] * c + m[0] * s, y = out[1] * c + m[1] * s, z = out[2] * c + m[2] * s;
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return out;
}

const ep = [0, 0, 0], ev = [0, 0, 0];

/** Closest predicted pass of a throw (dir, speed) from `me` to player `tg`, flight stopped by anything it hits. */
function evalThrow(W, me, tg, dir, speed, t0) {
  const w = tangentOf(me.u, dir);
  const hr = W.radius + me.gh + C.HAND_HEIGHT;
  ep[0] = me.u[0] * hr; ep[1] = me.u[1] * hr; ep[2] = me.u[2] * hr;
  ev[0] = w[0] * speed; ev[1] = w[1] * speed; ev[2] = w[2] * speed;
  let best = Infinity, lastTau = -1, bx = 0, by = 0, bz = 0;
  const steps = Math.ceil(BOT.EVAL_TIME / C.DT);
  for (let i = 1; i <= steps; i++) {
    rockStep(ep, ev, C.DT, W, t0 + (i - 1) * C.DT);
    const time = i * C.DT;
    if (time - lastTau > 0.05) {
      extrapolateInto(W, tg, time, ex);
      const br = W.radius + height(W, ex) + C.BODY_CENTRE_HEIGHT;
      bx = ex[0] * br; by = ex[1] * br; bz = ex[2] * br;
      lastTau = time;
    }
    const dx = ep[0] - bx, dy = ep[1] - by, dz = ep[2] - bz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < best) best = d;
    // Past the closest approach and clearly receding: the rest of this flight cannot beat it.
    if (d > best + BOT.EVAL_STOP_MARGIN) break;
    if (rockContact(W, ep, t0 + time) !== CONTACT.NONE) break;
  }
  return best;
}

/** Searches throw powers along the direct line (and ring shots the long way); returns the best plan. */
function planThrow(W, me, tg, t0) {
  let dir = tangentToward(me.u, tg.u);
  const lo = W.minThrow, top = W.ring * BOT.SEARCH_TOP;
  let bestS = lo, bestD = Infinity, bestDir = dir;
  const n = BOT.SEARCH_SPEEDS;
  for (let k = 0; k < n; k++) {
    // sqrt spacing: denser near circular speed, where range is most sensitive
    const s = lo + (top - lo) * Math.sqrt(k / (n - 1));
    const d = evalThrow(W, me, tg, dir, s, t0);
    if (d < bestD) { bestD = d; bestS = s; }
  }
  const back = scale(dir, -1);
  for (const f of BOT.REVERSE) {
    const d = evalThrow(W, me, tg, back, W.ring * f, t0);
    if (d < bestD) { bestD = d; bestS = W.ring * f; bestDir = back; }
  }
  dir = bestDir;
  // Local refinement around the best coarse value.
  let step = 0.035 * W.ring;
  for (let it = 0; it < BOT.REFINE_ITERS; it++) {
    const a = Math.max(W.minThrow, bestS - step), b = Math.min(W.maxThrow, bestS + step);
    const da = evalThrow(W, me, tg, dir, a, t0), db = evalThrow(W, me, tg, dir, b, t0);
    if (da < bestD) { bestD = da; bestS = a; }
    if (db < bestD) { bestD = db; bestS = b; }
    step *= 0.5;
  }
  return { dir, speed: bestS, miss: bestD, target: tg.seat };
}

/** The nearest rock on the ground, skipping any `avoid` rejects. */
function nearestPickup(W, state, me, avoid) {
  let best = null, bestD = Infinity;
  for (const r of state.rocks) {
    if (r.mode !== 'ground') continue;
    if (avoid && avoid(r)) continue;
    const d = surfaceDist(me.u, norm(r.p), W.radius);
    if (d < bestD) { bestD = d; best = r; }
  }
  return best ? { rock: best, d: bestD } : null;
}

/** Is this ground point near a pending meteor impact? */
function nearMeteor(W, state, p) {
  for (const r of state.rocks) {
    if (r.mode !== 'incoming' || !r.mp) continue;
    const g = W.radius;
    const dx = r.mp[0] * g - p[0], dy = r.mp[1] * g - p[1], dz = r.mp[2] * g - p[2];
    if (dx * dx + dy * dy + dz * dz < 4) return true;
  }
  return false;
}

/** Picks whom to throw at: near, and preferring players with more lives. */
function chooseTarget(W, bot, state, me) {
  let best = null, bestCost = Infinity;
  let minLives = state.rules.lives;
  for (const o of state.players) if (o.alive && o.seat !== me.seat) minLives = Math.min(minLives, o.lives);
  for (const o of state.players) {
    if (!o.alive || o.seat === me.seat) continue;
    const cost = surfaceDist(me.u, o.u, W.radius) - BOT.LEADER_WEIGHT * (o.lives - minLives) + rand(bot) * 3;
    if (cost < bestCost) { bestCost = cost; best = o; }
  }
  return best;
}

/** Low ground that hides from ring shots, as grid point indexes (worked out once per world). */
function shelters(W) {
  if (!W.shelterNodes) {
    const nav = W.nav, out = [];
    for (let i = 0; i < nav.n; i++) if (nav.free[i] && nav.comp[i] === nav.mainComp && nav.height[i] <= BOT.SHELTER_DEPTH) out.push(i);
    W.shelterNodes = out;
  }
  return W.shelterNodes;
}

/** The nearest shelter within reach, as a unit vector, or null. */
function nearShelter(W, me) {
  const list = shelters(W);
  if (!list.length || height(W, me.u) <= BOT.SHELTER_DEPTH) return null;
  let best = -1, bd = BOT.SHELTER_RANGE;
  const p = W.nav.pos;
  for (const i of list) {
    const d = W.radius * Math.acos(Math.max(-1, Math.min(1, me.u[0] * p[i * 3] + me.u[1] * p[i * 3 + 1] + me.u[2] * p[i * 3 + 2])));
    if (d < bd) { bd = d; best = i; }
  }
  return best < 0 ? null : [p[best * 3], p[best * 3 + 1], p[best * 3 + 2]];
}

/** A random free point dist0..dist1 units from u (for wandering off when stuck or idle). */
function wanderPoint(W, bot, u, d0, d1) {
  for (let i = 0; i < 12; i++) {
    const w = tangentToward(u, randUnit(bot));
    const p = slide(u, w, (d0 + rand(bot) * (d1 - d0)) / W.radius)[0];
    if (!blockedAt(W, p, 0.5)) return p;
  }
  const i = nearestNode(W, u);
  return [W.nav.pos[i * 3], W.nav.pos[i * 3 + 1], W.nav.pos[i * 3 + 2]];
}

/** Sets a new walk goal (a walk command is only given when the goal changes). */
function goTo(bot, input, g) {
  const old = bot.goal;
  if (old && Math.abs(old[0] - g[0]) + Math.abs(old[1] - g[1]) + Math.abs(old[2] - g[2]) < 1e-9) return;
  bot.goal = g;
  input.target = g;
}

/**
 * This step's input for a bot: { target, aiming, face, throwDir, throwSpeed } (fields left
 * undefined mean "no change"). Pass `out` to reuse an object.
 */
export function botInput(bot, state, out = {}, W) {
  const me = state.players[bot.seat];
  const input = out;
  input.target = undefined; input.aiming = false;
  input.face = undefined; input.throwDir = undefined; input.throwSpeed = undefined;
  if (!me || !me.alive || state.phase !== 'play') return input;
  const t = state.t;
  if (!bot.lastU) { bot.lastU = me.u.slice(); bot.lastUT = t; }

  // 1. Watch for incoming rocks; react after a human-like delay.
  if (t >= bot.nextThreatCheck) {
    bot.nextThreatCheck = t + BOT.THREAT_CHECK_EVERY;
    if (bot.dodgeAt < 0 && t >= bot.dodgeUntil) {
      const threats = findThreats(state, bot.seat, BOT.THREAT_HORIZON, BOT.THREAT_RADIUS, [], W);
      if (threats.length) {
        threats.sort((a, b) => a.time - b.time);
        const th = threats[0];
        // Sidestep perpendicular to the rock's ground track, away from it.
        const vt = tangentOf(me.u, th.vel);
        let n = len(vt) > 0.5 ? norm(cross(me.u, vt)) : tangentToward(me.u, randUnit(bot));
        const off = tangentOf(me.u, th.at);
        if (dot(off, n) > 0) n = scale(n, -1);
        if (th.meteor) n = len(off) > 0.5 ? scale(off, -1) : n; // meteors: just move away
        bot.dodgeDir = n;
        bot.dodgeAt = t + BOT.REACTION_MIN + rand(bot) * (BOT.REACTION_MAX - BOT.REACTION_MIN);
        // Rocks overhead on a world with shelter: sometimes run for low ground instead.
        bot.shelter = !th.meteor && rand(bot) < BOT.SHELTER_CHANCE ? nearShelter(W, me) : null;
      }
    }
  }
  if (bot.dodgeAt >= 0 && t >= bot.dodgeAt) {
    bot.dodgeAt = -1;
    bot.plan = null;
    if (bot.shelter) {
      bot.dodgeUntil = t + BOT.DODGE_TIME + surfaceDist(me.u, bot.shelter, W.radius) / C.WALK_SPEED;
      goTo(bot, input, bot.shelter);
    } else {
      bot.dodgeUntil = t + BOT.DODGE_TIME;
      const dir = tangentOf(me.u, bot.dodgeDir);
      goTo(bot, input, slide(me.u, len(dir) > 0.5 ? dir : anyPerp(me.u), C.WALK_SPEED * BOT.DODGE_TIME / W.radius)[0]);
    }
    bot.busyT = t;
    input.aiming = false;
    return input;
  }
  if (t < bot.dodgeUntil) { input.aiming = false; return input; }

  // 2. Aiming: hold still, then release.
  if (bot.plan) {
    const tg = state.players[bot.plan.target];
    if (!tg || !tg.alive || me.carried === 0) { bot.plan = null; return input; }
    input.aiming = true;
    input.face = bot.plan.dir;
    if (t >= bot.aimUntil) {
      input.throwDir = bot.plan.dir;
      input.throwSpeed = bot.plan.speed;
      input.aiming = false;
      bot.plan = null;
      bot.goal = null;
      bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);
    }
    bot.busyT = t;
    bot.lastU = me.u.slice(); bot.lastUT = t;
    return input;
  }

  // 3. Decide.
  if (t < bot.nextThink) return input;
  bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);

  // Never stand still against an obstacle: walking but not getting anywhere means go elsewhere.
  if (t - bot.lastUT >= BOT.STUCK_TIME) {
    const moved = surfaceDist(me.u, bot.lastU, W.radius);
    const stuck = moved < BOT.STUCK_DIST && (me.target || t - bot.busyT > BOT.IDLE_TIME);
    bot.lastU = me.u.slice(); bot.lastUT = t;
    if (stuck && me.digRock < 0) {
      bot.goal = null;
      goTo(bot, input, wanderPoint(W, bot, me.u, 2, 5));
      bot.busyT = t;
      return input;
    }
  }

  const avoid = (r) => nearMeteor(W, state, r.p);
  if (me.carried === 0) {
    const pk = nearestPickup(W, state, me, avoid);
    if (pk) { goTo(bot, input, norm(pk.rock.p)); bot.busyT = t; }
    return input;
  }
  if (me.carried < C.MAX_CARRY) {
    const pk = nearestPickup(W, state, me, avoid);
    if (pk && pk.d < BOT.GRAB_SECOND_DIST) { goTo(bot, input, norm(pk.rock.p)); bot.busyT = t; return input; }
  }
  if (t - me.lastThrowT < C.THROW_COOLDOWN) return input;
  // The simulation allows only a few throw searches per step (the costly part of a bot); when
  // this step's are spent, the bot simply decides again on the next step.
  if (bot.mayPlan === false) { bot.nextThink = t; return input; }
  const tg = chooseTarget(W, bot, state, me);
  if (!tg) return input;
  const plan = planThrow(W, me, tg, t);
  bot.plannedAt = t;
  bot.busyT = t;
  if (plan.miss <= BOT.ACCEPT_MISS) {
    // Imperfect aim: rotate the direction a little and misjudge the power a little.
    const ang = randGauss(bot) * BOT.ANGLE_NOISE * bot.skill;
    const side = norm(cross(me.u, plan.dir));
    plan.dir = norm(add(scale(plan.dir, Math.cos(ang)), scale(side, Math.sin(ang))));
    plan.speed = plan.speed * (1 + randGauss(bot) * BOT.SPEED_NOISE * bot.skill);
    bot.plan = plan;
    bot.aimUntil = t + BOT.AIM_MIN + rand(bot) * (BOT.AIM_MAX - BOT.AIM_MIN);
    bot.goal = null;
    input.target = null;
    input.aiming = true;
    input.face = plan.dir;
  } else {
    // Out of reach (or the way is blocked): close in a few units; the path finds the way round.
    const w = tangentToward(me.u, tg.u);
    goTo(bot, input, slide(me.u, w, Math.min(BOT.APPROACH_STEP, surfaceDist(me.u, tg.u, W.radius) * 0.6) / W.radius)[0]);
  }
  return input;
}
