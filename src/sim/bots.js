// Bot players. The simulation calls botInput() every step for each bot seat; it returns the
// same kind of plain input a person's commands produce (walk target, aim, throw), so bots play
// by exactly the same rules. A bot's memory lives in the match state (player.bot) and its random
// numbers come from its own seeded generator, so bots are deterministic too.
import { C } from './constants.js';
import { rand, randGauss, randUnit, norm, len, scale, add, cross, dot, dist, tangentOf, tangentToward,
  slide, anyPerp, surfaceDist } from './vec.js';
import { predictPath, launchState, findThreats } from './physics.js';

/** Bot tuning. */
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
  SEARCH_SPEEDS: 12,          // coarse power values searched
  SEARCH_MIN: C.MIN_THROW_SPEED,
  SEARCH_MAX: 7.7,            // drops and near-circular shots
  REFINE_ITERS: 6,
  ACCEPT_MISS: 1.3,           // throw only if the best predicted pass is this close
  SPEED_NOISE: 0.012,         // relative sd of power error
  ANGLE_NOISE: 0.035,         // sd of aim direction error (rad, about 2 degrees)
  TARGET_LEAD_MAX: 1.5,       // s of target movement the bot extrapolates
  GRAB_SECOND_DIST: 3.5,      // fetch a 2nd rock first if one is this close
  APPROACH_STEP: 4,           // units to walk toward a target that is out of reach
  LEADER_WEIGHT: 3,           // preference for targets with more lives
  EVAL_STOP_MARGIN: 4,        // stop evaluating a candidate throw once it is this much past its best pass
  FIRST_THINK_MIN: 0.6,
  FIRST_THINK_MAX: 1.6,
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
  };
  bot.nextThink = t0 + BOT.FIRST_THINK_MIN + rand(bot) * (BOT.FIRST_THINK_MAX - BOT.FIRST_THINK_MIN);
  return bot;
}

/**
 * Where a player will likely be after `tau` seconds (unit vector), from its current movement
 * only, extrapolated at most TARGET_LEAD_MAX seconds.
 */
function extrapolate(pl, tau) {
  if (!pl.moveDir) return pl.u;
  let d = C.WALK_SPEED * Math.min(tau, BOT.TARGET_LEAD_MAX);
  if (pl.target) d = Math.min(d, surfaceDist(pl.u, pl.target));
  return slide(pl.u, pl.moveDir, d / C.R)[0];
}

/** Closest predicted pass of a throw (dir, speed) from `me` to player `tg`. */
function evalThrow(me, tg, dir, speed) {
  const ls = launchState(me.u, dir, speed);
  let best = Infinity;
  const bcR = C.R + C.BODY_CENTRE_HEIGHT;
  let lastTau = -1, tu = tg.u;
  predictPath(ls.p, ls.v, {
    duration: 9,
    sampleEvery: 1000000,
    onStep: (p, time) => {
      if (time - lastTau > 0.05) { tu = extrapolate(tg, time); lastTau = time; }
      const dx = p[0] - tu[0] * bcR, dy = p[1] - tu[1] * bcR, dz = p[2] - tu[2] * bcR;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < best) best = d;
      // Past the closest approach and clearly receding: the rest of this flight cannot beat it
      // (within the 9 s look-ahead), so stop early.
      return d > best + BOT.EVAL_STOP_MARGIN;
    },
  });
  return best;
}

/** Searches throw powers along the direct line to the target; returns the best plan. */
function planThrow(me, tg) {
  const dir = tangentToward(me.u, tg.u);
  let bestS = BOT.SEARCH_MIN, bestD = Infinity;
  const n = BOT.SEARCH_SPEEDS;
  for (let k = 0; k < n; k++) {
    // sqrt spacing: denser near circular speed, where range is most sensitive
    const f = Math.sqrt(k / (n - 1));
    const s = BOT.SEARCH_MIN + (BOT.SEARCH_MAX - BOT.SEARCH_MIN) * f;
    const d = evalThrow(me, tg, dir, s);
    if (d < bestD) { bestD = d; bestS = s; }
  }
  // Local refinement around the best coarse value.
  let step = 0.25;
  for (let it = 0; it < BOT.REFINE_ITERS; it++) {
    const lo = Math.max(C.MIN_THROW_SPEED, bestS - step), hi = Math.min(C.MAX_THROW_SPEED, bestS + step);
    const dl = evalThrow(me, tg, dir, lo), dh = evalThrow(me, tg, dir, hi);
    if (dl < bestD) { bestD = dl; bestS = lo; }
    if (dh < bestD) { bestD = dh; bestS = hi; }
    step *= 0.5;
  }
  return { dir, speed: bestS, miss: bestD, target: tg.seat };
}

/** The nearest rock on the ground, skipping any `avoid` rejects. */
function nearestPickup(state, me, avoid) {
  let best = null, bestD = Infinity;
  for (const r of state.rocks) {
    if (r.mode !== 'ground') continue;
    const d = surfaceDist(me.u, norm(r.p));
    if (avoid && avoid(r)) continue;
    if (d < bestD) { bestD = d; best = r; }
  }
  return best ? { rock: best, d: bestD } : null;
}

/** Is this ground point near a pending meteor impact? */
function nearMeteor(state, p) {
  for (const r of state.rocks) {
    if (r.mode === 'incoming' && r.mp && dist(scale(r.mp, C.R), p) < 2) return true;
  }
  return false;
}

/** Picks whom to throw at: near, and preferring players with more lives. */
function chooseTarget(bot, state, me) {
  let best = null, bestCost = Infinity;
  let minLives = state.rules.lives;
  for (const o of state.players) if (o.alive && o.seat !== me.seat) minLives = Math.min(minLives, o.lives);
  for (const o of state.players) {
    if (!o.alive || o.seat === me.seat) continue;
    const cost = surfaceDist(me.u, o.u) - BOT.LEADER_WEIGHT * (o.lives - minLives) + rand(bot) * 3;
    if (cost < bestCost) { bestCost = cost; best = o; }
  }
  return best;
}

/**
 * This step's input for a bot: { target, aiming, face, throwDir, throwSpeed } (fields left
 * undefined mean "no change"). Pass `out` to reuse an object.
 */
export function botInput(bot, state, out = {}) {
  const me = state.players[bot.seat];
  const input = out;
  input.target = undefined; input.aiming = false;
  input.face = undefined; input.throwDir = undefined; input.throwSpeed = undefined;
  if (!me || !me.alive || state.phase !== 'play') return input;
  const t = state.t;

  // 1. Watch for incoming rocks; react after a human-like delay.
  if (t >= bot.nextThreatCheck) {
    bot.nextThreatCheck = t + BOT.THREAT_CHECK_EVERY;
    if (bot.dodgeAt < 0 && t >= bot.dodgeUntil) {
      const threats = findThreats(state, bot.seat, BOT.THREAT_HORIZON, BOT.THREAT_RADIUS);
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
      }
    }
  }
  if (bot.dodgeAt >= 0 && t >= bot.dodgeAt) {
    bot.dodgeAt = -1;
    bot.dodgeUntil = t + BOT.DODGE_TIME;
    bot.plan = null;
    const dir = tangentOf(me.u, bot.dodgeDir);
    bot.goal = slide(me.u, len(dir) > 0.5 ? dir : anyPerp(me.u), C.WALK_SPEED * BOT.DODGE_TIME / C.R)[0];
    input.target = bot.goal;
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
      bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);
    }
    return input;
  }

  // 3. Decide.
  if (t < bot.nextThink) return input;
  bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);
  const avoid = (r) => nearMeteor(state, r.p);

  if (me.carried === 0) {
    const pk = nearestPickup(state, me, avoid);
    if (pk) { bot.goal = norm(pk.rock.p); input.target = bot.goal; }
    return input;
  }
  if (me.carried < C.MAX_CARRY) {
    const pk = nearestPickup(state, me, avoid);
    if (pk && pk.d < BOT.GRAB_SECOND_DIST) { bot.goal = norm(pk.rock.p); input.target = bot.goal; return input; }
  }
  if (t - me.lastThrowT < C.THROW_COOLDOWN) return input;
  // The simulation allows only a few throw searches per step (the costly part of a bot); when
  // this step's are spent, the bot simply decides again on the next step.
  if (bot.mayPlan === false) { bot.nextThink = t; return input; }
  const tg = chooseTarget(bot, state, me);
  if (!tg) return input;
  const plan = planThrow(me, tg);
  bot.plannedAt = t;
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
    // Out of reach: close in a few units.
    const w = tangentToward(me.u, tg.u);
    bot.goal = slide(me.u, w, BOT.APPROACH_STEP / C.R)[0];
    input.target = bot.goal;
  }
  return input;
}
