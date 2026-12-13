// Bot players. The simulation calls botInput() every step for each bot seat; it returns the
// same kind of plain input a person's commands produce (walk target, aim, throw), so bots play
// by exactly the same rules, and walk by the same paths. A bot's memory lives in the match state
// (player.bot) and its random numbers come from its own seeded generator, so bots are
// deterministic too. They aim with the shared integrator and contact test, so they know the
// terrain and the moon, and prefer shots that actually arrive.
// How strong a bot is comes from its level (LEVELS: easy, normal, hard), plain data: how fast it
// reacts and how often it dodges, how often it throws, how well it aims, whether it tries ring
// shots and runs for shelter, and how it picks whom to throw at. Every level spreads its attention
// over its opponents, prefers whoever hit it last, never aims at a team-mate and drops a throw
// whose path passes close to one. Nothing in the choice of target looks at whether a seat is a
// person or a computer player: no level gangs up on people.
// Moves and rock kinds (0.0.07), per level as data: hopping over a ring shot it cannot walk clear
// of, jumping out of low ground when chased, jumping now and then to cross ground (never into lava
// or toward a threat); catching a share of the rocks it cannot dodge, with a timing error; choosing
// a heavy rock for a close target and a splitter for a middle one, laying mines where others must
// walk (hard, never beside a team-mate), and keeping away from armed mines.
import { C } from './constants.js';
import { rand, randGauss, randUnit, norm, len, scale, add, cross, dot, tangentOf, tangentToward,
  slide, anyPerp, surfaceDist } from './vec.js';
import { rockStep, rockContact, findThreats, predictPath, CONTACT } from './physics.js';
import { height, blockedAt, nearestNode } from './terrain.js';
import { modeOf } from './modes.js';
import { KIND, kindOf } from './rocks.js';
import { predictJump, makeWalker, AIR, hopApexTime } from './walk.js';

/**
 * The levels. Times in seconds; distances in world units.
 *   reaction   [min, max] delay before reacting to a threat it noticed
 *   dodge      share of noticed threats it reacts to at all
 *   think      [min, max] time between decisions
 *   rest       [min, max] extra pause after each throw (how often it throws)
 *   aim        [min, max] time spent visibly aiming before release
 *   angleNoise sd of its aim direction error (radians)
 *   speedNoise relative sd of its power error
 *   acceptMiss it throws only if the best predicted pass is this close
 *   lead       share of a target's movement it allows for
 *   rings      tries ring shots the long way round (and near-circular shots)
 *   shelter    share of threats overhead it meets by running for low ground (where there is some)
 *   revenge    preference (units of distance) for whoever hit it last, for REVENGE_TIME
 *   spread     penalty (units) for each recent throw at the same target
 *   leader     preference (units) per life a target has above the fewest (Last One Standing)
 *   gang       penalty (units) for each other computer player already aiming at the same target:
 *              nobody is piled on, people or computer players alike
 *   passive    penalty (units) for a target that has thrown nothing for PASSIVE_TIME: it deals first
 *              with whoever is in the fight (by what a player does, never by who he is)
 *   hop        share of noticed ring-height rocks it cannot walk clear of that it hops over
 *   escape     share of dodges from low ground (a crater, a trench) made as a charged jump out
 *   roam       chance at each decision to walk on in a jump when its way is long
 *   catchShare share of the rocks it cannot dodge that it tries to catch...
 *   catchErr   ...pressing with this timing error (sd, s): sometimes the window misses
 *   kinds      picks its rock for the distance: heavy close, splitter at middle range
 *   mines      lays mines where others must walk (beside rocks on the ground near them)
 */
export const LEVELS = Object.freeze({
  easy: Object.freeze({
    reaction: [0.5, 0.8], dodge: 0.6, think: [0.65, 0.95], rest: [1.3, 2.1], aim: [0.85, 1.2],
    angleNoise: 0.085, speedNoise: 0.036, acceptMiss: 1.05, lead: 0.6, rings: false, shelter: 0,
    revenge: 8, spread: 5, leader: 0, gang: 8, passive: 10,
    hop: 0, escape: 0, roam: 0.08, catchShare: 0, catchErr: 0.1, kinds: false, mines: false,
  }),
  normal: Object.freeze({
    reaction: [0.42, 0.7], dodge: 0.67, think: [0.55, 0.85], rest: [1.1, 1.8], aim: [0.75, 1.05],
    angleNoise: 0.075, speedNoise: 0.032, acceptMiss: 1.15, lead: 0.8, rings: true, shelter: 0.3,
    revenge: 8, spread: 5, leader: 1, gang: 8, passive: 6,
    hop: 0.35, escape: 0.25, roam: 0.03, catchShare: 0.33, catchErr: 0.06, kinds: true, mines: false,
  }),
  hard: Object.freeze({
    reaction: [0.38, 0.6], dodge: 0.74, think: [0.45, 0.7], rest: [0.9, 1.5], aim: [0.65, 0.95],
    angleNoise: 0.066, speedNoise: 0.028, acceptMiss: 1.25, lead: 1, rings: true, shelter: 0.5,
    revenge: 6, spread: 3, leader: 3, gang: 4, passive: 0,
    hop: 0.85, escape: 0.6, roam: 0.02, catchShare: 0.67, catchErr: 0.05, kinds: true, mines: true,
  }),
});
/** Level ids, weakest first. */
export const LEVEL_IDS = Object.freeze(Object.keys(LEVELS));
/** The level a computer seat gets unless told otherwise. */
export const DEFAULT_LEVEL = 'normal';
/** True if `id` names a level. */
export const isLevel = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(LEVELS, id);
const levelOf = (bot) => LEVELS[bot.level] || LEVELS[DEFAULT_LEVEL];

/** Bot tuning shared by every level (LEVELS holds what differs). Speeds are shares of the world's ring speed. */
export const BOT = Object.freeze({
  THREAT_HORIZON: 1.5,        // look-ahead for dodging (s)
  THREAT_RADIUS: 1.0,
  THREAT_CHECK_EVERY: 0.1,
  DODGE_TIME: 0.9,            // s spent sidestepping
  SEARCH_SPEEDS: 12,          // coarse power values searched along the direct line
  SEARCH_TOP: 1.05,           // ...up to this share of ring speed (drops and near-circular shots)
  NO_RING_TOP: 0.97,          // ...or this share for a level that tries no ring shots
  REVERSE: [0.985, 1.0, 1.015, 1.03], // ring-ish speeds tried the long way round
  REFINE_ITERS: 6,
  TARGET_LEAD_MAX: 1.5,       // s of target movement the bot extrapolates
  GRAB_SECOND_DIST: 3.5,      // fetch a 2nd rock first if one is this close
  APPROACH_STEP: 4,           // units to walk toward a target that is out of reach
  REVENGE_TIME: 12,           // s a bot remembers who last threw at it (or hit it)
  PASSIVE_TIME: 10,           // s without a throw after which a player counts as passive
  RECENT_DECAY: 0.6,          // each throw, earlier throws at each target count this much less
  TARGET_JITTER: 3,           // units of random preference, so choices vary
  FRIENDLY_CLEAR: 1.6,        // a throw whose path passes this close to a team-mate is dropped
  EVAL_STOP_MARGIN: 4,        // stop evaluating a candidate throw once it is this much past its best pass
  EVAL_TIME: 9,               // s of flight looked at per candidate
  FIRST_THINK_MIN: 0.6,
  FIRST_THINK_MAX: 1.6,
  STUCK_TIME: 2.5,            // walking but moved less than STUCK_DIST in this long: go elsewhere
  STUCK_DIST: 0.4,
  IDLE_TIME: 3,               // nothing to do for this long: wander a little
  SHELTER_DEPTH: -1.3,        // ground this low hides from ring shots...
  SHELTER_RANGE: 4.5,         // ...and is worth running to if this close (units)
  DODGE_NEED: 0.55,           // s a sidestep needs to clear a rock: less warning than this and it cannot
  CATCH_LEAD: 0.12,           // a catch is pressed this long before the rock arrives (mid-window)
  RING_LOW: 0.5,              // a rock passing this high above the ground...
  RING_HIGH: 2.0,             // ...up to this high can be hopped over
  LOW_GROUND: -0.9,           // ground this low is a crater or trench to jump out of
  ROAM_FAR: 7,                // a walk this long may be jumped (units)
  ROAM_CHARGE: 0.6,
  LAND_CLEAR: 2,              // a jump never lands this close to where a threat will pass
  HEAVY_NEAR: 6,              // a heavy rock for a target nearer than this...
  SPLIT_FAR: 14,              // ...a splitter for one nearer than this (and beyond HEAVY_NEAR)
  MINE_SHARE: 0.5,            // chance at a decision that a hard one holding a mine lays it
  MINE_NEAR_TARGET: 8,        // ...beside a ground rock this near its target...
  MINE_MATE_CLEAR: 3,         // ...never this near a team-mate
  MINE_KEEP: 2.4,             // it walks away from an armed mine this close
});

/** A random number in [range[0], range[1]) from the bot's own generator. */
const between = (bot, range) => range[0] + rand(bot) * (range[1] - range[0]);

/** A fresh bot brain for a seat, starting to think a moment after time t0. opts: { level, skill }. */
export function createBot(seat, seed, t0 = 0, opts = {}) {
  const bot = {
    seat,
    rng: ((seed >>> 0) * 2246822519 + (seat + 1) * 3266489917) >>> 0,
    level: isLevel(opts.level) ? opts.level : DEFAULT_LEVEL,
    skill: opts.skill != null ? opts.skill : 1, // multiplies aim noise (1 = the level's own)
    foe: -1,                // who hit it last, and when
    foeT: -99,
    recent: [0, 0, 0, 0, 0, 0, 0, 0], // recent throws at each seat (decaying)
    ignored: -1,            // a threatening rock it did not notice (not looked at again)
    shelter: null,          // low ground it is running to, or null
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
    catchAt: -1,            // when it will press catch (for a rock it cannot dodge), or -1
    hopAt: -1,              // when it will hop (over a ring shot), or -1
  };
  bot.nextThink = t0 + BOT.FIRST_THINK_MIN + rand(bot) * (BOT.FIRST_THINK_MAX - BOT.FIRST_THINK_MIN);
  return bot;
}

/** The bot's player was hit by `by` at time t: it will prefer that player as a target for a while. */
export function botWasHit(bot, by, t) {
  bot.foe = by;
  bot.foeT = t;
}

/** The bot's player is back in play after a respawn: it forgets what it was doing, not who hit it. */
export function botRespawned(bot, t) {
  bot.plan = null;
  bot.catchAt = -1;
  bot.hopAt = -1;
  bot.dodgeAt = -1;
  bot.dodgeUntil = 0;
  bot.shelter = null;
  bot.goal = null;
  bot.lastU = null;
  bot.busyT = t;
  bot.nextThreatCheck = t;
  bot.nextThink = t + BOT.FIRST_THINK_MIN * 0.5 + rand(bot) * BOT.FIRST_THINK_MIN;
}

const ex = [0, 0, 0];

/**
 * Where a player will likely be after `tau` seconds (unit vector, into `out`), from its current
 * movement only, extrapolated at most TARGET_LEAD_MAX seconds and scaled by `lead` (a level's
 * share of the movement it allows for).
 */
function extrapolateInto(W, pl, tau, out, lead = 1) {
  out[0] = pl.u[0]; out[1] = pl.u[1]; out[2] = pl.u[2];
  if (!pl.moveDir) return out;
  const sp = pl.vel ? Math.sqrt(pl.vel[0] * pl.vel[0] + pl.vel[1] * pl.vel[1] + pl.vel[2] * pl.vel[2]) : C.WALK_SPEED;
  let d = sp * Math.min(tau, BOT.TARGET_LEAD_MAX) * lead;
  if (pl.target) d = Math.min(d, surfaceDist(pl.u, pl.target, W.radius));
  const a = d / W.radius, c = Math.cos(a), s = Math.sin(a), m = pl.moveDir;
  const x = out[0] * c + m[0] * s, y = out[1] * c + m[1] * s, z = out[2] * c + m[2] * s;
  const l = Math.sqrt(x * x + y * y + z * z) || 1;
  out[0] = x / l; out[1] = y / l; out[2] = z / l;
  return out;
}

const ep = [0, 0, 0], ev = [0, 0, 0];
/** Body centres of the planning bot's team-mates (flat xyz), and how many: set by planThrow. */
const mates = new Float64Array(3 * 8);
let mateN = 0;

/**
 * Closest predicted pass of a throw (dir, speed) from `me` to player `tg`, flight stopped by
 * anything it hits. A flight that passes within FRIENDLY_CLEAR of a team-mate first counts as a
 * miss (Infinity). `lead`: the share of the target's movement allowed for.
 */
function evalThrow(W, me, tg, dir, speed, t0, lead) {
  const w = tangentOf(me.u, dir);
  const hr = W.radius + me.gh + C.HAND_HEIGHT;
  ep[0] = me.u[0] * hr; ep[1] = me.u[1] * hr; ep[2] = me.u[2] * hr;
  ev[0] = w[0] * speed; ev[1] = w[1] * speed; ev[2] = w[2] * speed;
  let best = Infinity, lastTau = -1, bx = 0, by = 0, bz = 0;
  const steps = Math.ceil(BOT.EVAL_TIME / C.DT);
  const fc2 = BOT.FRIENDLY_CLEAR * BOT.FRIENDLY_CLEAR;
  for (let i = 1; i <= steps; i++) {
    rockStep(ep, ev, C.DT, W, t0 + (i - 1) * C.DT);
    const time = i * C.DT;
    if (time - lastTau > 0.05) {
      extrapolateInto(W, tg, time, ex, lead);
      const br = W.radius + height(W, ex) + C.BODY_CENTRE_HEIGHT;
      bx = ex[0] * br; by = ex[1] * br; bz = ex[2] * br;
      lastTau = time;
    }
    const dx = ep[0] - bx, dy = ep[1] - by, dz = ep[2] - bz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < best) best = d;
    for (let m = 0; m < mateN; m++) {
      const mx = ep[0] - mates[m * 3], my = ep[1] - mates[m * 3 + 1], mz = ep[2] - mates[m * 3 + 2];
      if (mx * mx + my * my + mz * mz < fc2) return Infinity;
    }
    // Past the closest approach and clearly receding: the rest of this flight cannot beat it.
    if (d > best + BOT.EVAL_STOP_MARGIN) break;
    if (rockContact(W, ep, t0 + time) !== CONTACT.NONE) break;
  }
  return best;
}

/**
 * Searches throw powers along the direct line (and, for a level that tries them, ring shots the
 * long way); returns the best plan. Team-mates' bodies are kept clear of (evalThrow).
 */
function planThrow(W, state, me, tg, t0, L, kind = KIND.PLAIN) {
  const kd = kindOf(kind);
  mateN = 0;
  if (me.team >= 0) {
    for (const o of state.players) {
      if (o === me || !o.alive || o.team !== me.team || mateN >= 8) continue;
      const r = W.radius + (o.gh != null ? o.gh : height(W, o.u)) + C.BODY_CENTRE_HEIGHT;
      mates[mateN * 3] = o.u[0] * r; mates[mateN * 3 + 1] = o.u[1] * r; mates[mateN * 3 + 2] = o.u[2] * r;
      mateN++;
    }
  }
  let dir = tangentToward(me.u, tg.u);
  // Launch speeds a throw of this kind can have (a heavy rock: slower, and never past its cap).
  const lo = W.minThrow * kd.speed, top = Math.min(W.ring * (L.rings ? BOT.SEARCH_TOP : BOT.NO_RING_TOP), kd.ringCap * W.ring);
  let bestS = lo, bestD = Infinity, bestDir = dir;
  const n = BOT.SEARCH_SPEEDS;
  for (let k = 0; k < n; k++) {
    // sqrt spacing: denser near circular speed, where range is most sensitive
    const s = lo + (top - lo) * Math.sqrt(k / (n - 1));
    const d = evalThrow(W, me, tg, dir, s, t0, L.lead);
    if (d < bestD) { bestD = d; bestS = s; }
  }
  if (L.rings) {
    const back = scale(dir, -1);
    for (const f of BOT.REVERSE) {
      const d = evalThrow(W, me, tg, back, W.ring * f, t0, L.lead);
      if (d < bestD) { bestD = d; bestS = W.ring * f; bestDir = back; }
    }
  }
  dir = bestDir;
  // Local refinement around the best coarse value.
  let step = 0.035 * W.ring;
  for (let it = 0; it < BOT.REFINE_ITERS && bestD < Infinity; it++) {
    const a = Math.max(lo, bestS - step), b = Math.min(L.rings ? Math.min(W.maxThrow * kd.speed, kd.ringCap * W.ring) : top, bestS + step);
    const da = evalThrow(W, me, tg, dir, a, t0, L.lead), db = evalThrow(W, me, tg, dir, b, t0, L.lead);
    if (da < bestD) { bestD = da; bestS = a; }
    if (db < bestD) { bestD = db; bestS = b; }
    step *= 0.5;
  }
  mateN = 0;
  // speed: the launch speed; power: the drag power that gives it (src/sim/rocks.js throwSpeed).
  return { dir, speed: bestS, power: bestS / kd.speed, miss: bestD, target: tg.seat };
}

const mp0 = [0, 0, 0], mv0 = [0, 0, 0];
/**
 * A throw from `me` that lands at unit point `goal` (a mine laid where others will walk): the
 * direct line, the power searched for the nearest landing. Returns a plan, or null if none lands
 * within 1.2 units.
 */
function planToPoint(W, me, goal, t0) {
  const dir = tangentToward(me.u, goal);
  const hr = W.radius + me.gh + C.HAND_HEIGHT;
  let best = null, bestD = 1.2;
  for (let k = 0; k < 14; k++) {
    const sp = W.minThrow + (W.landLimit * 0.98 - W.minThrow) * k / 13;
    mp0[0] = me.u[0] * hr; mp0[1] = me.u[1] * hr; mp0[2] = me.u[2] * hr;
    mv0[0] = dir[0] * sp; mv0[1] = dir[1] * sp; mv0[2] = dir[2] * sp;
    const res = predictPath(W, mp0, mv0, { duration: 4, sampleEvery: 1000, t0 });
    if (res.outcome !== 'land' || !res.landPoint || res.lost) continue;
    const d = surfaceDist(norm(res.landPoint), goal, W.radius);
    if (d < bestD) { bestD = d; best = sp; }
  }
  return best === null ? null : { dir, speed: best, power: best, miss: 0, target: -1, point: true };
}

/** A unit point on the ground beside a rock lying near opponent `tg` (where he will walk to pick it up), clear of team-mates and of `me`; or null. */
function minePoint(W, state, me, tg) {
  let best = null, bd = BOT.MINE_NEAR_TARGET;
  for (const r of state.rocks) {
    if (r.mode !== 'ground') continue;
    const u = norm(r.p);
    const d = surfaceDist(u, tg.u, W.radius);
    if (d >= bd || surfaceDist(u, me.u, W.radius) < 4) continue;
    let clear = true;
    for (const o of state.players) {
      if (o === me || !o.alive || !(me.team >= 0 && o.team === me.team)) continue;
      if (surfaceDist(u, o.u, W.radius) < BOT.MINE_MATE_CLEAR) clear = false;
    }
    if (clear) { bd = d; best = u; }
  }
  return best;
}

const jw = makeWalker(), jland = [0, 0, 0], jres = { count: 0, code: 0, time: 0 };
/**
 * True if a jump of `charge` (facing `face` when standing) lands safely: not in lava, not on
 * cover, not within LAND_CLEAR of where a threat will pass.
 */
function jumpSafe(W, me, charge, face, threats) {
  const fx = me.facing[0], fy = me.facing[1], fz = me.facing[2];
  if (face) { me.facing[0] = face[0]; me.facing[1] = face[1]; me.facing[2] = face[2]; }
  predictJump(W, me, charge, jw, null, jland, jres);
  me.facing[0] = fx; me.facing[1] = fy; me.facing[2] = fz;
  if (jres.code === AIR.LAVA || jres.code === AIR.COVER) return false;
  if (threats) for (const th of threats) {
    const l = Math.hypot(th.at[0], th.at[1], th.at[2]) || 1;
    const d = W.radius * Math.hypot(th.at[0] / l - jland[0], th.at[1] / l - jland[1], th.at[2] / l - jland[2]);
    if (d < BOT.LAND_CLEAR) return false;
  }
  return true;
}

/** The nearest armed mine within `dist` of unit u: { u (unit), d } or null. */
function nearMine(W, state, u, dist) {
  let best = null, bd = dist;
  for (const r of state.rocks) {
    if (r.mode !== 'mine' || !r.armed) continue;
    const l = Math.hypot(r.p[0], r.p[1], r.p[2]) || 1;
    const d = W.radius * Math.acos(Math.max(-1, Math.min(1, (r.p[0] * u[0] + r.p[1] * u[1] + r.p[2] * u[2]) / l)));
    if (d < bd) { bd = d; best = { p: r.p, d }; }
  }
  return best;
}

/** The nearest rock on the ground, skipping any `avoid` rejects. */
function nearestPickup(W, state, me, avoid) {
  let best = null, bestD = Infinity;
  for (const r of state.rocks) {
    if (r.mode !== 'ground') continue;
    if (avoid && avoid(r)) continue;
    const ru = norm(r.p);
    if (nearMine(W, state, ru, BOT.MINE_KEEP)) continue;
    const d = surfaceDist(me.u, ru, W.radius);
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

/** True if player `o` is someone the bot's player may throw at: in play, not itself, not a team-mate. */
export const isOpponent = (me, o) => o.alive && o.seat !== me.seat && !(me.team >= 0 && o.team === me.team);

/**
 * Picks whom to throw at: near ones first, less so those it has thrown at lately (attention is
 * spread), more so whoever hit it last, and (for some levels, in Last One Standing) those with
 * more lives. Never a team-mate; never by whether a seat is a person.
 */
export function chooseTarget(W, bot, state, me) {
  const L = levelOf(bot);
  let best = null, bestCost = Infinity;
  let minLives = state.rules.lives;
  for (const o of state.players) if (isOpponent(me, o)) minLives = Math.min(minLives, o.lives);
  const revengeOn = bot.foe >= 0 && state.t - bot.foeT < BOT.REVENGE_TIME;
  const lives = modeOf(state.rules).lives;
  for (const o of state.players) {
    if (!isOpponent(me, o)) continue;
    let cost = surfaceDist(me.u, o.u, W.radius) + L.spread * (bot.recent[o.seat] || 0) + rand(bot) * BOT.TARGET_JITTER;
    if (revengeOn && o.seat === bot.foe) cost -= L.revenge;
    if (state.t - o.lastThrowT > BOT.PASSIVE_TIME) cost += L.passive;
    if (lives) cost -= L.leader * (o.lives - minLives);
    for (const b of state.players) if (b !== me && b.bot && b.bot.plan && b.bot.plan.target === o.seat) cost += L.gang;
    if (cost < bestCost) { bestCost = cost; best = o; }
  }
  return best;
}

/** A throw at `seat` is planned: the bot will look elsewhere a little more next time. */
function noteTarget(bot, seat) {
  for (let k = 0; k < bot.recent.length; k++) bot.recent[k] *= BOT.RECENT_DECAY;
  if (seat >= 0 && seat < bot.recent.length) bot.recent[seat] += 1;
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
  input.jump = undefined; input.catchNow = false; input.swap = false;
  if (!me || !me.alive || state.phase !== 'play') return input;
  const t = state.t;
  const L = levelOf(bot);
  if (!bot.lastU) { bot.lastU = me.u.slice(); bot.lastUT = t; }
  // In the air, rooted or knocked back, walks are not taken (and a landing ends any): the goal is
  // forgotten, so the walk is given again once it can be.
  if (me.air || me.knocked || t < me.rootUntil || t < me.stunUntil) bot.goal = null;

  // 1. Watch for incoming rocks; react (to the share of them the level notices) after a
  //    human-like delay.
  if (t >= bot.nextThreatCheck) {
    bot.nextThreatCheck = t + BOT.THREAT_CHECK_EVERY;
    if (bot.dodgeAt < 0 && t >= bot.dodgeUntil) {
      const threats = findThreats(state, bot.seat, BOT.THREAT_HORIZON, BOT.THREAT_RADIUS, [], W);
      if (threats.length) {
        threats.sort((a, b) => a.time - b.time);
        const th = threats[0];
        // Whoever threw it is attacking: remembered as the one to answer.
        const owner = state.rocks[th.rock] ? state.rocks[th.rock].owner : -1;
        if (owner >= 0 && owner !== bot.seat && !th.meteor) { bot.foe = owner; bot.foeT = t; }
        if (bot.ignored !== th.rock && rand(bot) >= L.dodge) {
          // Not noticed: this rock is not looked at again (a fresh chance comes with the next one).
          bot.ignored = th.rock;
        } else if (bot.ignored !== th.rock && bot.catchAt < 0 && bot.hopAt < 0 && reactOther(W, state, bot, me, L, th, threats, t)) {
          bot.ignored = th.rock;
        } else if (bot.ignored !== th.rock) {
          // Sidestep perpendicular to the rock's ground track, away from it.
          const vt = tangentOf(me.u, th.vel);
          let n = len(vt) > 0.5 ? norm(cross(me.u, vt)) : tangentToward(me.u, randUnit(bot));
          const off = tangentOf(me.u, th.at);
          if (dot(off, n) > 0) n = scale(n, -1);
          if (th.meteor) n = len(off) > 0.5 ? scale(off, -1) : n; // meteors: just move away
          bot.dodgeDir = n;
          bot.dodgeAt = t + between(bot, L.reaction);
          // Rocks overhead on a world with shelter: sometimes run for low ground instead.
          bot.shelter = !th.meteor && L.shelter > 0 && rand(bot) < L.shelter ? nearShelter(W, me) : null;
        }
      } else bot.ignored = -1;
    }
    // An armed mine close by: walk away from it (no reaction time: it can be seen lying there).
    if (bot.dodgeAt < 0 && t >= bot.dodgeUntil) {
      const m = nearMine(W, state, me.u, BOT.MINE_KEEP);
      if (m) { bot.dodgeDir = scale(tangentOf(me.u, m.p), -1); bot.dodgeAt = t; bot.shelter = null; }
    }
  }
  // A catch or a hop planned for a rock it cannot walk clear of.
  if (bot.catchAt >= 0 && t >= bot.catchAt) { bot.catchAt = -1; input.catchNow = true; }
  if (bot.hopAt >= 0 && t >= bot.hopAt) {
    bot.hopAt = -1;
    input.target = null; bot.goal = null;
    if (jumpSafe(W, me, 0, null, null)) input.jump = 0;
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
      // In a crater or trench: sometimes a charged jump out, the way it dodges (if it lands safely).
      if (L.escape > 0 && !me.air && height(W, me.u) <= BOT.LOW_GROUND && len(dir) > 0.5 && rand(bot) < L.escape && jumpSafe(W, me, 1, dir, null)) {
        input.face = dir; input.jump = 1; input.target = null; bot.goal = null;
      } else goTo(bot, input, slide(me.u, len(dir) > 0.5 ? dir : anyPerp(me.u), C.WALK_SPEED * BOT.DODGE_TIME / W.radius)[0]);
    }
    bot.busyT = t;
    input.aiming = false;
    return input;
  }
  if (t < bot.dodgeUntil) { input.aiming = false; return input; }

  // 2. Aiming: hold still, then release.
  if (bot.plan) {
    const tg = state.players[bot.plan.target];
    if (!tg || !isOpponent(me, tg) || me.carried === 0) { bot.plan = null; return input; }
    input.aiming = true;
    input.face = bot.plan.dir;
    if (t >= bot.aimUntil) {
      input.throwDir = bot.plan.dir;
      input.throwSpeed = bot.plan.power;
      input.aiming = false;
      bot.plan = null;
      bot.goal = null;
      bot.nextThink = t + between(bot, L.think) + between(bot, L.rest);
    }
    bot.busyT = t;
    bot.lastU = me.u.slice(); bot.lastUT = t;
    return input;
  }

  // 3. Decide.
  if (t < bot.nextThink) return input;
  bot.nextThink = t + between(bot, L.think);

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
    if (pk) { goTo(bot, input, norm(pk.rock.p)); bot.busyT = t; roam(W, bot, me, L, pk.d, input); }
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
  // Which rock: the level may swap so the one it wants is thrown first (heavy close, splitter at
  // middle range); a hard one holding a mine sometimes lays it beside a rock near its target.
  const hand = me.hand || [];
  const dist = surfaceDist(me.u, tg.u, W.radius);
  let kind = hand.length ? (state.rocks[hand[0]] ? state.rocks[hand[0]].kind : KIND.PLAIN) : KIND.PLAIN;
  const other = hand.length > 1 && state.rocks[hand[1]] ? state.rocks[hand[1]].kind : -1;
  let mineGoal = null;
  if (L.mines && (kind === KIND.MINE || other === KIND.MINE) && rand(bot) < BOT.MINE_SHARE) mineGoal = minePoint(W, state, me, tg);
  if (mineGoal) { if (kind !== KIND.MINE) { input.swap = true; kind = KIND.MINE; } }
  else if (L.kinds && other >= 0) {
    const want = dist < BOT.HEAVY_NEAR ? KIND.HEAVY : dist < BOT.SPLIT_FAR ? KIND.SPLITTER : KIND.PLAIN;
    const avoidKind = L.mines ? -1 : KIND.MINE;
    if ((other === want && kind !== want) || (kind === avoidKind && other !== avoidKind) || (kind === KIND.HEAVY && dist >= BOT.HEAVY_NEAR && other !== KIND.HEAVY)) { input.swap = true; kind = other; }
  }
  const plan = mineGoal ? planToPoint(W, me, mineGoal, t) || planThrow(W, state, me, tg, t, L, kind) : planThrow(W, state, me, tg, t, L, kind);
  if (plan.point) plan.target = tg.seat;
  bot.plannedAt = t;
  bot.busyT = t;
  if (plan.miss <= L.acceptMiss) {
    // Imperfect aim: rotate the direction a little and misjudge the power a little.
    const ang = randGauss(bot) * L.angleNoise * bot.skill;
    const side = norm(cross(me.u, plan.dir));
    plan.dir = norm(add(scale(plan.dir, Math.cos(ang)), scale(side, Math.sin(ang))));
    const noise = 1 + randGauss(bot) * L.speedNoise * bot.skill;
    plan.speed *= noise;
    plan.power *= noise;
    noteTarget(bot, tg.seat);
    bot.plan = plan;
    bot.aimUntil = t + between(bot, L.aim);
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

/**
 * Something other than a sidestep for a rock that will hit: a catch (when there is too little
 * warning to walk clear, for the level's share of such rocks) or a hop over a ring-height rock.
 * Returns true if it planned one.
 */
function reactOther(W, state, bot, me, L, th, threats, t) {
  const react = between(bot, L.reaction);
  const noDodge = th.time - react < BOT.DODGE_NEED;
  // Only for a rock that will truly hit (the threat radius is wider than a hit).
  if (noDodge && th.dist < C.HIT_RADIUS * 0.9 && L.catchShare > 0 && t >= me.catchReady && rand(bot) < L.catchShare) {
    // The rock hits when it comes within HIT_RADIUS, a moment before its closest pass (th.time).
    const hitT = th.time - C.HIT_RADIUS / Math.max(1, len(th.vel));
    bot.catchAt = t + Math.max(react * 0.5, hitT - BOT.CATCH_LEAD + randGauss(bot) * L.catchErr);
    return true;
  }
  if (th.meteor || L.hop <= 0 || me.air) return false;
  // How high the rock will pass over the ground there.
  const l = Math.hypot(th.at[0], th.at[1], th.at[2]) || 1;
  const above = l - W.radius - height(W, [th.at[0] / l, th.at[1] / l, th.at[2] / l]);
  if (above < BOT.RING_LOW || above > BOT.RING_HIGH) return false;
  // A standing hop's feet are highest this long after the start: the rock should pass then.
  const apexT = hopApexTime(W);
  if (th.time < apexT + react * 0.5 || !(noDodge || th.time < 1.2)) return false;
  if (rand(bot) >= L.hop || !jumpSafe(W, me, 0, null, threats)) return false;
  bot.hopAt = t + th.time - apexT;
  return true;
}

/** Walking far to a rock: now and then the walk goes on in a jump (one that lands safely). */
function roam(W, bot, me, L, d, input) {
  if (L.roam <= 0 || me.air || d < BOT.ROAM_FAR || !me.moveDir || rand(bot) >= L.roam) return;
  if (jumpSafe(W, me, BOT.ROAM_CHARGE, null, null)) input.jump = BOT.ROAM_CHARGE;
}
