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
//   { seat, type: 'throw', dir, power, seq }    throw the first rock in hand; dir is horizontal, power
//                                               in u/s (clamped to the world's range, then the rock's
//                                               kind decides its speed); seq is copied onto the rock
//   { seat, type: 'jump', charge }              jump (charge 0..1: how long the button was held)
//   { seat, type: 'catch', at }                 open a catch window that started at step `at` (the
//                                               sender's estimate of the host's step at the press)
//   { seat, type: 'swap' }                      swap the two rocks in hand (which goes first)
// Commands are only obeyed during play, from living people in human seats.
//
// Events (plain data, each with `type` and `tick`): thrown, landed, hit, pickup, eliminated,
// respawn, sudden, meteorWarn, meteorLand, phase (countdown / play / roundEnd / matchEnd); since
// 0.0.07 also jump, jumpLand, catchOpen, caught, catchMiss, knock, split, mineArm, blast.
//
// Last One Standing: a round is a countdown (rules.countdown s), play until one player (or, in
// team play, one team) is left or rules.roundTime s pass (most lives wins; ties share the round),
// then roundEnd (rules.roundEndPause s) and the next round. The first to rules.roundWins round
// wins, alone at the top, takes the match.
// Respawn: a countdown, then one period of rules.matchTime s. A hit player is gone for
// C.RESPAWN_DELAY s and comes back far from everyone; hits score (src/sim/modes.js POINTS). The
// first to rules.scoreTarget (if set), or the leader when the clock runs out, wins; a tie at the
// clock plays on until someone (or one team) leads alone ("sudden death").
//
// Moves and rock kinds (0.0.07):
//   Jump: a ballistic hop (src/sim/walk.js). In the air a player cannot walk, turn or jump again;
//   he can throw (from where his hand is) and catch, and be hit. Landing in lava costs a life (in
//   Respawn: a hit on himself) and puts him on the nearest free ground.
//   Catch: a window of C.CATCH_WINDOW s. A rock that would hit him in it goes into his hand (or, both
//   hands full, drops at his feet): no life lost, nobody scores. A window that catches nothing roots
//   him for C.CATCH_ROOT s. The window may have started up to C.CATCH_PAST s in the host's past (a
//   slow link's press), never in its future, and never overlaps another.
//   Rock kinds (src/sim/rocks.js): heavy (slower; a hit or catch knocks back), splitter (three parts
//   after 1.2 s of flight; the parts live in state.frags and vanish when they land; the splitter
//   comes back as a meteor 5 s after the last), mine (arms where it lands; goes off near anyone).
//   What each does is in KIND_RULES below.
//
// The highlights at a round's end (0.1.00) read the events; for them the simulation also says:
//   - whether a rock was thrown in the air (a jump shot): rock.air (0/1), `air: true` on its `thrown`
//     event and `jump: true` on a `hit` it makes (a splitter's parts carry their splitter's);
//   - close calls: `near` {seat, by, rock, d, air?} when a thrown rock's closest pass to a player in play
//     was within C.NEAR_MISS of his body centre without hitting him (or being caught by him). Each
//     player follows one passing rock at a time (pl.nearRock, pl.nearD: the closest so far): it starts
//     when a rock coming closer is within reach, and ends, with the event, when it goes away again or
//     stops flying (landed beside him, lost, split). At most one event per rock and player per pass;
//     nothing is made in the step for it. A rock that hits or is caught by him is no close call.
//   - setRoundEndTick(state, tick): the host decides when the pause after a round ends (it stretches
//     it for the highlights and the standings, and cuts it once everyone has seen them); without it the
//     pause is rules.roundEndPause as before.
//
// Ring shots and the awards' counters (0.0.09):
//   Every thrown rock in flight sums the angle it turns about the world's centre, step by step
//   (rock.sweep; a splitter's parts carry on from their splitter's). A hit on an opponent by a rock
//   whose sweep is from C.RING_SHOT_MIN to C.RING_SHOT_MAX (270 to 450 degrees: three quarters of the
//   way round, on its first pass; further is an ordinary hit) is a ring shot: the hit event
//   says so (ring: true), the thrower's `rings` counts it, and in Respawn it scores POINTS.ring (2).
//   Per seat, for the awards at the end of a match: throws, hits, rings, catches, flightBest (the
//   longest flight, in steps, of a thrown rock that hit an opponent) and aliveTicks (steps of play in
//   play). They live in the player records, so the hand-over checkpoint carries them.
import { C, DEFAULT_RULES, RULE_LIMITS, TEAM_NONE, ticksFor, isRingSweep } from './constants.js';
import { rand, randUnit, norm, len, cross, finite3, anyPerp, tangentOf, tangentToward, slide } from './vec.js';
import { rockStep, rockContact, CONTACT, handRadius } from './physics.js';
import { createBot, botInput, botRespawned, botWasHit, isLevel, DEFAULT_LEVEL } from './bots.js';
import { worldOfRules, isWorldId, ringClear, spherePoints } from './worlds.js';
import { height, zoneAt, blockedAt, freePoint, onMainRegion, ZONE } from './terrain.js';
import { walkStep, setWalkTarget, stopWalk, AIR, startJump, launch, canJumpAt } from './walk.js';
import { isModeId, modeOf, hitPoints, onOpponent } from './modes.js';
import { KIND, ROCK_KINDS, kindOf, assignKinds, throwSpeed } from './rocks.js';

export const PHASES = Object.freeze(['countdown', 'play', 'roundEnd', 'matchEnd']);
export const SEAT_KINDS = Object.freeze(['human', 'bot']);
export const COMMAND_TYPES = Object.freeze(['walk', 'stop', 'aim', 'throw', 'jump', 'catch', 'swap']);

/** Spawn tuning. */
const SPAWN = Object.freeze({
  TRIES: 40,            // random turns of the seat pattern tried to find good ground for everyone
  CLEAR: 1.2,           // a spawn keeps this far from cover and lava (units)
  H_MIN: -0.6,          // ...stands on ground between these heights (not in a pit, not on a peak)
  H_MAX: 0.9,
  RING_DIRS: 12,        // ...and has a ring line open in at least one of this many directions
  ROCK_CLEAR: 0.3,      // starting rocks keep this far from cover and lava
  SPECIAL_TRIES: 16,    // tries to place a special rock away from every spawn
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
    if (typeof over.specialRocks === 'boolean') r.specialRocks = over.specialRocks;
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
    gh: 0,                 // height of the feet above the world's radius (the ground's, or in the air higher)
    facing: [1, 0, 0],     // unit tangent (direction marker)
    vel: [0, 0, 0],        // velocity along the ground (units/s)
    mdir: [1, 0, 0],       // storage for moveDir
    target: null,          // walk target (unit vector) or null
    path: null,            // waypoints to the target (see walk.js)
    pathI: 0,
    moveDir: null,         // tangent of last movement (null if still)
    aiming: false,
    aimPower: 0,           // a bot's planned power while it aims (spectators may draw its path)
    air: false,            // in the air (a jump or a knock-back): feet at fp, moving at fv
    fp: [0, 0, 0],
    fv: [0, 0, 0],
    jumpTick: -1e9,        // no jump before this step (a landing's pause)
    hand: [],              // ids of the rocks held, the one to throw first first
    catchOpen: false,      // a catch window is open...
    catchFrom: -1,         // ...from this sim time to catchTo (both kept after it closes)
    catchTo: -1,
    catchGot: false,       // ...and has caught something
    catchReady: 0,         // no new window may start before this time
    rootUntil: 0,          // after a window that caught nothing: no walking, jumping or throwing until then
    knocked: false,        // knocked back by a heavy rock and still in the air: cannot act
    stunUntil: 0,          // ...nor until this time after landing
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
    // For the awards at the end of a match (0.0.09), whole match:
    rings: 0,              // ring shots that hit an opponent
    catches: 0,            // rocks caught
    flightBest: 0,         // the longest flight (steps) of a thrown rock that hit an opponent
    aliveTicks: 0,         // steps of play spent in play (not out, not waiting to come back)
    // A close call being followed (0.1.00): the rock passing near (-1 none) and its closest distance so far.
    nearRock: -1,
    nearD: 0,
    outAt: -1,
    place: 0,
    wins: 0,               // rounds won
    bot: null,             // bot brain for bot seats
  };
}

/** A rock record. Rocks are never made or destroyed during a match; index = id. */
function newRock(id) {
  return { id, mode: 'ground', p: [0, 0, 0], v: [0, 0, 0], owner: -1, holder: -1, releaseT: 0,
    timer: 0, mp: null, meteor: false, seq: 0, buried: false, kind: KIND.PLAIN, armed: false, frag0: -1, sweep: 0, air: 0 };
}

/** A splitter's part (a slot of state.frags, belonging to rock `parent`): flying, or 'none'. */
function newFrag(id, parent) {
  return { id, parent, mode: 'none', p: [0, 0, 0], v: [0, 0, 0], owner: -1, seq: 0, releaseT: 0, meteor: false, kind: KIND.SPLITTER, frag: true, sweep: 0, air: 0 };
}

/**
 * Adds to a flying rock's (or part's) sweep the angle it turned about the world's centre since
 * (x0, y0, z0), where it was before this step: the sum, along its flight, is how far round the
 * world it has gone (ring shots, 0.0.09). Makes no objects.
 */
function addSweep(rock, x0, y0, z0) {
  const p = rock.p;
  const cx = y0 * p[2] - z0 * p[1], cy = z0 * p[0] - x0 * p[2], cz = x0 * p[1] - y0 * p[0];
  rock.sweep += Math.atan2(Math.sqrt(cx * cx + cy * cy + cz * cz), x0 * p[0] + y0 * p[1] + z0 * p[2]);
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
    frags: [],             // the splitters' parts: rock.frag0 is the first slot of each splitter's
  };
  for (let i = 0; i < seats.length * r.rocksPerSeat; i++) state.rocks.push(newRock(i));
  // Each rock's kind, from the world's seed (src/sim/rocks.js); every splitter gets its part slots.
  const kinds = assignKinds(r, state.rocks.length);
  for (const rock of state.rocks) {
    rock.kind = kinds[rock.id];
    const sp = kindOf(rock.kind).split;
    if (sp) {
      rock.frag0 = state.frags.length;
      for (let j = 0; j < sp.parts; j++) state.frags.push(newFrag(state.frags.length, rock.id));
    }
  }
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

/** True if unit p is within `d` units (along the ground) of any of the points in `list`. */
function nearAny(W, p, list, d) {
  const c = Math.cos(d / W.radius);
  for (const q of list) if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] > c) return true;
  return false;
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
  rock.armed = false;
  rock.sweep = 0;
  rock.air = 0;
  rock.buried = zoneAt(W, u) === ZONE.DUST;
}

/** A player stands at unit u: feet, ground height, facing, nothing else. */
function placePlayer(W, pl, u) {
  pl.u = u.slice();
  pl.gh = height(W, pl.u);
  pl.facing = anyPerp(pl.u);
  pl.vel = [0, 0, 0];
  pl.mdir = [1, 0, 0];
  pl.air = false;
  pl.fv[0] = 0; pl.fv[1] = 0; pl.fv[2] = 0;
}

/** A player's moves are reset (a new round, a respawn): nothing open, nothing waiting. */
function resetMoves(pl) {
  pl.air = false; pl.knocked = false; pl.stunUntil = 0; pl.rootUntil = 0; pl.jumpTick = -1e9;
  pl.catchOpen = false; pl.catchFrom = -1; pl.catchTo = -1; pl.catchGot = false; pl.catchReady = 0;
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
    resetMoves(pl);
    pl.moveDir = null; pl.aiming = false; pl.aimPower = 0;
    pl.lives = r.lives; pl.invuln = 0; pl.carried = 0; pl.hand.length = 0; pl.alive = true; pl.respawnT = 0;
    pl.lastThrowT = -99; pl.pendingThrow = null; pl.outAt = -1; pl.place = 0; pl.digRock = -1; pl.digT = 0;
    pl.nearRock = -1; pl.nearD = 0;
    pl.bot = pl.kind === 'bot' ? createBot(pl.seat, (state.seed + state.round * 7919) >>> 0, state.t, { level: pl.level }) : null;
  }
  for (const f of state.frags) f.mode = 'none';
  // Each player starts holding startCarried rocks, with a couple on the ground nearby (plain ones
  // while there are any), and the rest scattered at random, all on free ground; a special rock is
  // kept SPECIAL_SPAWN_CLEAR from every spawn, so nobody starts beside one.
  const plain = [], special = [];
  for (const rock of state.rocks) {
    rock.owner = -1; rock.holder = -1; rock.releaseT = 0; rock.timer = 0; rock.mp = null; rock.meteor = false; rock.seq = 0; rock.armed = false;
    (rock.kind === KIND.PLAIN ? plain : special).push(rock);
  }
  let pi = 0, si = 0;
  const take = () => (pi < plain.length ? plain[pi++] : special[si++]);
  const own = Math.min(r.rocksPerSeat, r.startCarried + C.START_NEAR_ROCKS);
  for (const pl of players) {
    for (let k = 0; k < own; k++) {
      const rock = take();
      if (k < r.startCarried) {
        setGroundRock(W, rock, pl.u);
        rock.mode = 'held'; rock.holder = pl.seat; rock.buried = false; pl.carried++; pl.hand.push(rock.id);
        const hr = handRadius(W, pl.u);
        rock.p[0] = pl.u[0] * hr; rock.p[1] = pl.u[1] * hr; rock.p[2] = pl.u[2] * hr;
      } else {
        setGroundRock(W, rock, randomGround(state, W, pl.u, 2, 5));
      }
    }
  }
  while (pi < plain.length || si < special.length) {
    const rock = take();
    let p = randomGround(state, W);
    if (rock.kind !== KIND.PLAIN) {
      for (let t = 0; t < SPAWN.SPECIAL_TRIES && nearAny(W, p, spawns, C.SPECIAL_SPAWN_CLEAR); t++) p = randomGround(state, W);
    }
    setGroundRock(W, rock, p);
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
 * it only in worlds built for tests. `kind` (a KIND id) is plain unless given.
 */
export function spawnFlyingRock(state, p, v, owner = -1, kind = KIND.PLAIN) {
  const rock = newRock(state.rocks.length);
  rock.mode = 'flying'; rock.p = p.slice(); rock.v = v.slice(); rock.owner = owner; rock.releaseT = state.t;
  rock.kind = kind;
  const sp = kindOf(kind).split;
  if (sp) {
    rock.frag0 = state.frags.length;
    for (let j = 0; j < sp.parts; j++) state.frags.push(newFrag(state.frags.length, rock.id));
  }
  state.rocks.push(rock);
  return rock;
}

/** Puts a rock down on free ground below point p (off cover: rocks fall to its foot). */
function dropRockAt(W, rock, p) {
  let u = norm(p);
  if (blockedAt(W, u, 0)) u = freePoint(W, u, 0.2);
  setGroundRock(W, rock, u);
}

/** A rock is lost (escaped, into lava, onto the moon, a mine gone off): it comes back as a meteor on free ground. */
function loseRock(state, W, rock) {
  rock.mode = 'incoming';
  rock.timer = C.METEOR_DELAY;
  rock.mp = randomGround(state, W);
  rock.v[0] = 0; rock.v[1] = 0; rock.v[2] = 0;
  rock.seq = 0;
  rock.buried = false;
  rock.armed = false;
  rock.sweep = 0;
  rock.air = 0;
  emit(state, { type: 'meteorWarn', rock: rock.id, at: rock.mp.slice(), delay: C.METEOR_DELAY });
}

/** The ids in a player's hand: `id` taken out (if there). */
function handRemove(pl, id) {
  const i = pl.hand.indexOf(id);
  if (i >= 0) pl.hand.splice(i, 1);
}

/** A player leaves play (out of lives, or gone until he respawns): still, rocks dropped around him. */
function takeOut(state, W, pl) {
  pl.alive = false;
  stopWalk(pl);
  pl.aiming = false; pl.moveDir = null; pl.pendingThrow = null; pl.aimPower = 0;
  pl.vel[0] = 0; pl.vel[1] = 0; pl.vel[2] = 0;
  pl.digRock = -1; pl.digT = 0;
  pl.nearRock = -1; pl.nearD = 0;
  pl.outAt = state.t;
  if (pl.air) { pl.air = false; pl.gh = height(W, pl.u); }
  resetMoves(pl);
  // Drop carried rocks around the body so the supply stays conserved.
  for (const rock of state.rocks) {
    if (rock.mode === 'held' && rock.holder === pl.seat) {
      setGroundRock(W, rock, randomGround(state, W, pl.u, 0.4, 1.0));
    }
  }
  pl.carried = 0;
  pl.hand.length = 0;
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
 * other player in play, less a penalty for being under a flying rock, a meteor's target or next
 * to a mine. Deterministic (no random numbers): the same state gives the same point.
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
      if (rk.mode === 'flying' || rk.mode === 'mine') { px = rk.p[0]; py = rk.p[1]; pz = rk.p[2]; } else if (rk.mode === 'incoming' && rk.mp) { px = rk.mp[0]; py = rk.mp[1]; pz = rk.mp[2]; } else continue;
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
  resetMoves(pl);
  pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null;
  pl.alive = true; pl.respawnT = 0; pl.invuln = C.RESPAWN_INVULN; pl.outAt = -1;
  if (pl.bot) botRespawned(pl.bot, state.t);
  emit(state, { type: 'respawn', seat: pl.seat, at: pl.u.slice() });
}

// ---- What a player may do now ----------------------------------------------------------------------

/** Not knocked back, not getting up from one. */
const free = (state, pl) => !pl.knocked && state.t >= pl.stunUntil - 1e-9;
/** Rooted after a catch that caught nothing. */
const rooted = (state, pl) => state.t < pl.rootUntil - 1e-9;

/**
 * Throws the first rock in hand if the player has one, may act, and the cooldown has passed.
 * Returns 'ok', 'wait' (cooldown: try again shortly) or 'no' (cannot throw).
 */
function tryThrow(state, W, pl, dir, power, seq) {
  if (pl.carried <= 0 || !free(state, pl) || rooted(state, pl)) return 'no';
  if (state.t - pl.lastThrowT < C.THROW_COOLDOWN) return 'wait';
  const w = tangentOf(pl.u, dir);
  if (len(w) <= 0.5) return 'no';
  let rock = pl.hand.length ? state.rocks[pl.hand[0]] : null;
  if (!rock || rock.mode !== 'held' || rock.holder !== pl.seat) rock = state.rocks.find((r) => r.mode === 'held' && r.holder === pl.seat);
  if (!rock) return 'no';
  handRemove(pl, rock.id);
  const speed = throwSpeed(W, rock.kind, Math.max(W.minThrow, Math.min(W.maxThrow, power)));
  // From the hand: HAND_HEIGHT above the feet (in the air too), along the ground at that point.
  const hr = W.radius + pl.gh + C.HAND_HEIGHT;
  rock.mode = 'flying';
  rock.holder = -1;
  rock.owner = pl.seat;
  rock.p[0] = pl.u[0] * hr; rock.p[1] = pl.u[1] * hr; rock.p[2] = pl.u[2] * hr;
  rock.v[0] = w[0] * speed; rock.v[1] = w[1] * speed; rock.v[2] = w[2] * speed;
  rock.releaseT = state.t;
  rock.meteor = false;
  rock.buried = false;
  rock.armed = false;
  rock.sweep = 0;
  // Thrown in the air (a jump shot, for the highlights; 0.1.00).
  rock.air = pl.air ? 1 : 0;
  rock.seq = seq;
  pl.carried--;
  pl.lastThrowT = state.t;
  pl.throws++;
  pl.facing = w;
  pl.aiming = false;
  pl.aimPower = 0;
  if (!pl.air) stopWalk(pl);
  const ev = { type: 'thrown', seat: pl.seat, rock: rock.id, seq, speed };
  if (rock.air) ev.air = true;
  emit(state, ev);
  return 'ok';
}

/** A jump with `charge` (0..1) if the player stands and may act. Returns true if he jumped. */
function tryJump(state, W, pl, charge) {
  if (!free(state, pl) || rooted(state, pl) || !canJumpAt(pl, state.tick)) return false;
  startJump(W, pl, charge);
  emit(state, { type: 'jump', seat: pl.seat, at: pl.u.slice(), charge: Math.round(Math.max(0, Math.min(1, charge)) * 100) / 100 });
  return true;
}

/**
 * Opens a catch window that started at step `at` (the press, by the sender's estimate of the host's
 * clock): at most C.CATCH_PAST in the past (an older start counts as that), a start up to
 * C.CATCH_FUTURE ahead counts as now, one further ahead is refused; so is a window that would overlap
 * the last, or one before the lockout of the last press is over. Returns true if opened.
 */
function tryCatch(state, pl, at) {
  if (!free(state, pl)) return false;
  const now = state.tick;
  if (at > now + ticksFor(C.CATCH_FUTURE)) return false;
  const start = Math.max(Math.min(at, now), now - ticksFor(C.CATCH_PAST));
  const s = start * C.DT;
  if (pl.catchOpen || s < pl.catchTo - 1e-9 || s < pl.catchReady - C.DT - 1e-9) return false;
  pl.catchOpen = true; pl.catchGot = false;
  pl.catchFrom = s; pl.catchTo = s + C.CATCH_WINDOW;
  pl.catchReady = s + C.CATCH_LOCKOUT;
  emit(state, { type: 'catchOpen', seat: pl.seat, from: start });
  return true;
}

/** A catch window has closed: nothing caught roots the player (no walking, jumping or throwing). */
function closeCatch(state, pl) {
  pl.catchOpen = false;
  if (pl.catchGot) return;
  pl.rootUntil = pl.catchTo + C.CATCH_ROOT;
  if (!pl.air) stopWalk(pl);
  pl.aiming = false;
  pl.pendingThrow = null;
  emit(state, { type: 'catchMiss', seat: pl.seat });
}

/** Swaps the two rocks in hand (the other goes first). */
function swapHand(pl) {
  if (pl.hand.length < 2) return;
  const a = pl.hand[0];
  pl.hand[0] = pl.hand[1];
  pl.hand[1] = a;
}

/** Applies one person's command (already checked by the protocol; checked again here). */
function applyCommand(state, W, cmd) {
  if (!cmd || typeof cmd !== 'object') return;
  const pl = state.players[cmd.seat];
  if (!pl || pl.kind !== 'human' || !pl.alive) return;
  switch (cmd.type) {
    case 'walk':
      // Not in the air, not knocked back or rooted.
      if (finite3(cmd.target) && !pl.air && free(state, pl) && !rooted(state, pl)) {
        const tu = norm(cmd.target);
        if (len(tu) > 0.5) setWalkTarget(W, pl, tu);
      }
      break;
    case 'stop':
      if (!pl.air) stopWalk(pl);
      pl.aiming = false;
      break;
    case 'aim':
      if (finite3(cmd.dir) && free(state, pl)) {
        const f = tangentOf(pl.u, cmd.dir);
        if (len(f) > 0.5) pl.facing = f;
        pl.aiming = true;
        if (!pl.air) stopWalk(pl);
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
    case 'jump':
      if (Number.isFinite(cmd.charge)) tryJump(state, W, pl, cmd.charge);
      break;
    case 'catch':
      if (Number.isInteger(cmd.at)) tryCatch(state, pl, cmd.at);
      break;
    case 'swap':
      swapHand(pl);
      break;
    default:
      break;
  }
}

/** Applies a bot's input for this step (aiming is held for as long as the bot says so). */
function applyBotInput(state, W, pl, inp) {
  const may = free(state, pl), moves = may && !rooted(state, pl);
  if (moves && !pl.air) {
    if (inp.target === null) stopWalk(pl);
    else if (finite3(inp.target)) {
      const tu = norm(inp.target);
      if (len(tu) > 0.5) setWalkTarget(W, pl, tu);
    }
  }
  pl.aiming = may && !!inp.aiming;
  pl.aimPower = pl.aiming && pl.bot && pl.bot.plan ? pl.bot.plan.power : 0;
  if (finite3(inp.face) && len(inp.face) > 1e-6 && may) {
    const f = tangentOf(pl.u, inp.face);
    if (len(f) > 0.5) pl.facing = f;
  }
  if (inp.swap) swapHand(pl);
  if (inp.catchNow) tryCatch(state, pl, state.tick);
  if (Number.isFinite(inp.jump)) tryJump(state, W, pl, inp.jump);
  if (finite3(inp.throwDir) && Number.isFinite(inp.throwSpeed)) tryThrow(state, W, pl, inp.throwDir, inp.throwSpeed, 0);
}

// ---- Hits ------------------------------------------------------------------------------------------------

/** A seat's team (TEAM_NONE in free-for-all), for hitPoints. */
const teamOfSeat = (state) => (s) => (state.players[s] ? state.players[s].team : TEAM_NONE);

/**
 * The 'hit' event for a hit on `pl` from `src` = { owner, meteor, rock (id, or -1), at, cause
 * ('' a rock, 'lava', 'mine'), kind, frag, ring (a ring shot on an opponent), flight (steps since
 * the throw, or -1) }.
 */
function hitEvent(state, pl, src, more) {
  const ev = { type: 'hit', seat: pl.seat, by: src.owner, meteor: src.meteor, at: src.at, lives: Math.max(0, pl.lives), ...more };
  if (src.rock >= 0) ev.rock = src.rock;
  if (src.cause) ev.cause = src.cause;
  if (src.kind) ev.kind = src.kind;
  if (src.frag) ev.frag = true;
  if (src.ring) ev.ring = true;
  if (src.jump) ev.jump = true;
  emit(state, ev);
}

/**
 * The thrower's counters for the awards (0.0.09): a ring shot, and the longest flight of a rock
 * that hit an opponent (a hit on yourself or a team-mate counts for neither).
 */
function countHit(state, pl, src) {
  const thrower = src.owner >= 0 ? state.players[src.owner] : null;
  if (!thrower || !onOpponent(src.owner, pl.seat, teamOfSeat(state))) return;
  if (src.ring) thrower.rings++;
  if (src.flight > thrower.flightBest) thrower.flightBest = src.flight;
}

/** Last One Standing: a life lost, a short invulnerability; out at no lives. */
function hitLms(state, W, pl, src) {
  pl.lives--;
  pl.invuln = C.INVULN_TIME;
  const owner = src.owner;
  if (owner >= 0 && owner !== pl.seat && state.players[owner]) state.players[owner].hits++;
  hitEvent(state, pl, src, null);
  if (pl.lives <= 0) { pl.lives = 0; knockOut(state, W, pl); }
}

/** Respawn: the thrower scores (src/sim/modes.js POINTS), the player vanishes for a moment. */
function hitRespawn(state, W, pl, src) {
  const owner = src.owner;
  const thrower = owner >= 0 ? state.players[owner] : null;
  if (thrower) {
    thrower.score += hitPoints(owner, pl.seat, src.meteor, teamOfSeat(state), src.ring);
    if (owner !== pl.seat) thrower.hits++;
    state.scoreVer++;
  }
  hitEvent(state, pl, src, { score: thrower ? thrower.score : 0 });
  vanish(state, W, pl);
}

/**
 * What differs between the modes (src/sim/modes.js), one entry per mode id:
 *   hit(state, W, player, src)    a rock (or a mine, or lava) has hit a player in play
 *   checkEnd(state)               after each step of play: has the round or match ended?
 */
const MODE_RULES = {
  lms: { hit: hitLms, checkEnd: checkRoundEnd },
  respawn: { hit: hitRespawn, checkEnd: checkMatchEndRespawn },
};
const modeRules = (state) => MODE_RULES[modeOf(state.rules).id];

/** A hit: the mode decides what it costs; a computer player remembers who threw it. */
function hitPlayer(state, W, pl, src) {
  if (pl.bot && src.owner >= 0 && src.owner !== pl.seat) botWasHit(pl.bot, src.owner, state.t);
  // A hit is no close call (0.1.00): a pass being followed ends without one.
  pl.nearRock = -1; pl.nearD = 0;
  countHit(state, pl, src);
  modeRules(state).hit(state, W, pl, src);
}

/** A hit's description, made for each hit (they are rare). */
const hitSrc = (owner, meteor, rock, at, cause = '', kind = 0, frag = false, ring = false, flight = -1, jump = false) => ({ owner, meteor, rock, at, cause, kind, frag, ring, flight, jump });

/**
 * A thrown rock (or part) hitting `pl`: was it a ring shot (its sweep since the throw is from
 * C.RING_SHOT_MIN to C.RING_SHOT_MAX, and he is an opponent of its thrower), how long it flew (steps;
 * -1 for a meteor), and was it thrown in the air (a jump shot, 0.1.00).
 */
function rockHitSrc(state, pl, rock, isFrag) {
  const thrown = rock.owner >= 0 && !rock.meteor;
  const ring = thrown && isRingSweep(rock.sweep) && onOpponent(rock.owner, pl.seat, teamOfSeat(state));
  const flight = thrown ? Math.max(0, Math.round((state.t - rock.releaseT) / C.DT)) : -1;
  return hitSrc(rock.owner, rock.meteor, isFrag ? rock.parent : rock.id, rock.p.slice(), '', rock.kind, isFrag, ring, flight, thrown && rock.air === 1);
}

/**
 * A heavy rock (its velocity vel at the impact) knocks the player back: a short hop along the
 * rock's way and up, in the air from where he is (added to any speed he already had there); no
 * acting until he lands plus C.KNOCK_STUN.
 */
function knockBack(state, W, pl, vel) {
  const u = pl.u;
  const d = vel[0] * u[0] + vel[1] * u[1] + vel[2] * u[2];
  let fx = vel[0] - u[0] * d, fy = vel[1] - u[1] * d, fz = vel[2] - u[2] * d;
  let fl = Math.sqrt(fx * fx + fy * fy + fz * fz);
  if (fl < 1e-6) { fx = -pl.facing[0]; fy = -pl.facing[1]; fz = -pl.facing[2]; fl = 1; }
  const k = C.KNOCK_FWD / fl;
  let vx = fx * k + u[0] * C.KNOCK_UP, vy = fy * k + u[1] * C.KNOCK_UP, vz = fz * k + u[2] * C.KNOCK_UP;
  if (pl.air) { vx += pl.fv[0]; vy += pl.fv[1]; vz += pl.fv[2]; }
  launch(W, pl, vx, vy, vz);
  pl.knocked = true;
  pl.pendingThrow = null;
  emit(state, { type: 'knock', seat: pl.seat, at: pl.u.slice() });
}

/**
 * A flying rock (or a splitter's part) caught by `pl`: into his hand if he holds fewer than
 * C.MAX_CARRY, else dropped at his feet; a part is simply gone. A heavy rock still knocks him back.
 */
function catchRock(state, W, pl, rock, isFrag) {
  pl.catchGot = true;
  pl.nearRock = -1; pl.nearD = 0; // a catch is no close call (0.1.00)
  pl.catchReady = Math.min(pl.catchReady, pl.catchFrom + C.CATCH_AGAIN);
  pl.catches++;
  const at = rock.p.slice();
  const vel = rock.v.slice();
  const owner = rock.owner, meteor = rock.meteor;
  let drop = false;
  if (isFrag) fragGone(state, W, rock);
  else if (pl.carried < C.MAX_CARRY) {
    rock.mode = 'held'; rock.holder = pl.seat; rock.meteor = false; rock.buried = false; rock.mp = null; rock.armed = false; rock.sweep = 0; rock.air = 0;
    pl.carried++;
    pl.hand.push(rock.id);
  } else {
    dropRockAt(W, rock, pl.u);
    drop = true;
  }
  const ev = { type: 'caught', seat: pl.seat, rock: isFrag ? rock.parent : rock.id, by: owner, meteor, at };
  if (drop) ev.drop = true;
  if (isFrag) ev.frag = true;
  emit(state, ev);
  if (!isFrag && kindOf(rock.kind).knock) knockBack(state, W, pl, vel);
}

/**
 * A flying rock (or part) at p checked against every player in play: caught by an open catch
 * window, or a hit (then the rock lies where it hit; a part is gone). Returns true if it met someone.
 */
function meetPlayers(state, W, rock, isFrag) {
  const players = state.players, p = rock.p, R = W.radius;
  const kd = kindOf(rock.kind);
  const hr = isFrag && kd.split ? kd.split.hitR : kd.hitR;
  const hr2 = hr * hr;
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    if (!pl.alive) continue;
    if (rock.owner === i && state.t - rock.releaseT < C.SELF_IMMUNE_TIME) continue;
    const br = R + pl.gh + C.BODY_CENTRE_HEIGHT;
    const dx = p[0] - pl.u[0] * br, dy = p[1] - pl.u[1] * br, dz = p[2] - pl.u[2] * br;
    if (dx * dx + dy * dy + dz * dz >= hr2) continue;
    if (pl.catchOpen && state.t >= pl.catchFrom - 1e-9) { catchRock(state, W, pl, rock, isFrag); return true; }
    if (pl.invuln > 0) continue;
    const vel = kd.knock ? rock.v.slice() : null;
    hitPlayer(state, W, pl, rockHitSrc(state, pl, rock, isFrag));
    if (isFrag) fragGone(state, W, rock);
    else dropRockAt(W, rock, p);
    // A heavy rock knocks a player still standing back (in Respawn the hit takes him out anyway).
    if (vel && pl.alive) knockBack(state, W, pl, vel);
    return true;
  }
  return false;
}

// ---- What each kind of rock does (src/sim/rocks.js holds the numbers) --------------------------------

/** A splitter in flight long enough: three parts fanning out from where it is; the rock itself waits. */
function splitRock(state, W, rock, sp) {
  const p = rock.p, v = rock.v;
  const r = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]) || 1;
  const ux = p[0] / r, uy = p[1] / r, uz = p[2] / r;
  // Turned about the local up (Rodrigues): the speed is kept.
  const cx = uy * v[2] - uz * v[1], cy = uz * v[0] - ux * v[2], cz = ux * v[1] - uy * v[0];
  const d = ux * v[0] + uy * v[1] + uz * v[2];
  for (let j = 0; j < sp.parts; j++) {
    const f = state.frags[rock.frag0 + j];
    if (!f) continue;
    const a = (j - (sp.parts - 1) / 2) * sp.fan, c = Math.cos(a), s = Math.sin(a);
    f.mode = 'flying';
    f.p[0] = p[0]; f.p[1] = p[1]; f.p[2] = p[2];
    f.v[0] = v[0] * c + cx * s + ux * d * (1 - c);
    f.v[1] = v[1] * c + cy * s + uy * d * (1 - c);
    f.v[2] = v[2] * c + cz * s + uz * d * (1 - c);
    f.owner = rock.owner; f.seq = rock.seq; f.releaseT = rock.releaseT; f.sweep = rock.sweep; f.air = rock.air;
  }
  rock.mode = 'split';
  rock.sweep = 0;
  emit(state, { type: 'split', rock: rock.id, at: p.slice() });
}

/** A splitter's part is gone; when the last of them is, the splitter comes back as a meteor. */
function fragGone(state, W, f) {
  f.mode = 'none';
  f.sweep = 0;
  f.air = 0;
  const rock = state.rocks[f.parent];
  if (!rock || rock.mode !== 'split') return;
  const n = kindOf(rock.kind).split.parts;
  for (let j = 0; j < n; j++) if (state.frags[rock.frag0 + j].mode !== 'none') return;
  loseRock(state, W, rock);
}

/** A mine goes off: everyone within its reach (feet) is hit by its thrower's mine; it comes back as a meteor. */
function blast(state, W, rock, m) {
  const at = rock.p.slice();
  emit(state, { type: 'blast', rock: rock.id, at, by: rock.owner });
  const R = W.radius, r2 = m.reach * m.reach;
  for (const pl of state.players) {
    if (!pl.alive || pl.invuln > 0) continue;
    const fr = R + pl.gh;
    const dx = pl.u[0] * fr - at[0], dy = pl.u[1] * fr - at[1], dz = pl.u[2] * fr - at[2];
    if (dx * dx + dy * dy + dz * dz <= r2) hitPlayer(state, W, pl, hitSrc(rock.owner, false, rock.id, at, 'mine', rock.kind));
  }
  loseRock(state, W, rock);
}

/** A mine on the ground: arms, waits for someone to come near (in play), and is gone after its time. */
function mineStep(state, W, rock, play) {
  const m = kindOf(rock.kind).mine;
  if (!m) { rock.mode = 'ground'; return; }
  rock.timer += C.DT;
  if (!rock.armed) {
    if (rock.timer < m.arm - 1e-9) return;
    rock.armed = true;
    emit(state, { type: 'mineArm', rock: rock.id, at: rock.p.slice() });
  }
  if (rock.timer >= m.arm + m.life - 1e-9) { loseRock(state, W, rock); return; }
  if (!play) return;
  const R = W.radius, r2 = m.reach * m.reach, p = rock.p;
  for (const pl of state.players) {
    if (!pl.alive) continue;
    const fr = R + pl.gh;
    const dx = pl.u[0] * fr - p[0], dy = pl.u[1] * fr - p[1], dz = pl.u[2] * fr - p[2];
    if (dx * dx + dy * dy + dz * dz <= r2) { blast(state, W, rock, m); return; }
  }
}

/**
 * What a kind does in flight and on landing, one entry per behaviour (a kind's record in
 * src/sim/rocks.js says which it has):
 *   inFlight(state, W, rock, kd)   after each step of flight: true if the rock is no longer flying
 *   landed(state, W, rock, kd)     it has just come down on the ground (thrown, not a meteor)
 */
const KIND_RULES = {
  split: {
    inFlight(state, W, rock, kd) {
      if (rock.meteor || rock.owner < 0 || state.t + C.DT - rock.releaseT < kd.split.after - 1e-9) return false;
      splitRock(state, W, rock, kd.split);
      return true;
    },
  },
  mine: {
    landed(state, W, rock) { rock.mode = 'mine'; rock.timer = 0; rock.armed = false; rock.buried = false; },
  },
};
/** Each kind's behaviours from KIND_RULES, by kind id (built once: the kind records are frozen data). */
const BEHAVIOURS = ROCK_KINDS.map((kd) => ({
  inFlight: kd.split ? KIND_RULES.split.inFlight : null,
  landed: kd.mine ? KIND_RULES.mine.landed : null,
}));
const rulesOf = (kd) => BEHAVIOURS[kd.id] || BEHAVIOURS[0];

/** A player's feet have met the ground: the end of a knock-back, and lava's price. */
function landedPlayer(state, W, pl, code) {
  if (pl.knocked) { pl.knocked = false; pl.stunUntil = state.t + C.DT + C.KNOCK_STUN; }
  emit(state, { type: 'jumpLand', seat: pl.seat, at: pl.u.slice() });
  // Lava: a life (in Respawn a hit on himself), unless he cannot be hurt just now; he already stands
  // on the nearest free ground (src/sim/walk.js).
  if (code === AIR.LAVA && pl.invuln <= 0) {
    const r = W.radius + pl.gh;
    hitPlayer(state, W, pl, hitSrc(pl.seat, false, -1, [pl.u[0] * r, pl.u[1] * r, pl.u[2] * r], 'lava'));
  }
}

// ---- Close calls (0.1.00) -------------------------------------------------------------------------

/** C.NEAR_MISS squared. */
const NEAR2 = C.NEAR_MISS * C.NEAR_MISS;

/**
 * A thrown rock in flight at p, checked against every player in play for a close call (see the top of
 * this file): a pass starts when the rock, coming closer, is within C.NEAR_MISS of his body centre (not
 * his own rock just thrown, not while he cannot be hurt), and ends, with a `near` event, at its closest.
 * Makes no objects.
 */
function nearPass(state, W, rock) {
  const players = state.players, p = rock.p, v = rock.v, R = W.radius;
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    if (!pl.alive) continue;
    const following = pl.nearRock === rock.id;
    if (!following && pl.nearRock >= 0) continue; // one pass at a time per player
    const br = R + pl.gh + C.BODY_CENTRE_HEIGHT;
    const dx = p[0] - pl.u[0] * br, dy = p[1] - pl.u[1] * br, dz = p[2] - pl.u[2] * br;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (!following) {
      if (d2 >= NEAR2 || pl.invuln > 0) continue;
      if (rock.owner === i && state.t - rock.releaseT < C.SELF_IMMUNE_TIME) continue;
      // Only a rock still coming closer (not one moving away from him, as his own just thrown).
      if (dx * v[0] + dy * v[1] + dz * v[2] >= 0) continue;
      pl.nearRock = rock.id;
      pl.nearD = Math.sqrt(d2);
      continue;
    }
    const d = Math.sqrt(d2);
    if (d < pl.nearD) { pl.nearD = d; continue; }
    nearDone(state, pl);
  }
}

/** A close call's pass is over: the event (its closest distance, whether he was in the air), and nothing followed. */
function nearDone(state, pl) {
  const rock = state.rocks[pl.nearRock];
  if (rock && rock.owner >= 0) {
    const ev = { type: 'near', seat: pl.seat, by: rock.owner, rock: rock.id, d: Math.round(pl.nearD * 100) / 100 };
    if (rock.kind) ev.kind = rock.kind;
    if (pl.air) ev.air = true;
    emit(state, ev);
  }
  pl.nearRock = -1;
  pl.nearD = 0;
}

/**
 * The host decides when the pause after a round ends (0.1.00): the next round's countdown starts at
 * step `tick` (never before the next step). Only in that pause; returns false otherwise. The host
 * stretches the pause for the highlights and the standings and cuts it once everyone has seen them;
 * the step it is set to travels in the state (so a new host after a hand-over keeps it).
 */
export function setRoundEndTick(state, tick) {
  if (!state || state.phase !== 'roundEnd' || !Number.isFinite(tick)) return false;
  state.phaseEndTick = Math.max(state.tick + 1, Math.round(tick));
  return true;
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
  }
  // Players move in play; in the pause after a round, one in the air still comes down.
  for (let i = 0; i < players.length; i++) {
    const pl = players[i];
    if (!play && !pl.air) continue;
    if (!pl.alive) {
      // Respawn: a hit player comes back when his time is up.
      if (play && pl.respawnT > 0) {
        pl.respawnT = Math.max(0, pl.respawnT - dt);
        if (pl.respawnT <= 1e-9) respawn(state, W, pl);
      }
      continue;
    }
    if (play) pl.aliveTicks++;
    if (pl.catchOpen && state.t >= pl.catchTo - 1e-9) closeCatch(state, pl);
    const q = pl.pendingThrow;
    if (q) {
      if (state.t > q.until || pl.carried <= 0 || pl.kind !== 'human') pl.pendingThrow = null;
      else if (tryThrow(state, W, pl, q.dir, q.power, q.seq) !== 'wait') pl.pendingThrow = null;
    }
    const code = walkStep(W, pl, dt, state.tick);
    if (code >= AIR.LANDED) landedPlayer(state, W, pl, play ? code : AIR.LANDED);
    if (pl.invuln > 0) pl.invuln = Math.max(0, pl.invuln - dt);
  }

  // A splitter's parts (before the rocks, so parts made this step first move on the next, as the
  // aiming preview has them).
  const frags = state.frags;
  for (let k = 0; k < frags.length; k++) {
    const f = frags[k];
    if (f.mode !== 'flying') continue;
    const fx0 = f.p[0], fy0 = f.p[1], fz0 = f.p[2];
    rockStep(f.p, f.v, dt, W, state.t);
    if (!finite3(f.p) || !finite3(f.v)) { fragGone(state, W, f); continue; }
    addSweep(f, fx0, fy0, fz0);
    if (play && meetPlayers(state, W, f, true)) continue;
    const c = rockContact(W, f.p, state.t + dt);
    if (c !== CONTACT.NONE) {
      if (c === CONTACT.GROUND) emit(state, { type: 'landed', rock: f.parent, at: f.p.slice(), frag: true });
      fragGone(state, W, f);
    }
  }

  const R = W.radius;
  for (let k = 0; k < state.rocks.length; k++) {
    const rock = state.rocks[k];
    if (rock.mode === 'flying') {
      const x0 = rock.p[0], y0 = rock.p[1], z0 = rock.p[2];
      rockStep(rock.p, rock.v, dt, W, state.t);
      const p = rock.p;
      if (!finite3(p) || !finite3(rock.v)) { setGroundRock(W, rock, randomGround(state, W)); continue; }
      // How far round the world it has gone (ring shots): thrown rocks only (a meteor's never counts).
      if (!rock.meteor) addSweep(rock, x0, y0, z0);
      // Hits (before landing, so a rock skimming into someone's feet still counts).
      if (play && meetPlayers(state, W, rock, false)) continue;
      // Close calls (0.1.00): thrown rocks passing near someone.
      if (play && !rock.meteor && rock.owner >= 0) nearPass(state, W, rock);
      const kd = kindOf(rock.kind), kr = rulesOf(kd);
      if (kr.inFlight && kr.inFlight(state, W, rock, kd)) continue;
      const c = rockContact(W, p, state.t + dt);
      if (c === CONTACT.GROUND) {
        const meteor = rock.meteor, thrown = !meteor && rock.owner >= 0;
        dropRockAt(W, rock, p);
        if (thrown && kr.landed) kr.landed(state, W, rock, kd);
        emit(state, { type: meteor ? 'meteorLand' : 'landed', rock: rock.id, at: rock.p.slice() });
      } else if (c !== CONTACT.NONE) {
        loseRock(state, W, rock);
      }
    } else if (rock.mode === 'mine') {
      mineStep(state, W, rock, play);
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
        rock.sweep = 0;
        rock.air = 0;
      }
    } else if (rock.mode === 'held') {
      const h = players[rock.holder];
      if (h) {
        const hr = R + h.gh + C.HAND_HEIGHT;
        rock.p[0] = h.u[0] * hr; rock.p[1] = h.u[1] * hr; rock.p[2] = h.u[2] * hr;
      }
    }
  }

  // A close call followed whose rock is no longer flying (it landed beside him, was lost or split): its pass is over.
  if (play) {
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (pl.nearRock >= 0 && (!state.rocks[pl.nearRock] || state.rocks[pl.nearRock].mode !== 'flying')) nearDone(state, pl);
    }
  }

  // Pickups: walk within reach of a rock to take it; a half-buried one (on dust) takes DIG_TIME
  // of standing in reach. (Feet in the air are out of reach; a landed mine is not a rock to take.)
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
        pl.hand.push(rock.id);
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

/** A round or match is over: nobody walks, aims or waits to throw; catch windows close quietly. */
function stopEveryone(state) {
  for (const pl of state.players) {
    if (!pl.air) stopWalk(pl);
    pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null;
    pl.catchOpen = false; pl.rootUntil = 0;
  }
}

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
  stopEveryone(state);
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
  stopEveryone(state);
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
    if (!pl.air) stopWalk(pl);
  }
  return true;
}

/**
 * Rocks by mode, for tests. A mine lying where it landed counts as on the ground (and in `mine`);
 * a splitter whose parts are flying counts as flying (and in `split`), so ground + held + flying +
 * incoming is always the whole supply.
 */
export function countRocks(state) {
  const c = { ground: 0, held: 0, flying: 0, incoming: 0, mine: 0, split: 0, total: state.rocks.length };
  for (const r of state.rocks) {
    c[r.mode]++;
    if (r.mode === 'mine') c.ground++;
    else if (r.mode === 'split') c.flying++;
  }
  return c;
}

/** True if any number in the state is NaN or infinite (for tests and guards). */
export function hasNaN(state) {
  for (const pl of state.players) {
    if (!finite3(pl.u) || !finite3(pl.facing) || !Number.isFinite(pl.invuln) || (pl.vel && !finite3(pl.vel)) || !Number.isFinite(pl.gh)) return true;
    if (pl.air && (!finite3(pl.fp) || !finite3(pl.fv))) return true;
  }
  for (const r of state.rocks) if (!finite3(r.p) || !finite3(r.v)) return true;
  if (state.frags) for (const f of state.frags) if (f.mode === 'flying' && (!finite3(f.p) || !finite3(f.v))) return true;
  return !Number.isFinite(state.t);
}

/** A 32-bit fingerprint of the whole state (FNV-1a over its JSON), for determinism checks. */
export function hashState(state) {
  const s = JSON.stringify(state);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
