// The rules of Moonshot: a match of rounds for 2 to 4 seats on a tiny planet.
// Deterministic: the same seed and the same commands give the same state, step for step. Nothing
// here reads a clock, sets a timer or calls Math.random, and the state is plain JSON-safe data,
// so the host can hash it, copy it and send parts of it.
//
//   createMatch({ seed, seats, rules })   a new match; seats: [{ kind: 'human' | 'bot' }, ...]
//   step(state, commands)                 one fixed step (C.DT); returns that step's events
//   setSeatKind(state, seat, kind)        a person leaves (bot takes over) or takes a bot's seat
//
// Commands (plain data, from people; bots make the same moves internally):
//   { seat, type: 'walk', target: [x, y, z] }   walk to that point (unit vector) on the surface
//   { seat, type: 'stop' }                      stop walking and stop aiming
//   { seat, type: 'aim', dir: [x, y, z] }       stand still and face that way (others see it)
//   { seat, type: 'throw', dir, power, seq }    throw a held rock; dir is horizontal, power in
//                                               u/s; seq is copied onto the rock
// Commands are only obeyed during play, from living people in human seats.
//
// Events (plain data, each with `type` and `tick`): thrown, landed, hit, pickup, eliminated,
// meteorWarn, meteorLand, phase (countdown / play / roundEnd / matchEnd).
//
// A round: countdown (rules.countdown s), play until one player is left or rules.roundTime s
// pass (most lives wins; ties share the round), then roundEnd (rules.roundEndPause s) and the
// next round. The first to rules.roundWins round wins, alone at the top, takes the match.
import { C, DEFAULT_RULES, RULE_LIMITS, R0, LAND_R, ticksFor } from './constants.js';
import { rand, randUnit, norm, len, scale, cross, dot, dist, finite3, anyPerp, tangentOf,
  tangentToward, slide } from './vec.js';
import { rockStep } from './physics.js';
import { createBot, botInput } from './bots.js';

export const PHASES = Object.freeze(['countdown', 'play', 'roundEnd', 'matchEnd']);
export const SEAT_KINDS = Object.freeze(['human', 'bot']);
export const COMMAND_TYPES = Object.freeze(['walk', 'stop', 'aim', 'throw']);

/** The events of the step being run (set by step(), so rules code can add to it). */
let events = null;
/** Bots reuse one input object. */
const botIn = {};

/** Adds an event to the current step's list. */
function emit(state, ev) {
  ev.tick = state.tick;
  if (events) events.push(ev);
}

/** Rules for a match: the defaults, with any valid overrides clamped to RULE_LIMITS. */
export function makeRules(over) {
  const r = { ...DEFAULT_RULES };
  if (over && typeof over === 'object') {
    for (const k of Object.keys(DEFAULT_RULES)) {
      const v = over[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const [lo, hi] = RULE_LIMITS[k];
      r[k] = Math.min(hi, Math.max(lo, v));
    }
  }
  for (const k of ['roundWins', 'lives', 'rocksPerSeat', 'startCarried']) r[k] = Math.round(r[k]);
  return r;
}

/** A player record for a seat. Positions are set when a round starts. */
function newPlayer(seat, kind) {
  return {
    seat,
    kind,
    u: [0, 0, 1],          // unit vector to the player's feet
    facing: [1, 0, 0],     // unit tangent (direction marker)
    target: null,          // walk target (unit vector) or null
    moveDir: null,         // tangent of last movement (null if still)
    aiming: false,
    aimPower: 0,           // a bot's planned power while it aims (spectators may draw its path)
    lives: 0,
    invuln: 0,
    carried: 0,
    alive: true,
    lastThrowT: -99,
    pendingThrow: null,    // a throw waiting for the cooldown: { dir, power, seq, until }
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
    timer: 0, mp: null, meteor: false, seq: 0 };
}

/**
 * A new match. `seats` has 2 to 4 entries ({ kind: 'human' | 'bot' }); tests of pure physics may
 * pass fewer. Starts in the first round's countdown (or in play if rules.countdown is 0).
 */
export function createMatch({ seed = 1, seats = [], rules = null } = {}) {
  if (!Array.isArray(seats) || seats.length > C.MAX_SEATS) throw new Error(`A match has at most ${C.MAX_SEATS} seats`);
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

/**
 * Spawn points for n players: the corners of a tetrahedron for 4, evenly spaced around a great
 * circle for 2 and 3, randomly rotated each round.
 */
function spawnPoints(state, n) {
  const a = randUnit(state);
  const b = tangentOf(a, randUnit(state));
  const c = cross(a, b);
  const out = [];
  if (n === 4) {
    const tet = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(norm);
    for (const tv of tet) {
      out.push(norm([
        tv[0] * a[0] + tv[1] * b[0] + tv[2] * c[0],
        tv[0] * a[1] + tv[1] * b[1] + tv[2] * c[1],
        tv[0] * a[2] + tv[1] * b[2] + tv[2] * c[2],
      ]));
    }
  } else {
    for (let i = 0; i < n; i++) {
      const th = 2 * Math.PI * i / n;
      out.push(norm([a[0] * Math.cos(th) + b[0] * Math.sin(th), a[1] * Math.cos(th) + b[1] * Math.sin(th),
        a[2] * Math.cos(th) + b[2] * Math.sin(th)]));
    }
  }
  return out;
}

/** Resets positions, lives and rocks and starts the next round's countdown. */
function startRound(state) {
  state.round++;
  const r = state.rules;
  const players = state.players;
  const spawns = spawnPoints(state, players.length);
  for (const pl of players) {
    pl.u = spawns[pl.seat];
    pl.facing = anyPerp(pl.u);
    pl.target = null; pl.moveDir = null; pl.aiming = false; pl.aimPower = 0;
    pl.lives = r.lives; pl.invuln = 0; pl.carried = 0; pl.alive = true;
    pl.lastThrowT = -99; pl.pendingThrow = null; pl.outAt = -1; pl.place = 0;
    pl.bot = pl.kind === 'bot' ? createBot(pl.seat, (state.seed + state.round * 7919) >>> 0, state.t) : null;
  }
  // Each player starts holding startCarried rocks, with a couple on the ground nearby and the
  // rest scattered at random.
  let id = 0;
  for (const pl of players) {
    for (let k = 0; k < r.rocksPerSeat; k++) {
      const rock = state.rocks[id++];
      rock.mode = 'ground'; rock.v = [0, 0, 0]; rock.owner = -1; rock.holder = -1;
      rock.releaseT = 0; rock.timer = 0; rock.mp = null; rock.meteor = false; rock.seq = 0;
      if (k < r.startCarried) {
        rock.mode = 'held'; rock.holder = pl.seat; pl.carried++;
        rock.p = scale(pl.u, R0);
      } else if (k < r.startCarried + C.START_NEAR_ROCKS) {
        const w = tangentToward(pl.u, randUnit(state));
        const d = (2 + rand(state) * 3) / C.R;
        rock.p = scale(slide(pl.u, w, d)[0], C.R);
      } else {
        rock.p = scale(randUnit(state), C.R);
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

/** Puts a rock down on the surface below point p. */
function dropRockAt(rock, p) {
  rock.mode = 'ground';
  rock.p = scale(norm(p), C.R);
  rock.v = [0, 0, 0];
  rock.holder = -1;
  rock.meteor = false;
  rock.seq = 0;
}

/** A player loses their last life: out until the next round, rocks dropped around them. */
function knockOut(state, pl) {
  pl.alive = false;
  pl.target = null; pl.aiming = false; pl.moveDir = null; pl.pendingThrow = null; pl.aimPower = 0;
  pl.outAt = state.t;
  let alive = 0;
  for (const o of state.players) if (o.alive) alive++;
  pl.place = alive + 1;
  // Drop carried rocks around the body so the supply stays conserved.
  for (const rock of state.rocks) {
    if (rock.mode === 'held' && rock.holder === pl.seat) {
      const w = tangentToward(pl.u, randUnit(state));
      dropRockAt(rock, slide(pl.u, w, (0.4 + 0.6 * rand(state)) / C.R)[0]);
    }
  }
  pl.carried = 0;
  emit(state, { type: 'eliminated', seat: pl.seat, place: pl.place });
}

/**
 * Throws one held rock if the player has one and the cooldown has passed.
 * Returns 'ok', 'wait' (cooldown: try again shortly) or 'no' (cannot throw).
 */
function tryThrow(state, pl, dir, power, seq) {
  if (pl.carried <= 0) return 'no';
  if (state.t - pl.lastThrowT < C.THROW_COOLDOWN) return 'wait';
  const w = tangentOf(pl.u, dir);
  if (len(w) <= 0.5) return 'no';
  const speed = Math.max(C.MIN_THROW_SPEED, Math.min(C.MAX_THROW_SPEED, power));
  const rock = state.rocks.find((r) => r.mode === 'held' && r.holder === pl.seat);
  if (!rock) return 'no';
  rock.mode = 'flying';
  rock.holder = -1;
  rock.owner = pl.seat;
  rock.p = scale(pl.u, R0);
  rock.v = scale(w, speed);
  rock.releaseT = state.t;
  rock.meteor = false;
  rock.seq = seq;
  pl.carried--;
  pl.lastThrowT = state.t;
  pl.throws++;
  pl.facing = w;
  pl.aiming = false;
  pl.aimPower = 0;
  pl.target = null;
  emit(state, { type: 'thrown', seat: pl.seat, rock: rock.id, seq, speed });
  return 'ok';
}

/** Applies one person's command (already checked by the protocol; checked again here). */
function applyCommand(state, cmd) {
  if (!cmd || typeof cmd !== 'object') return;
  const pl = state.players[cmd.seat];
  if (!pl || pl.kind !== 'human' || !pl.alive) return;
  switch (cmd.type) {
    case 'walk':
      if (finite3(cmd.target)) {
        const tu = norm(cmd.target);
        if (len(tu) > 0.5) { pl.target = tu; pl.aiming = false; }
      }
      break;
    case 'stop':
      pl.target = null; pl.aiming = false;
      break;
    case 'aim':
      if (finite3(cmd.dir)) {
        const f = tangentOf(pl.u, cmd.dir);
        if (len(f) > 0.5) pl.facing = f;
        pl.aiming = true; pl.target = null;
      }
      break;
    case 'throw':
      if (finite3(cmd.dir) && Number.isFinite(cmd.power)) {
        const seq = Number.isInteger(cmd.seq) ? cmd.seq : 0;
        // A throw refused only by the short cooldown waits for it, so a release is never lost.
        if (tryThrow(state, pl, cmd.dir, cmd.power, seq) === 'wait') {
          pl.pendingThrow = { dir: [cmd.dir[0], cmd.dir[1], cmd.dir[2]], power: cmd.power, seq, until: state.t + C.THROW_QUEUE_TIME };
        }
      }
      break;
    default:
      break;
  }
}

/** Applies a bot's input for this step (aiming is held for as long as the bot says so). */
function applyBotInput(state, pl, inp) {
  if (inp.target === null) pl.target = null;
  else if (finite3(inp.target)) {
    const tu = norm(inp.target);
    if (len(tu) > 0.5) pl.target = tu;
  }
  pl.aiming = !!inp.aiming;
  pl.aimPower = pl.aiming && pl.bot && pl.bot.plan ? pl.bot.plan.speed : 0;
  if (finite3(inp.face) && len(inp.face) > 1e-6) {
    const f = tangentOf(pl.u, inp.face);
    if (len(f) > 0.5) pl.facing = f;
  }
  if (finite3(inp.throwDir) && Number.isFinite(inp.throwSpeed)) tryThrow(state, pl, inp.throwDir, inp.throwSpeed, 0);
}

/** Walks a player one step toward its target (not while aiming). */
function movePlayer(pl) {
  pl.moveDir = null;
  if (pl.aiming) return;
  const stepAngle = C.WALK_SPEED * C.DT / C.R;
  if (pl.target) {
    const ang = Math.acos(Math.max(-1, Math.min(1, dot(pl.u, pl.target))));
    if (ang <= stepAngle) {
      pl.u = pl.target.slice();
      pl.target = null;
    } else {
      const w = tangentToward(pl.u, pl.target);
      const s = slide(pl.u, w, stepAngle);
      pl.u = s[0]; pl.facing = s[1]; pl.moveDir = s[1];
    }
  }
  // Keep facing tangent after the move.
  pl.facing = tangentOf(pl.u, pl.facing);
  if (len(pl.facing) < 0.5) pl.facing = anyPerp(pl.u);
}

/** A rock hits a player: a life lost, a short invulnerability, the rock dropped. */
function hitPlayer(state, pl, rock) {
  pl.lives--;
  pl.invuln = C.INVULN_TIME;
  const owner = rock.owner;
  if (owner >= 0 && owner !== pl.seat && state.players[owner]) state.players[owner].hits++;
  emit(state, { type: 'hit', seat: pl.seat, by: owner, rock: rock.id, meteor: rock.meteor, at: rock.p.slice(), lives: Math.max(0, pl.lives) });
  dropRockAt(rock, rock.p);
  if (pl.lives <= 0) { pl.lives = 0; knockOut(state, pl); }
}

/**
 * Advances the match one fixed step. `commands` is a list of commands (see the top of this
 * file) to apply in order this step; null for none. Returns this step's events.
 */
export function step(state, commands) {
  const list = [];
  events = list;
  try {
    stepInner(state, commands);
  } finally {
    events = null;
  }
  return list;
}

/** The body of step(). */
function stepInner(state, commands) {
  const dt = C.DT;
  const players = state.players;
  const play = state.phase === 'play';

  if (play) {
    if (commands) for (let i = 0; i < commands.length; i++) applyCommand(state, commands[i]);
    let tokens = C.BOT_PLANS_PER_TICK;
    for (const pl of players) {
      if (pl.kind !== 'bot' || !pl.alive || !pl.bot) continue;
      pl.bot.mayPlan = tokens > 0;
      const inp = botInput(pl.bot, state, botIn);
      if (pl.bot.plannedAt === state.t) tokens--;
      applyBotInput(state, pl, inp);
    }
    for (const pl of players) {
      if (!pl.alive) continue;
      const q = pl.pendingThrow;
      if (q) {
        if (state.t > q.until || pl.carried <= 0 || pl.kind !== 'human') pl.pendingThrow = null;
        else if (tryThrow(state, pl, q.dir, q.power, q.seq) !== 'wait') pl.pendingThrow = null;
      }
      movePlayer(pl);
      if (pl.invuln > 0) pl.invuln = Math.max(0, pl.invuln - dt);
    }
  }

  for (let k = 0; k < state.rocks.length; k++) {
    const rock = state.rocks[k];
    if (rock.mode === 'flying') {
      rockStep(rock.p, rock.v, dt);
      const p = rock.p;
      if (!finite3(p) || !finite3(rock.v)) { dropRockAt(rock, [0, 0, 1]); continue; }
      // Hits (before landing, so a rock skimming into someone's feet still counts).
      if (play) {
        let hit = false;
        for (let i = 0; i < players.length && !hit; i++) {
          const pl = players[i];
          if (!pl.alive || pl.invuln > 0) continue;
          if (rock.owner === i && state.t - rock.releaseT < C.SELF_IMMUNE_TIME) continue;
          const bc0 = pl.u[0] * (C.R + C.BODY_CENTRE_HEIGHT);
          const bc1 = pl.u[1] * (C.R + C.BODY_CENTRE_HEIGHT);
          const bc2 = pl.u[2] * (C.R + C.BODY_CENTRE_HEIGHT);
          const dx = p[0] - bc0, dy = p[1] - bc1, dz = p[2] - bc2;
          if (dx * dx + dy * dy + dz * dz < C.HIT_RADIUS * C.HIT_RADIUS) {
            hitPlayer(state, pl, rock);
            hit = true;
          }
        }
        if (hit) continue;
      }
      const r = len(p);
      if (r <= LAND_R) {
        const meteor = rock.meteor;
        dropRockAt(rock, p);
        emit(state, { type: meteor ? 'meteorLand' : 'landed', rock: rock.id, at: rock.p.slice() });
      } else if (r > C.ESCAPE_R) {
        rock.mode = 'incoming';
        rock.timer = C.METEOR_DELAY;
        rock.mp = randUnit(state); // where the meteor will come down
        rock.v = [0, 0, 0];
        rock.seq = 0;
        emit(state, { type: 'meteorWarn', rock: rock.id, at: rock.mp.slice(), delay: C.METEOR_DELAY });
      }
    } else if (rock.mode === 'incoming') {
      rock.timer -= dt;
      if (rock.timer <= 0) {
        rock.mode = 'flying';
        rock.meteor = true;
        rock.owner = -1;
        rock.releaseT = state.t;
        rock.p = scale(rock.mp, C.R + C.METEOR_START_ALT);
        rock.v = scale(rock.mp, -C.METEOR_START_SPEED);
        rock.timer = 0;
      }
    } else if (rock.mode === 'held') {
      const h = players[rock.holder];
      if (h) rock.p = scale(h.u, R0);
    }
  }

  // Pickups.
  if (play) {
    for (let i = 0; i < players.length; i++) {
      const pl = players[i];
      if (!pl.alive || pl.carried >= C.MAX_CARRY) continue;
      const foot = scale(pl.u, C.R);
      for (let k = 0; k < state.rocks.length && pl.carried < C.MAX_CARRY; k++) {
        const rock = state.rocks[k];
        if (rock.mode !== 'ground') continue;
        if (dist(foot, rock.p) <= C.PICKUP_RADIUS) {
          rock.mode = 'held';
          rock.holder = i;
          rock.mp = null;
          pl.carried++;
          emit(state, { type: 'pickup', seat: i, rock: rock.id });
        }
      }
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
  } else if (state.tick >= state.phaseEndTick) {
    state.endReason = 'time';
    const best = Math.max(...alive.map((p) => p.lives));
    winners = alive.filter((p) => p.lives === best).map((p) => p.seat);
  }
  if (!winners) return;
  state.winners = winners;
  for (const s of winners) players[s].wins++;
  placePlayers(state);
  for (const pl of players) { pl.target = null; pl.moveDir = null; pl.aiming = false; pl.aimPower = 0; pl.pendingThrow = null; }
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
    pl.target = null;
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
    if (!finite3(pl.u) || !finite3(pl.facing) || !Number.isFinite(pl.invuln)) return true;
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
