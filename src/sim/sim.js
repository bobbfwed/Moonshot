// The rules of Moonshot: a match for 2 to 8 seats on a world with terrain, in one of the game modes
// (src/sim/modes.js), free-for-all or in two teams.
// Deterministic: the same seed, rules and commands give the same state, step for step. Nothing
// here reads a clock, sets a timer or calls Math.random, and the state is plain JSON-safe data,
// so the host can hash it, copy it and send parts of it. The world (rules.world, rules.worldSeed)
// is built from its id and seed (src/sim/worlds.js) and kept outside the state.
//
//   createMatch({ seed, seats, rules })   a new match; seats: [{ kind: 'human' | 'bot', team, level }, ...]
//                                         (team 0 or 1 when rules.teams; level 'easy' | 'normal' | 'hard' for bots)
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
// respawn, sudden, meteorWarn, meteorLand, phase (countdown / play / roundEnd / matchEnd).
//
// Last One Standing: a round is a countdown (rules.countdown s), play until one player (or, in
// team play, one team) is left or rules.roundTime s pass (most lives wins; ties share the round),
// then roundEnd (rules.roundEndPause s) and the next round. The first to rules.roundWins round
// wins, alone at the top, takes the match.
// Respawn: a countdown, then one period of rules.matchTime s. A hit player is gone for
// C.RESPAWN_DELAY s and comes back far from everyone; hits score (src/sim/modes.js POINTS). The
// first to rules.scoreTarget (if set), or the leader when the clock runs out, wins; a tie at the
// clock plays on until someone (or one team) leads alone ("sudden death").
import { C, DEFAULT_RULES, RULE_LIMITS, TEAM_NONE, ticksFor } from './constants.js';
import { rand, randUnit, norm, len, cross, finite3, anyPerp, tangentOf, tangentToward, slide } from './vec.js';
import { rockStep, rockContact, CONTACT, handRadius } from './physics.js';
import { createBot, botInput, botRespawned, botWasHit, isLevel, DEFAULT_LEVEL } from './bots.js';
import { worldOfRules, isWorldId, ringClear, spherePoints } from './worlds.js';
import { height, zoneAt, blockedAt, freePoint, onMainRegion, ZONE } from './terrain.js';
import { walkStep, setWalkTarget, stopWalk } from './walk.js';
import { isModeId, modeOf, hitPoints } from './modes.js';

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
    if (isModeId(over.mode)) r.mode = over.mode;
    if (typeof over.teams === 'boolean') r.teams = over.teams;
  }
  for (const k of ['roundWins', 'lives', 'rocksPerSeat', 'startCarried', 'scoreTarget']) r[k] = Math.round(r[k]);
  r.worldSeed = Math.round(r.worldSeed) >>> 0;
  return r;
}

/** The world a match is played on. */
const worldOfState = (state) => worldOfRules(state.rules);

/** A player record for a seat. Positions are set when a round starts. */
function newPlayer(seat, kind, team = TEAM_NONE, level = DEFAULT_LEVEL) {
  return {
    seat,
    kind,
    team,                  // TEAM_NONE (free-for-all), 0 or 1
    level,                 // how strong the seat's computer player is (when it has one)
    score: 0,              // Respawn: points, whole match
    respawnT: 0,           // Respawn: s until a hit player comes back (0 while in play)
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
    winners: [],           // seats that won the round just ended (Respawn: the match)
    endReason: '',         // 'last' (one left), 'time', 'target' (Respawn: the score target), 'sudden'
    matchWinners: [],
    sudden: false,         // Respawn: tied when the clock ran out; the next lead alone wins
    scoreVer: 0,           // Respawn: counts score changes, so the end is only looked for after one...
    scoreSeen: 0,          // ...and this is the count it was last looked at
    players: seats.map((s, i) => newPlayer(i, s && s.kind === 'bot' ? 'bot' : 'human',
      r.teams ? (s && (s.team === 0 || s.team === 1) ? s.team : i % 2) : TEAM_NONE,
      s && isLevel(s.level) ? s.level : DEFAULT_LEVEL)),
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
    pl.lives = r.lives; pl.invuln = 0; pl.carried = 0; pl.alive = true; pl.respawnT = 0;
    pl.lastThrowT = -99; pl.pendingThrow = null; pl.outAt = -1; pl.place = 0; pl.digRock = -1; pl.digT = 0;
    pl.bot = pl.kind === 'bot' ? createBot(pl.seat, (state.seed + state.round * 7919) >>> 0, state.t, { level: pl.level }) : null;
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

/** The countdown is over: play starts and the clock runs (a round's, or Respawn's one period). */
function beginPlay(state) {
  state.phase = 'play';
  state.playStartTick = state.tick;
  state.phaseEndTick = state.tick + ticksFor(modeOf(state.rules).rounds ? state.rules.roundTime : state.rules.matchTime);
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

/** A player leaves play (out of lives, or gone until he respawns): still, rocks dropped around him. */
function takeOut(state, W, pl) {
  pl.alive = false;
  stopWalk(pl);
  pl.aiming = false; pl.moveDir = null; pl.pendingThrow = null; pl.aimPower = 0;
  pl.vel[0] = 0; pl.vel[1] = 0; pl.vel[2] = 0;
  pl.digRock = -1; pl.digT = 0;
  pl.outAt = state.t;
  // Drop carried rocks around the body so the supply stays conserved.
  for (const rock of state.rocks) {
    if (rock.mode === 'held' && rock.holder === pl.seat) {
      setGroundRock(W, rock, randomGround(state, W, pl.u, 0.4, 1.0));
    }
  }
  pl.carried = 0;
}

/** A player loses their last life: out until the next round. */
function knockOut(state, W, pl) {
  takeOut(state, W, pl);
  let alive = 0;
  for (const o of state.players) if (o.alive) alive++;
  pl.place = alive + 1;
  emit(state, { type: 'eliminated', seat: pl.seat, place: pl.place });
}

/** Respawn: a hit player vanishes and comes back after C.RESPAWN_DELAY s. */
function vanish(state, W, pl) {
  takeOut(state, W, pl);
  pl.respawnT = C.RESPAWN_DELAY;
  emit(state, { type: 'eliminated', seat: pl.seat, place: 0, back: C.RESPAWN_DELAY });
}

/** Good ground to come back on (free, on the main region, level enough, no hazard): grid point indexes, once per world. */
function respawnNodes(W) {
  if (!W.respawnNodes) {
    const nav = W.nav, out = [], u = [0, 0, 0];
    for (let i = 0; i < nav.n; i++) {
      if (!nav.free[i] || nav.comp[i] !== nav.mainComp) continue;
      u[0] = nav.pos[i * 3]; u[1] = nav.pos[i * 3 + 1]; u[2] = nav.pos[i * 3 + 2];
      const h = nav.height[i];
      if (h < SPAWN.H_MIN || h > SPAWN.H_MAX || zoneAt(W, u) !== ZONE.NONE || blockedAt(W, u, SPAWN.CLEAR)) continue;
      out.push(i);
    }
    W.respawnNodes = out;
  }
  return W.respawnNodes;
}

/**
 * Where a player comes back: of the good ground (respawnNodes), the point farthest from every
 * other player in play, less a penalty for being under a flying rock or a meteor's target.
 * Deterministic (no random numbers): the same state gives the same point.
 */
function respawnPoint(state, W, pl) {
  const nodes = respawnNodes(W);
  const pos = W.nav.pos, R = W.radius;
  let best = -1, bestScore = -Infinity;
  for (let n = 0; n < nodes.length; n++) {
    const i = nodes[n];
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    let near = Math.PI * R;
    for (const o of state.players) {
      if (o === pl || !o.alive) continue;
      const d = R * Math.acos(Math.max(-1, Math.min(1, x * o.u[0] + y * o.u[1] + z * o.u[2])));
      if (d < near) near = d;
    }
    let penalty = 0;
    for (const rk of state.rocks) {
      let px, py, pz;
      if (rk.mode === 'flying') { px = rk.p[0]; py = rk.p[1]; pz = rk.p[2]; } else if (rk.mode === 'incoming' && rk.mp) { px = rk.mp[0]; py = rk.mp[1]; pz = rk.mp[2]; } else continue;
      const l = Math.sqrt(px * px + py * py + pz * pz) || 1;
      const d = R * Math.acos(Math.max(-1, Math.min(1, (x * px + y * py + z * pz) / l)));
      if (d < C.RESPAWN_ROCK_CLEAR) penalty += C.RESPAWN_ROCK_CLEAR - d;
    }
    // Far enough from everyone comes first; then away from rocks; then farther still.
    const score = (near >= C.RESPAWN_FAR ? 1000 : 0) + Math.min(near, C.RESPAWN_FAR * 2) - 2 * penalty;
    if (score > bestScore) { bestScore = score; best = i; }
  }
  if (best < 0) return randomGround(state, W);
  return [pos[best * 3], pos[best * 3 + 1], pos[best * 3 + 2]];
}

/** Respawn: the player is back in play at a safe spot, briefly unhittable, empty-handed. */
function respawn(state, W, pl) {
  placePlayer(W, pl, respawnPoint(state, W, pl));
  stopWalk(pl);
  pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null;
  pl.alive = true; pl.respawnT = 0; pl.invuln = C.RESPAWN_INVULN; pl.outAt = -1;
  if (pl.bot) botRespawned(pl.bot, state.t);
  emit(state, { type: 'respawn', seat: pl.seat, at: pl.u.slice() });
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

/** A seat's team (TEAM_NONE in free-for-all), for hitPoints. */
const teamOfSeat = (state) => (s) => (state.players[s] ? state.players[s].team : TEAM_NONE);

/** Last One Standing: a life lost, a short invulnerability, the rock dropped; out at no lives. */
function hitLms(state, W, pl, rock) {
  pl.lives--;
  pl.invuln = C.INVULN_TIME;
  const owner = rock.owner;
  if (owner >= 0 && owner !== pl.seat && state.players[owner]) state.players[owner].hits++;
  emit(state, { type: 'hit', seat: pl.seat, by: owner, rock: rock.id, meteor: rock.meteor, at: rock.p.slice(), lives: Math.max(0, pl.lives) });
  dropRockAt(W, rock, rock.p);
  if (pl.lives <= 0) { pl.lives = 0; knockOut(state, W, pl); }
}

/** Respawn: the thrower scores (src/sim/modes.js POINTS), the rock drops, the player vanishes for a moment. */
function hitRespawn(state, W, pl, rock) {
  const owner = rock.owner;
  const thrower = owner >= 0 ? state.players[owner] : null;
  if (thrower) {
    thrower.score += hitPoints(owner, pl.seat, rock.meteor, teamOfSeat(state));
    if (owner !== pl.seat) thrower.hits++;
    state.scoreVer++;
  }
  emit(state, { type: 'hit', seat: pl.seat, by: owner, rock: rock.id, meteor: rock.meteor, at: rock.p.slice(), lives: pl.lives, score: thrower ? thrower.score : 0 });
  dropRockAt(W, rock, rock.p);
  vanish(state, W, pl);
}

/**
 * What differs between the modes (src/sim/modes.js), one entry per mode id:
 *   hit(state, W, player, rock)   a rock has hit a player in play
 *   checkEnd(state)               after each step of play: has the round or match ended?
 */
const MODE_RULES = {
  lms: { hit: hitLms, checkEnd: checkRoundEnd },
  respawn: { hit: hitRespawn, checkEnd: checkMatchEndRespawn },
};
const modeRules = (state) => MODE_RULES[modeOf(state.rules).id];

/** A rock hits a player: the mode decides what that costs; a computer player remembers who threw it. */
function hitPlayer(state, W, pl, rock) {
  if (pl.bot && rock.owner >= 0 && rock.owner !== pl.seat) botWasHit(pl.bot, rock.owner, state.t);
  modeRules(state).hit(state, W, pl, rock);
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
      if (!pl.alive) {
        // Respawn: a hit player comes back when his time is up.
        if (pl.respawnT > 0) {
          pl.respawnT = Math.max(0, pl.respawnT - dt);
          if (pl.respawnT <= 1e-9) respawn(state, W, pl);
        }
        continue;
      }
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
  if (play) modeRules(state).checkEnd(state);
  else if (state.phase === 'countdown' && state.tick >= state.phaseEndTick) beginPlay(state);
  else if (state.phase === 'roundEnd' && state.tick >= state.phaseEndTick) startRound(state);
}

/**
 * The sides of a match: each player alone in free-for-all, or the teams. A side is the key that
 * players on it share: their seat, or their team. Returns the side keys present, in order.
 */
const sideOf = (state, pl) => (state.rules.teams ? pl.team : pl.seat);
function sidesPresent(state) {
  const out = [];
  for (const pl of state.players) { const k = sideOf(state, pl); if (!out.includes(k)) out.push(k); }
  return out;
}
/** Every seat on any of the given sides. */
const seatsOfSides = (state, sides) => state.players.filter((p) => sides.includes(sideOf(state, p))).map((p) => p.seat);

/**
 * Last One Standing: ends the round if one side (a player, or a team) or nobody is left, or time
 * is up, and scores it. Every member of a winning team gets the round win.
 */
function checkRoundEnd(state) {
  const players = state.players;
  const teams = state.rules.teams;
  let aliveN = 0, aliveSides = 0, sideMask = 0;
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    if (!pl.alive) continue;
    aliveN++;
    const bit = 1 << (teams ? pl.team : pl.seat);
    if (!(sideMask & bit)) { sideMask |= bit; aliveSides++; }
  }
  const timeUp = state.tick >= state.phaseEndTick;
  // The usual case: nothing to do (and nothing made).
  const contest = teams ? aliveSides <= 1 : players.length > 1 && aliveN <= 1;
  if (!contest && !timeUp) return;
  const sides = sidesPresent(state);
  if (!timeUp && sides.length < 2) return; // one side alone (a test): only the clock ends it
  const alive = players.filter((p) => p.alive);
  let winSides = null;
  if (contest && sides.length > 1) {
    state.endReason = 'last';
    if (alive.length >= 1) winSides = [sideOf(state, alive[0])];
    else {
      // Everyone left went out in the same step: their sides share the round.
      const lastT = Math.max(...players.map((p) => p.outAt));
      winSides = [];
      for (const p of players) if (p.outAt === lastT && !winSides.includes(sideOf(state, p))) winSides.push(sideOf(state, p));
    }
  } else if (timeUp) {
    state.endReason = 'time';
    // Most lives left wins (a team's lives added up); ties share the round.
    const livesOf = (k) => alive.reduce((a, p) => a + (sideOf(state, p) === k ? p.lives : 0), 0);
    const aliveKeys = [];
    for (const p of alive) if (!aliveKeys.includes(sideOf(state, p))) aliveKeys.push(sideOf(state, p));
    const best = Math.max(...aliveKeys.map(livesOf));
    winSides = aliveKeys.filter((k) => livesOf(k) === best);
  }
  if (!winSides) return;
  const winners = seatsOfSides(state, winSides);
  state.winners = winners;
  for (const s of winners) players[s].wins++;
  placePlayers(state);
  for (const pl of players) { stopWalk(pl); pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null; }
  // The match is won by the one side at the top with enough round wins (a team's wins are its
  // members', who all win together). Several tied at the top with enough wins play another round.
  const winsOf = (k) => players.reduce((a, p) => Math.max(a, sideOf(state, p) === k ? p.wins : -1), -1);
  let best = -1;
  for (const k of sides) best = Math.max(best, winsOf(k));
  const leaders = sides.filter((k) => winsOf(k) === best);
  if (best >= state.rules.roundWins && leaders.length === 1) {
    state.phase = 'matchEnd';
    state.phaseEndTick = -1;
    state.matchWinners = seatsOfSides(state, leaders);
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

/** A side's score in Respawn: a player's own, or a team's members' added up. */
function sideScore(state, k) {
  let s = 0;
  for (const p of state.players) if (sideOf(state, p) === k) s += p.score;
  return s;
}

/**
 * Respawn: ends the match when a side reaches the score target, or the clock runs out with one
 * side ahead; a tie at the clock plays on ("sudden death") until one side leads alone.
 */
function checkMatchEndRespawn(state) {
  const r = state.rules;
  const timeUp = state.phaseEndTick >= 0 && state.tick >= state.phaseEndTick;
  // Most steps change no score: look further only when the clock ran out, or a score changed and
  // might decide it (and make nothing on the steps in between).
  if (!timeUp && state.scoreSeen === state.scoreVer) return;
  state.scoreSeen = state.scoreVer;
  let top = -Infinity;
  if (r.teams) {
    let a = 0, b = 0;
    for (const p of state.players) { if (p.team === 0) a += p.score; else if (p.team === 1) b += p.score; }
    top = Math.max(a, b);
  } else for (const p of state.players) if (p.score > top) top = p.score;
  if (!timeUp && !state.sudden && !(r.scoreTarget > 0 && top >= r.scoreTarget)) return;
  const sides = sidesPresent(state);
  top = -Infinity;
  for (const k of sides) top = Math.max(top, sideScore(state, k));
  const leaders = sides.filter((k) => sideScore(state, k) === top);
  let reason = '';
  if (leaders.length === 1 && r.scoreTarget > 0 && top >= r.scoreTarget) reason = 'target';
  else if (leaders.length === 1 && state.sudden) reason = 'sudden';
  else if (timeUp && !state.sudden) {
    if (leaders.length === 1) reason = 'time';
    else {
      state.sudden = true;
      state.phaseEndTick = -1;
      emit(state, { type: 'sudden' });
      return;
    }
  }
  if (!reason) return;
  state.endReason = reason;
  state.winners = seatsOfSides(state, leaders);
  state.matchWinners = state.winners.slice();
  placeByScore(state);
  for (const pl of state.players) { stopWalk(pl); pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null; }
  state.phase = 'matchEnd';
  state.phaseEndTick = -1;
  emit(state, { type: 'phase', phase: 'matchEnd', round: state.round, winners: state.winners.slice(),
    reason, matchWinners: state.matchWinners.slice() });
}

/** Respawn's places: by side score (a team's total), then by the player's own score; equals share. */
function placeByScore(state) {
  const key = (p) => [sideScore(state, sideOf(state, p)), p.score];
  const order = state.players.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    return kb[0] - ka[0] || kb[1] - ka[1] || a.seat - b.seat;
  });
  let place = 1;
  for (let i = 0; i < order.length; i++) {
    if (i > 0) {
      const ka = key(order[i - 1]), kb = key(order[i]);
      if (ka[0] !== kb[0] || ka[1] !== kb[1]) place = i + 1;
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
    pl.bot = createBot(seat, (state.seed ^ Math.imul(state.tick + 1, 2654435761)) >>> 0, state.t, { level: pl.level });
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

