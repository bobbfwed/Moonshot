// The rules of Moonshot: a match of rounds for 2 to 8 seats on a world with terrain.
// Deterministic: the same seed, rules and commands give the same state, step for step. Nothing
// here reads a clock, sets a timer or calls Math.random, and the state is plain JSON-safe data,
// so the host can hash it, copy it and send parts of it. The world (rules.world, rules.worldSeed)
// is built from its id and seed (src/sim/worlds.js) and kept outside the state.
//
//   createMatch({ seed, seats, rules })   a new match; seats: [{ kind: 'human' | 'bot' }, ...]
//   step(state, commands)                 one fixed step (C.DT); returns that step's events
//   setSeatKind(state, seat, kind)        a person leaves (bot takes over) or takes a bot's seat
//
// Commands (plain data, from people; bots make the same moves internally):
//   { seat, type: 'walk', target: [x, y, z] }   walk to that point (unit vector) along a path;
//                                               a point on cover or lava becomes the nearest free one
//   { seat, type: 'stop' }                      stop walking and stop aiming (on ice: slide to a stop)
//   { seat, type: 'aim', dir: [x, y, z] }       stand still and face that way (others see it)
//   { seat, type: 'throw', dir, power, seq }    throw a held rock; dir is horizontal, power in
//                                               u/s (clamped to the world's range); seq is copied onto the rock
// Commands are only obeyed during play, from living people in human seats.
//
// Events (plain data, each with `type` and `tick`): thrown, landed, hit, pickup, eliminated,
// meteorWarn, meteorLand, phase (countdown / play / roundEnd / matchEnd).
//
// A round: countdown (rules.countdown s), play until one player is left or rules.roundTime s
// pass (most lives wins; ties share the round), then roundEnd (rules.roundEndPause s) and the
// next round. The first to rules.roundWins round wins, alone at the top, takes the match.
import { C, DEFAULT_RULES, RULE_LIMITS, ticksFor } from './constants.js';
import { rand, randUnit, norm, len, cross, finite3, anyPerp, tangentOf, tangentToward, slide } from './vec.js';
import { rockStep, rockContact, CONTACT, handRadius } from './physics.js';
import { createBot, botInput } from './bots.js';
import { worldOfRules, isWorldId, ringClear, spherePoints } from './worlds.js';
import { height, zoneAt, blockedAt, freePoint, onMainRegion, ZONE } from './terrain.js';
import { walkStep, setWalkTarget, stopWalk } from './walk.js';

export const PHASES = Object.freeze(['countdown', 'play', 'roundEnd', 'matchEnd']);
export const SEAT_KINDS = Object.freeze(['human', 'bot']);
export const COMMAND_TYPES = Object.freeze(['walk', 'stop', 'aim', 'throw']);

/** Spawn tuning. */
const SPAWN = Object.freeze({
  TRIES: 40,            // random turns of the seat pattern tried to find good ground for everyone
  CLEAR: 1.2,           // a spawn keeps this far from cover and lava (units)
  H_MIN: -0.6,          // ...stands on ground between these heights (not in a pit, not on a peak)
  H_MAX: 0.9,
  RING_DIRS: 12,        // ...and has a ring line open in at least one of this many directions
  ROCK_CLEAR: 0.3,      // starting rocks keep this far from cover and lava
});

/** The events of the step being run (set by step(), so rules code can add to it). */
let events = null;
/** Bots reuse one input object. */
const botIn = {};

/** Adds an event to the current step's list (made on the first event of a step). */
function emit(state, ev) {
  ev.tick = state.tick;
  if (!events) events = [];
  events.push(ev);
}

/** Rules for a match: the defaults, with any valid overrides clamped to RULE_LIMITS. */
export function makeRules(over) {
  const r = { ...DEFAULT_RULES };
  if (over && typeof over === 'object') {
    for (const k of Object.keys(RULE_LIMITS)) {
      const v = over[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const [lo, hi] = RULE_LIMITS[k];
      r[k] = Math.min(hi, Math.max(lo, v));
    }
    if (isWorldId(over.world)) r.world = over.world;
  }
  for (const k of ['roundWins', 'lives', 'rocksPerSeat', 'startCarried']) r[k] = Math.round(r[k]);
  r.worldSeed = Math.round(r.worldSeed) >>> 0;
  return r;
}

/** The world a match is played on. */
const worldOfState = (state) => worldOfRules(state.rules);

/** A player record for a seat. Positions are set when a round starts. */
function newPlayer(seat, kind) {
  return {
    seat,
    kind,
    u: [0, 0, 1],          // unit vector to the player's feet
    gh: 0,                 // ground height under the feet
    facing: [1, 0, 0],     // unit tangent (direction marker)
    vel: [0, 0, 0],        // velocity along the ground (units/s)
    mdir: [1, 0, 0],       // storage for moveDir
    target: null,          // walk target (unit vector) or null
    path: null,            // waypoints to the target (see walk.js)
    pathI: 0,
    moveDir: null,         // tangent of last movement (null if still)
    aiming: false,
    aimPower: 0,           // a bot's planned power while it aims (spectators may draw its path)
    lives: 0,
    invuln: 0,
    carried: 0,
    alive: true,
    lastThrowT: -99,
    pendingThrow: null,    // a throw waiting for the cooldown: { dir, power, seq, until }
    digRock: -1,           // the half-buried rock being dug out, and for how long
    digT: 0,
    hits: 0,               // hits on others, whole match
    throws: 0,             // throws, whole match
    outAt: -1,
    place: 0,
    wins: 0,               // rounds won
    bot: null,             // bot brain for bot seats
  };
}

/** A rock record. Rocks are never made or destroyed during a match; index = id. */
function newRock(id) {
  return { id, mode: 'ground', p: [0, 0, 0], v: [0, 0, 0], owner: -1, holder: -1, releaseT: 0,
    timer: 0, mp: null, meteor: false, seq: 0, buried: false };
}

/**
 * A new match. `seats` has 2 to 8 entries ({ kind: 'human' | 'bot' }); tests of pure physics may
 * pass fewer. Starts in the first round's countdown (or in play if rules.countdown is 0).
 */
export function createMatch({ seed = 1, seats = [], rules = null } = {}) {
  if (!Array.isArray(seats) || seats.length > C.SIM_MAX_SEATS) throw new Error(`A match has at most ${C.SIM_MAX_SEATS} seats`);
  const r = makeRules(rules);
  const s0 = seed >>> 0;
  const state = {
    seed: s0,
    rng: (s0 * 2654435761 + 12345) >>> 0,
    tick: 0,
    t: 0,                  // seconds since the match began (tick * DT)
    rules: r,
    phase: 'countdown',
    phaseEndTick: 0,       // when the phase ends (in play: the time limit); -1 for never
    round: 0,
    playStartTick: 0,
    winners: [],           // seats that won the round just ended
    endReason: '',         // 'last' (one left) or 'time'
    matchWinners: [],
    players: seats.map((s, i) => newPlayer(i, s && s.kind === 'bot' ? 'bot' : 'human')),
    rocks: [],
  };
  for (let i = 0; i < seats.length * r.rocksPerSeat; i++) state.rocks.push(newRock(i));
  startRound(state);
  return state;
}

// ---- Spawns -------------------------------------------------------------------------------------------

/** Seat patterns: 2 opposite, 3 on a great circle, 4 on a tetrahedron, 5-8 spread by repulsion. */
const PATTERNS = (() => {
  const out = { 2: [[1, 0, 0], [-1, 0, 0]], 3: [], 4: [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(norm) };
  for (let i = 0; i < 3; i++) out[3].push([Math.cos(2 * Math.PI * i / 3), Math.sin(2 * Math.PI * i / 3), 0]);
  for (let n = 5; n <= C.SIM_MAX_SEATS; n++) {
    // A few hundred rounds of repulsion from a Fibonacci start: close to the best spread.
    const p = spherePoints(n);
    for (let it = 0; it < 400; it++) {
      for (let i = 0; i < n; i++) {
        let fx = 0, fy = 0, fz = 0;
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const dx = p[i][0] - p[j][0], dy = p[i][1] - p[j][1], dz = p[i][2] - p[j][2];
          const d2 = dx * dx + dy * dy + dz * dz + 1e-9, k = 1 / (d2 * Math.sqrt(d2));
          fx += dx * k; fy += dy * k; fz += dz * k;
        }
        p[i] = norm([p[i][0] + fx * 0.02, p[i][1] + fy * 0.02, p[i][2] + fz * 0.02]);
      }
    }
    out[n] = p;
  }
  return out;
})();

/** True if a ring line is open from unit u in at least one of SPAWN.RING_DIRS directions. */
function ringOpen(W, u) {
  const a = anyPerp(u), b = cross(u, a);
  for (let i = 0; i < SPAWN.RING_DIRS; i++) {
    const th = Math.PI * i / SPAWN.RING_DIRS; // a great circle and its reverse are the same line
    const d = [a[0] * Math.cos(th) + b[0] * Math.sin(th), a[1] * Math.cos(th) + b[1] * Math.sin(th), a[2] * Math.cos(th) + b[2] * Math.sin(th)];
    if (ringClear(W, norm(cross(u, d)))) return true;
  }
  return false;
}

/** How good unit u is as a spawn: 3 = everything is right; less when something is not. */
function spawnScore(W, u) {
  if (blockedAt(W, u, SPAWN.CLEAR) || !onMainRegion(W, u)) return 0;
  const h = height(W, u);
  if (h < SPAWN.H_MIN || h > SPAWN.H_MAX || zoneAt(W, u) !== ZONE.NONE) return 1;
  return ringOpen(W, u) ? 3 : 2;
}

/**
 * Spawn points for n players: the seat pattern for n, turned at random until every spawn is on
 * good ground (free, level enough, not on hazard ground, with an open ring line); the best turn
 * found otherwise, with any spawn still on blocked ground moved to the nearest free point.
 */
function spawnPoints(state, W, n) {
  const pat = PATTERNS[n] || PATTERNS[Math.min(C.SIM_MAX_SEATS, Math.max(2, n))].slice(0, n);
  let best = null, bestScore = -1;
  for (let t = 0; t < SPAWN.TRIES; t++) {
    const a = randUnit(state);
    const b = tangentOf(a, randUnit(state));
    const c = cross(a, b);
    const pts = pat.map((tv) => norm([
      tv[0] * a[0] + tv[1] * b[0] + tv[2] * c[0],
      tv[0] * a[1] + tv[1] * b[1] + tv[2] * c[1],
      tv[0] * a[2] + tv[1] * b[2] + tv[2] * c[2],
    ]));
    let score = 0, all = true;
    for (const p of pts) {
      const s = spawnScore(W, p);
      score += s;
      if (s < 3) { all = false; break; }
    }
    if (all) return pts;
    if (score > bestScore) { bestScore = score; best = pts; }
  }
  return best.map((p) => (blockedAt(W, p, SPAWN.ROCK_CLEAR) || !onMainRegion(W, p) ? freePoint(W, p, SPAWN.CLEAR) : p));
}

/**
 * A random unit point of free ground on the main walkable region (not cover, not lava): within
 * minD..maxD units of `near` if given, else anywhere.
 */
function randomGround(state, W, near = null, minD = 0, maxD = 0) {
  let p = null;
  for (let i = 0; i < 40; i++) {
    if (near) {
      const w = tangentToward(near, randUnit(state));
      p = slide(near, w, (minD + rand(state) * (maxD - minD)) / W.radius)[0];
    } else p = randUnit(state);
    if (!blockedAt(W, p, SPAWN.ROCK_CLEAR) && onMainRegion(W, p)) return p;
  }
  return freePoint(W, p, SPAWN.ROCK_CLEAR);
}

/** Puts a ground rock at unit u (on the terrain; half buried on dust). */
function setGroundRock(W, rock, u) {
  const g = W.radius + height(W, u);
  rock.mode = 'ground';
  rock.p[0] = u[0] * g; rock.p[1] = u[1] * g; rock.p[2] = u[2] * g;
  rock.v[0] = 0; rock.v[1] = 0; rock.v[2] = 0;
  rock.holder = -1;
  rock.meteor = false;
  rock.seq = 0;
  rock.buried = zoneAt(W, u) === ZONE.DUST;
}

/** A player stands at unit u: feet, ground height, facing, nothing else. */
function placePlayer(W, pl, u) {
  pl.u = u.slice();
  pl.gh = height(W, pl.u);
  pl.facing = anyPerp(pl.u);
  pl.vel = [0, 0, 0];
  pl.mdir = [1, 0, 0];
}

/** Resets positions, lives and rocks and starts the next round's countdown. */
function startRound(state) {
  state.round++;
  const W = worldOfState(state);
  const r = state.rules;
  const players = state.players;
  const spawns = players.length ? spawnPoints(state, W, players.length) : [];
  for (const pl of players) {
    placePlayer(W, pl, spawns[pl.seat]);
    stopWalk(pl);
    pl.moveDir = null; pl.aiming = false; pl.aimPower = 0;
    pl.lives = r.lives; pl.invuln = 0; pl.carried = 0; pl.alive = true;
    pl.lastThrowT = -99; pl.pendingThrow = null; pl.outAt = -1; pl.place = 0; pl.digRock = -1; pl.digT = 0;
    pl.bot = pl.kind === 'bot' ? createBot(pl.seat, (state.seed + state.round * 7919) >>> 0, state.t) : null;
  }
  // Each player starts holding startCarried rocks, with a couple on the ground nearby and the
  // rest scattered at random, all on free ground.
  let id = 0;
  for (const pl of players) {
    for (let k = 0; k < r.rocksPerSeat; k++) {
      const rock = state.rocks[id++];
      rock.owner = -1; rock.holder = -1; rock.releaseT = 0; rock.timer = 0; rock.mp = null; rock.meteor = false; rock.seq = 0;
      if (k < r.startCarried) {
        setGroundRock(W, rock, pl.u);
        rock.mode = 'held'; rock.holder = pl.seat; rock.buried = false; pl.carried++;
        const hr = handRadius(W, pl.u);
        rock.p[0] = pl.u[0] * hr; rock.p[1] = pl.u[1] * hr; rock.p[2] = pl.u[2] * hr;
      } else if (k < r.startCarried + C.START_NEAR_ROCKS) {
        setGroundRock(W, rock, randomGround(state, W, pl.u, 2, 5));
      } else {
        setGroundRock(W, rock, randomGround(state, W));
      }
    }
  }
  state.winners = [];
  state.endReason = '';
  if (r.countdown > 0) {
    state.phase = 'countdown';
    state.phaseEndTick = state.tick + ticksFor(r.countdown);
    emit(state, { type: 'phase', phase: 'countdown', round: state.round });
  } else {
    beginPlay(state);
  }
}

/** The countdown is over: play starts and the round clock runs. */
function beginPlay(state) {
  state.phase = 'play';
  state.playStartTick = state.tick;
  state.phaseEndTick = state.tick + ticksFor(state.rules.roundTime);
  emit(state, { type: 'phase', phase: 'play', round: state.round });
}

/**
 * Test and tooling helper: puts a rock into flight directly. It breaks the rock budget, so use
 * it only in worlds built for tests.
 */
export function spawnFlyingRock(state, p, v, owner = -1) {
  const rock = newRock(state.rocks.length);
  rock.mode = 'flying'; rock.p = p.slice(); rock.v = v.slice(); rock.owner = owner; rock.releaseT = state.t;
  state.rocks.push(rock);
  return rock;
}

/** Puts a rock down on free ground below point p (off cover: rocks fall to its foot). */
function dropRockAt(W, rock, p) {
  let u = norm(p);
  if (blockedAt(W, u, 0)) u = freePoint(W, u, 0.2);
  setGroundRock(W, rock, u);
}

/** A rock is lost (escaped, into lava, onto the moon): it comes back as a meteor on free ground. */
function loseRock(state, W, rock) {
  rock.mode = 'incoming';
  rock.timer = C.METEOR_DELAY;
  rock.mp = randomGround(state, W);
  rock.v[0] = 0; rock.v[1] = 0; rock.v[2] = 0;
  rock.seq = 0;
  rock.buried = false;
  emit(state, { type: 'meteorWarn', rock: rock.id, at: rock.mp.slice(), delay: C.METEOR_DELAY });
}

/** A player loses their last life: out until the next round, rocks dropped around them. */
function knockOut(state, W, pl) {
  pl.alive = false;
  stopWalk(pl);
  pl.aiming = false; pl.moveDir = null; pl.pendingThrow = null; pl.aimPower = 0;
  pl.vel[0] = 0; pl.vel[1] = 0; pl.vel[2] = 0;
  pl.outAt = state.t;
  let alive = 0;
  for (const o of state.players) if (o.alive) alive++;
  pl.place = alive + 1;
  // Drop carried rocks around the body so the supply stays conserved.
  for (const rock of state.rocks) {
    if (rock.mode === 'held' && rock.holder === pl.seat) {
      setGroundRock(W, rock, randomGround(state, W, pl.u, 0.4, 1.0));
    }
  }
  pl.carried = 0;
  emit(state, { type: 'eliminated', seat: pl.seat, place: pl.place });
}

/**
 * Throws one held rock if the player has one and the cooldown has passed.
 * Returns 'ok', 'wait' (cooldown: try again shortly) or 'no' (cannot throw).
 */
function tryThrow(state, W, pl, dir, power, seq) {
  if (pl.carried <= 0) return 'no';
  if (state.t - pl.lastThrowT < C.THROW_COOLDOWN) return 'wait';
  const w = tangentOf(pl.u, dir);
  if (len(w) <= 0.5) return 'no';
  const speed = Math.max(W.minThrow, Math.min(W.maxThrow, power));
  const rock = state.rocks.find((r) => r.mode === 'held' && r.holder === pl.seat);
  if (!rock) return 'no';
  const hr = W.radius + pl.gh + C.HAND_HEIGHT;
  rock.mode = 'flying';
  rock.holder = -1;
  rock.owner = pl.seat;
  rock.p[0] = pl.u[0] * hr; rock.p[1] = pl.u[1] * hr; rock.p[2] = pl.u[2] * hr;
  rock.v[0] = w[0] * speed; rock.v[1] = w[1] * speed; rock.v[2] = w[2] * speed;
  rock.releaseT = state.t;
  rock.meteor = false;
  rock.buried = false;
  rock.seq = seq;
  pl.carried--;
  pl.lastThrowT = state.t;
  pl.throws++;
  pl.facing = w;
  pl.aiming = false;
  pl.aimPower = 0;
  stopWalk(pl);
  emit(state, { type: 'thrown', seat: pl.seat, rock: rock.id, seq, speed });
  return 'ok';
}

/** Applies one person's command (already checked by the protocol; checked again here). */
function applyCommand(state, W, cmd) {
  if (!cmd || typeof cmd !== 'object') return;
  const pl = state.players[cmd.seat];
  if (!pl || pl.kind !== 'human' || !pl.alive) return;
  switch (cmd.type) {
    case 'walk':
      if (finite3(cmd.target)) {
        const tu = norm(cmd.target);
        if (len(tu) > 0.5) setWalkTarget(W, pl, tu);
      }
      break;
    case 'stop':
      stopWalk(pl); pl.aiming = false;
      break;
    case 'aim':
      if (finite3(cmd.dir)) {
        const f = tangentOf(pl.u, cmd.dir);
        if (len(f) > 0.5) pl.facing = f;
        pl.aiming = true; stopWalk(pl);
      }
      break;
    case 'throw':
      if (finite3(cmd.dir) && Number.isFinite(cmd.power)) {
        const seq = Number.isInteger(cmd.seq) ? cmd.seq : 0;
        // A throw refused only by the short cooldown waits for it, so a release is never lost.
        if (tryThrow(state, W, pl, cmd.dir, cmd.power, seq) === 'wait') {
          pl.pendingThrow = { dir: [cmd.dir[0], cmd.dir[1], cmd.dir[2]], power: cmd.power, seq, until: state.t + C.THROW_QUEUE_TIME };
        }
      }
      break;
    default:
      break;
  }
}

/** Applies a bot's input for this step (aiming is held for as long as the bot says so). */
function applyBotInput(state, W, pl, inp) {
  if (inp.target === null) stopWalk(pl);
  else if (finite3(inp.target)) {
    const tu = norm(inp.target);
    if (len(tu) > 0.5) setWalkTarget(W, pl, tu);
  }
  pl.aiming = !!inp.aiming;
  pl.aimPower = pl.aiming && pl.bot && pl.bot.plan ? pl.bot.plan.speed : 0;
  if (finite3(inp.face) && len(inp.face) > 1e-6) {
    const f = tangentOf(pl.u, inp.face);
    if (len(f) > 0.5) pl.facing = f;
  }
  if (finite3(inp.throwDir) && Number.isFinite(inp.throwSpeed)) tryThrow(state, W, pl, inp.throwDir, inp.throwSpeed, 0);
}

/** A rock hits a player: a life lost, a short invulnerability, the rock dropped. */
function hitPlayer(state, W, pl, rock) {
  pl.lives--;
  pl.invuln = C.INVULN_TIME;
  const owner = rock.owner;
  if (owner >= 0 && owner !== pl.seat && state.players[owner]) state.players[owner].hits++;
  emit(state, { type: 'hit', seat: pl.seat, by: owner, rock: rock.id, meteor: rock.meteor, at: rock.p.slice(), lives: Math.max(0, pl.lives) });
  dropRockAt(W, rock, rock.p);
  if (pl.lives <= 0) { pl.lives = 0; knockOut(state, W, pl); }
}

/** What step() returns when nothing happened (shared, so a quiet step makes no new list). */
const NO_EVENTS = Object.freeze([]);

/**
 * Advances the match one fixed step. `commands` is a list of commands (see the top of this
 * file) to apply in order this step; null for none. Returns this step's events (a new list, or
 * a shared empty one when there were none).
 */
export function step(state, commands) {
  events = null;
  stepInner(state, commands);
  const list = events || NO_EVENTS;
  events = null;
  return list;
}

/** The body of step(). */
function stepInner(state, commands) {
  const dt = C.DT;
  const W = worldOfState(state);
  const players = state.players;
  const play = state.phase === 'play';

  if (play) {
    if (commands) for (let i = 0; i < commands.length; i++) applyCommand(state, W, commands[i]);
    let tokens = C.BOT_PLANS_PER_TICK;
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (pl.kind !== 'bot' || !pl.alive || !pl.bot) continue;
      pl.bot.mayPlan = tokens > 0;
      const inp = botInput(pl.bot, state, botIn, W);
      if (pl.bot.plannedAt === state.t) tokens--;
      applyBotInput(state, W, pl, inp);
    }
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (!pl.alive) continue;
      const q = pl.pendingThrow;
      if (q) {
        if (state.t > q.until || pl.carried <= 0 || pl.kind !== 'human') pl.pendingThrow = null;
        else if (tryThrow(state, W, pl, q.dir, q.power, q.seq) !== 'wait') pl.pendingThrow = null;
      }
      walkStep(W, pl, dt, state.tick);
      if (pl.invuln > 0) pl.invuln = Math.max(0, pl.invuln - dt);
    }
  }

  const R = W.radius;
  for (let k = 0; k < state.rocks.length; k++) {
    const rock = state.rocks[k];
    if (rock.mode === 'flying') {
      rockStep(rock.p, rock.v, dt, W, state.t);
      const p = rock.p;
      if (!finite3(p) || !finite3(rock.v)) { setGroundRock(W, rock, randomGround(state, W)); continue; }
      // Hits (before landing, so a rock skimming into someone's feet still counts).
      if (play) {
        let hit = false;
        for (let i = 0; i < players.length && !hit; i++) {
          const pl = players[i];
          if (!pl.alive || pl.invuln > 0) continue;
          if (rock.owner === i && state.t - rock.releaseT < C.SELF_IMMUNE_TIME) continue;
          const br = R + pl.gh + C.BODY_CENTRE_HEIGHT;
          const dx = p[0] - pl.u[0] * br, dy = p[1] - pl.u[1] * br, dz = p[2] - pl.u[2] * br;
          if (dx * dx + dy * dy + dz * dz < C.HIT_RADIUS * C.HIT_RADIUS) {
            hitPlayer(state, W, pl, rock);
            hit = true;
          }
        }
        if (hit) continue;
      }
      const c = rockContact(W, p, state.t + dt);
      if (c === CONTACT.GROUND) {
        const meteor = rock.meteor;
        dropRockAt(W, rock, p);
        emit(state, { type: meteor ? 'meteorLand' : 'landed', rock: rock.id, at: rock.p.slice() });
      } else if (c !== CONTACT.NONE) {
        loseRock(state, W, rock);
      }
    } else if (rock.mode === 'incoming') {
      rock.timer -= dt;
      if (rock.timer <= 0) {
        const a = R + C.METEOR_START_ALT, mp = rock.mp;
        rock.mode = 'flying';
        rock.meteor = true;
        rock.owner = -1;
        rock.releaseT = state.t;
        rock.p[0] = mp[0] * a; rock.p[1] = mp[1] * a; rock.p[2] = mp[2] * a;
        rock.v[0] = -mp[0] * C.METEOR_START_SPEED; rock.v[1] = -mp[1] * C.METEOR_START_SPEED; rock.v[2] = -mp[2] * C.METEOR_START_SPEED;
        rock.timer = 0;
      }
    } else if (rock.mode === 'held') {
      const h = players[rock.holder];
      if (h) {
        const hr = R + h.gh + C.HAND_HEIGHT;
        rock.p[0] = h.u[0] * hr; rock.p[1] = h.u[1] * hr; rock.p[2] = h.u[2] * hr;
      }
    }
  }

  // Pickups: walk within reach of a rock to take it; a half-buried one (on dust) takes DIG_TIME
  // of standing in reach.
  if (play) {
    const pr2 = C.PICKUP_RADIUS * C.PICKUP_RADIUS;
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (!pl.alive || pl.carried >= C.MAX_CARRY) { pl.digRock = -1; pl.digT = 0; continue; }
      const fr = R + pl.gh;
      const fx = pl.u[0] * fr, fy = pl.u[1] * fr, fz = pl.u[2] * fr;
      let dug = false;
      for (let k = 0; k < state.rocks.length && pl.carried < C.MAX_CARRY; k++) {
        const rock = state.rocks[k];
        if (rock.mode !== 'ground') continue;
        const dx = fx - rock.p[0], dy = fy - rock.p[1], dz = fz - rock.p[2];
        if (dx * dx + dy * dy + dz * dz > pr2) continue;
        if (rock.buried) {
          if (dug) continue;
          dug = true;
          if (pl.digRock !== rock.id) { pl.digRock = rock.id; pl.digT = 0; }
          pl.digT += dt;
          if (pl.digT < C.DIG_TIME - 1e-9) continue;
          pl.digRock = -1; pl.digT = 0;
        }
        rock.mode = 'held';
        rock.holder = i;
        rock.mp = null;
        rock.buried = false;
        pl.carried++;
        emit(state, { type: 'pickup', seat: i, rock: rock.id });
      }
      if (!dug) { pl.digRock = -1; pl.digT = 0; }
    }
  }

  state.tick++;
  state.t = state.tick * dt;
  if (play) checkRoundEnd(state);
  else if (state.phase === 'countdown' && state.tick >= state.phaseEndTick) beginPlay(state);
  else if (state.phase === 'roundEnd' && state.tick >= state.phaseEndTick) startRound(state);
}

/** Ends the round if one player (or nobody) is left or time is up, and scores it. */
function checkRoundEnd(state) {
  const players = state.players;
  let aliveN = 0;
  for (let i = 0; i < players.length; i++) if (players[i].alive) aliveN++;
  const timeUp = state.tick >= state.phaseEndTick;
  if (!(players.length > 1 && aliveN <= 1) && !timeUp) return; // the usual case: nothing to do
  const alive = players.filter((p) => p.alive);
  let winners = null;
  if (players.length > 1 && alive.length <= 1) {
    state.endReason = 'last';
    if (alive.length === 1) winners = [alive[0].seat];
    else {
      // Everyone left went out in the same step: they share the round.
      const lastT = Math.max(...players.map((p) => p.outAt));
      winners = players.filter((p) => p.outAt === lastT).map((p) => p.seat);
    }
  } else if (timeUp) {
    state.endReason = 'time';
    const best = Math.max(...alive.map((p) => p.lives));
    winners = alive.filter((p) => p.lives === best).map((p) => p.seat);
  }
  if (!winners) return;
  state.winners = winners;
  for (const s of winners) players[s].wins++;
  placePlayers(state);
  for (const pl of players) { stopWalk(pl); pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null; }
  // The match is won by the one player at the top with enough round wins. Several tied at the
  // top with enough wins play another round.
  let best = -1;
  for (const p of players) best = Math.max(best, p.wins);
  const leaders = players.filter((p) => p.wins === best);
  if (best >= state.rules.roundWins && leaders.length === 1) {
    state.phase = 'matchEnd';
    state.phaseEndTick = -1;
    state.matchWinners = [leaders[0].seat];
    emit(state, { type: 'phase', phase: 'matchEnd', round: state.round, winners: winners.slice(),
      reason: state.endReason, matchWinners: state.matchWinners.slice() });
  } else {
    state.phase = 'roundEnd';
    state.phaseEndTick = state.tick + ticksFor(state.rules.roundEndPause);
    emit(state, { type: 'phase', phase: 'roundEnd', round: state.round, winners: winners.slice(), reason: state.endReason });
  }
}

/** Places for the round just ended: winners 1st; the rest by lives, then by how late they went out. */
function placePlayers(state) {
  const w = (p) => (state.winners.includes(p.seat) ? 1 : 0);
  const order = state.players.slice().sort((a, b) => {
    if (w(a) !== w(b)) return w(b) - w(a);
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.lives !== b.lives) return b.lives - a.lives;
    return b.outAt - a.outAt;
  });
  let place = 1;
  for (let i = 0; i < order.length; i++) {
    if (i > 0) {
      const prev = order[i - 1], cur = order[i];
      const same = (w(prev) && w(cur)) || (prev.alive === cur.alive && prev.lives === cur.lives && prev.outAt === cur.outAt);
      if (!same) place = i + 1;
    }
    order[i].place = place;
  }
}

/**
 * Swaps a seat between a person and a bot, mid-match. A bot that takes over starts thinking at
 * once; a person who takes over starts standing still. Returns false for a bad seat or kind.
 */
export function setSeatKind(state, seat, kind) {
  const pl = state.players[seat];
  if (!pl || !SEAT_KINDS.includes(kind)) return false;
  if (pl.kind === kind) return true;
  pl.kind = kind;
  pl.pendingThrow = null; pl.aiming = false; pl.aimPower = 0;
  if (kind === 'bot') {
    pl.bot = createBot(seat, (state.seed ^ Math.imul(state.tick + 1, 2654435761)) >>> 0, state.t);
    pl.bot.nextThink = state.t;
  } else {
    pl.bot = null;
    stopWalk(pl);
  }
  return true;
}

/** Rocks by mode, for tests. */
export function countRocks(state) {
  const c = { ground: 0, held: 0, flying: 0, incoming: 0, total: state.rocks.length };
  for (const r of state.rocks) c[r.mode]++;
  return c;
}

/** True if any number in the state is NaN or infinite (for tests and guards). */
export function hasNaN(state) {
  for (const pl of state.players) {
    if (!finite3(pl.u) || !finite3(pl.facing) || !Number.isFinite(pl.invuln) || (pl.vel && !finite3(pl.vel)) || !Number.isFinite(pl.gh)) return true;
  }
  for (const r of state.rocks) if (!finite3(r.p) || !finite3(r.v)) return true;
  return !Number.isFinite(state.t);
}

/** A 32-bit fingerprint of the whole state (FNV-1a over its JSON), for determinism checks. */
export function hashState(state) {
  const s = JSON.stringify(state);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

