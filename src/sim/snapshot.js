// Snapshots: the compact picture of a match the host sends about 15 times a second, and the
// client-side "view" they are written into. A view looks like a match state as far as drawing
// is concerned (players and rocks with the same field names), so the renderer, the radar and
// the threat finder work on either.
//
// A snapshot is a plain array of numbers (rounded) so it stays small as JSON:
//   [SNAP_VERSION, tick, phase, phaseEndTick, round, playStartTick, winnersMask, reason,
//    matchWinnersMask, matchFlags, players, rocks]
//   phase: 0 countdown, 1 play, 2 roundEnd, 3 matchEnd.
//   reason: 0 none, 1 last, 2 time, 3 target (Respawn's score target), 4 sudden (sudden death).
//   winnersMask / matchWinnersMask: bit s set for seat s. matchFlags: 1 sudden death.
//   players[i] = [flags, lives, carried, wins, hits, place, invuln, ux, uy, uz, fx, fy, fz,
//                 score, respawnT, (tx, ty, tz if flags & TARGET), (aimPower if flags & POWER)]
//     flags: 1 alive, 2 aiming, 4 bot seat, 8 has a walk target, 16 aim power follows,
//            32 on a team (64: team B, else team A), 128 a throw is waiting for the cooldown.
//     u (feet), f (facing) and t (walk target) are unit vectors to 4 decimals; invuln, respawnT
//     (Respawn: s until a hit player is back) and aimPower to 2 decimals; score a whole number.
//   rocks[k] (k is the rock's id):
//     [0, x, y, z]                           on the ground
//     [1, holder]                            held (drawn at the holder's hand)
//     [2, x, y, z, vx, vy, vz, owner, seq]   thrown, in flight (positions and speeds to 3 decimals;
//                                            seq is the thrower's command number modulo SEQ_MOD)
//     [3, mx, my, mz, timer]                 lost; a meteor comes down at m in `timer` s
//     [4, x, y, z, vx, vy, vz]               a meteor, falling
import { C } from './constants.js';
import { rockStep, rockContact, groundBelow, handRadius, CONTACT } from './physics.js';
import { worldOf } from './worlds.js';
import { tangentInto } from './vec.js';

export const SNAP_VERSION = 2;
/** Rocks carry their thrower's command number modulo this (it keeps snapshots small). */
export const SEQ_MOD = 65536;
export const PHASE_CODES = Object.freeze(['countdown', 'play', 'roundEnd', 'matchEnd']);
export const REASON_CODES = Object.freeze(['', 'last', 'time', 'target', 'sudden']);
export const PF = Object.freeze({ ALIVE: 1, AIMING: 2, BOT: 4, TARGET: 8, POWER: 16, TEAM: 32, TEAM_B: 64, QUEUED: 128 });
/** Where things are in a player's entry. */
export const P_FIELDS = Object.freeze({ FLAGS: 0, LIVES: 1, CARRIED: 2, WINS: 3, HITS: 4, PLACE: 5, INVULN: 6, U: 7, F: 10, SCORE: 13, RESPAWN: 14, T: 15 });
/** Where the player and rock lists are in a snapshot. */
export const S_FIELDS = Object.freeze({ FLAGS: 9, PLAYERS: 10, ROCKS: 11, LENGTH: 12 });
/** Matchwide flags (the header's matchFlags). */
export const MF = Object.freeze({ SUDDEN: 1 });
/** Rock entry kinds. */
export const RK = Object.freeze({ GROUND: 0, HELD: 1, FLYING: 2, INCOMING: 3, METEOR: 4 });

const r2 = (x) => Math.round(x * 100) / 100;
const r3 = (x) => Math.round(x * 1000) / 1000;
const r4 = (x) => Math.round(x * 10000) / 10000;

/** Bit mask of a list of seats. */
const maskOf = (seats) => seats.reduce((m, s) => m | (1 << s), 0);
/** Seats in a bit mask, written into `out`. */
function seatsOf(mask, out) {
  out.length = 0;
  for (let s = 0; s < C.SIM_MAX_SEATS; s++) if (mask & (1 << s)) out.push(s);
  return out;
}

/** The snapshot of a match state (see the top of this file). */
export function snapshot(state) {
  const players = state.players.map((pl) => {
    let flags = 0;
    if (pl.alive) flags |= PF.ALIVE;
    if (pl.aiming) flags |= PF.AIMING;
    if (pl.kind === 'bot') flags |= PF.BOT;
    if (pl.target) flags |= PF.TARGET;
    const power = pl.aiming && pl.kind === 'bot' && pl.aimPower > 0;
    if (power) flags |= PF.POWER;
    if (pl.team >= 0) flags |= pl.team === 1 ? PF.TEAM | PF.TEAM_B : PF.TEAM;
    if (pl.pendingThrow) flags |= PF.QUEUED;
    const e = [flags, pl.lives, pl.carried, pl.wins, pl.hits, pl.place, r2(pl.invuln),
      r4(pl.u[0]), r4(pl.u[1]), r4(pl.u[2]), r4(pl.facing[0]), r4(pl.facing[1]), r4(pl.facing[2]),
      pl.score || 0, r2(pl.respawnT || 0)];
    if (pl.target) e.push(r4(pl.target[0]), r4(pl.target[1]), r4(pl.target[2]));
    if (power) e.push(r2(pl.aimPower));
    return e;
  });
  const rocks = state.rocks.map((rk) => {
    const p = rk.p, v = rk.v;
    switch (rk.mode) {
      case 'held': return [RK.HELD, rk.holder];
      case 'flying':
        return rk.meteor
          ? [RK.METEOR, r3(p[0]), r3(p[1]), r3(p[2]), r3(v[0]), r3(v[1]), r3(v[2])]
          : [RK.FLYING, r3(p[0]), r3(p[1]), r3(p[2]), r3(v[0]), r3(v[1]), r3(v[2]), rk.owner, rk.seq % SEQ_MOD];
      case 'incoming': return [RK.INCOMING, r4(rk.mp[0]), r4(rk.mp[1]), r4(rk.mp[2]), r2(rk.timer)];
      default: return [RK.GROUND, r3(p[0]), r3(p[1]), r3(p[2])];
    }
  });
  return [SNAP_VERSION, state.tick, PHASE_CODES.indexOf(state.phase), state.phaseEndTick, state.round,
    state.playStartTick, maskOf(state.winners), Math.max(0, REASON_CODES.indexOf(state.endReason)),
    maskOf(state.matchWinners), state.sudden ? MF.SUDDEN : 0, players, rocks];
}

/** A view player (the fields drawing needs, with arrays made once). */
function newViewPlayer(seat) {
  return {
    seat, kind: 'human', u: [0, 0, 1], facing: [1, 0, 0], target: null, moveDir: null,
    aiming: false, aimPower: 0, lives: 0, carried: 0, wins: 0, hits: 0, place: 0, invuln: 0, alive: true,
    team: -1, score: 0, respawnT: 0, queued: false,
    _target: [0, 0, 1], _moveDir: [1, 0, 0],
  };
}

/** A view rock. */
function newViewRock(id) {
  return { id, mode: 'ground', p: [0, 0, 0], v: [0, 0, 0], owner: -1, holder: -1, seq: 0, meteor: false,
    mp: null, timer: 0, releaseT: -99, _mp: [0, 0, 1] };
}

/** An empty view, ready for applySnapshot(). */
export function createView() {
  return { tick: 0, t: 0, rockT: 0, phase: 'countdown', phaseEndTick: 0, round: 0, playStartTick: 0, winners: [],
    endReason: '', matchWinners: [], sudden: false, players: [], rocks: [] };
}

/**
 * Writes a snapshot into a view (made by createView), reusing its objects. The snapshot must
 * already be checked (see decodeSnapshot in src/net/protocol.js). Returns the view.
 */
export function applySnapshot(view, snap, W = worldOf(view)) {
  view.tick = snap[1];
  view.t = snap[1] * C.DT;
  view.rockT = view.t;
  view.phase = PHASE_CODES[snap[2]];
  view.phaseEndTick = snap[3];
  view.round = snap[4];
  view.playStartTick = snap[5];
  seatsOf(snap[6], view.winners);
  view.endReason = REASON_CODES[snap[7]];
  seatsOf(snap[8], view.matchWinners);
  view.sudden = !!(snap[9] & MF.SUDDEN);
  const ps = snap[10], rs = snap[11];
  while (view.players.length < ps.length) view.players.push(newViewPlayer(view.players.length));
  view.players.length = ps.length;
  for (let i = 0; i < ps.length; i++) applyPlayer(view, view.players[i], ps[i]);
  while (view.rocks.length < rs.length) view.rocks.push(newViewRock(view.rocks.length));
  view.rocks.length = rs.length;
  for (let k = 0; k < rs.length; k++) applyRock(view, view.rocks[k], rs[k], W);
  return view;
}

/** One player's entry into a view player. */
function applyPlayer(view, pl, e) {
  const f = e[0];
  pl.alive = !!(f & PF.ALIVE);
  pl.aiming = !!(f & PF.AIMING);
  pl.kind = f & PF.BOT ? 'bot' : 'human';
  pl.lives = e[1]; pl.carried = e[2]; pl.wins = e[3]; pl.hits = e[4]; pl.place = e[5]; pl.invuln = e[6];
  pl.u[0] = e[7]; pl.u[1] = e[8]; pl.u[2] = e[9];
  pl.facing[0] = e[10]; pl.facing[1] = e[11]; pl.facing[2] = e[12];
  pl.team = f & PF.TEAM ? (f & PF.TEAM_B ? 1 : 0) : -1;
  pl.queued = !!(f & PF.QUEUED);
  pl.score = e[13]; pl.respawnT = e[14];
  let i = 15;
  if (f & PF.TARGET) {
    pl._target[0] = e[i]; pl._target[1] = e[i + 1]; pl._target[2] = e[i + 2];
    pl.target = pl._target;
    i += 3;
  } else pl.target = null;
  pl.aimPower = f & PF.POWER ? e[i] : 0;
  pl.moveDir = pl.target && !pl.aiming && pl.alive && view.phase === 'play' && tangentInto(pl.u, pl.target, pl._moveDir)
    ? pl._moveDir : null;
}

/** One rock's entry into a view rock. */
function applyRock(view, rk, e, W) {
  const kind = e[0];
  const prevMode = rk.mode, prevOwner = rk.owner, prevSeq = rk.seq;
  rk.mp = null; rk.timer = 0; rk.meteor = false; rk.owner = -1; rk.holder = -1; rk.seq = 0;
  rk.v[0] = 0; rk.v[1] = 0; rk.v[2] = 0;
  if (kind === RK.HELD) {
    rk.mode = 'held';
    rk.holder = e[1];
    const h = view.players[e[1]];
    if (h) { const hr = handRadius(W, h.u); rk.p[0] = h.u[0] * hr; rk.p[1] = h.u[1] * hr; rk.p[2] = h.u[2] * hr; }
  } else if (kind === RK.FLYING || kind === RK.METEOR) {
    const was = prevMode === 'flying' && prevOwner === (kind === RK.FLYING ? e[7] : -1) &&
      prevSeq === (kind === RK.FLYING ? e[8] : 0);
    rk.mode = 'flying';
    rk.p[0] = e[1]; rk.p[1] = e[2]; rk.p[2] = e[3];
    rk.v[0] = e[4]; rk.v[1] = e[5]; rk.v[2] = e[6];
    rk.meteor = kind === RK.METEOR;
    if (kind === RK.FLYING) { rk.owner = e[7]; rk.seq = e[8]; }
    if (!was) rk.releaseT = view.t; // when it was first seen flying (the radar's self-warning uses it)
  } else if (kind === RK.INCOMING) {
    rk.mode = 'incoming';
    rk._mp[0] = e[1]; rk._mp[1] = e[2]; rk._mp[2] = e[3];
    rk.mp = rk._mp;
    rk.timer = e[4];
  } else {
    rk.mode = 'ground';
    rk.p[0] = e[1]; rk.p[1] = e[2]; rk.p[2] = e[3];
  }
}

/**
 * Carries one flying rock forward by dt seconds with the host's integrator and contact test (in
 * steps of at most C.DT), from sim time t (for the moon). A rock that reaches the ground is put
 * down there; one that is lost (escape, lava, the moon) is marked 'gone' until the host says
 * where its meteor will fall. Returns the rock's mode. Makes no objects.
 */
export function advanceRock(rk, dt, W, t = 0) {
  if (rk.mode !== 'flying' || !(dt > 0)) return rk.mode;
  const n = Math.max(1, Math.ceil(dt / C.DT - 1e-6));
  const h = dt / n;
  const p = rk.p;
  for (let i = 0; i < n; i++) {
    rockStep(p, rk.v, h, W, t + i * h);
    const c = rockContact(W, p, t + (i + 1) * h);
    if (c === CONTACT.GROUND) {
      groundBelow(W, p, p);
      rk.v[0] = 0; rk.v[1] = 0; rk.v[2] = 0;
      rk.mode = 'ground';
      rk.meteor = false;
      break;
    }
    if (c !== CONTACT.NONE) { rk.mode = 'gone'; break; }
  }
  return rk.mode;
}

/**
 * Carries a view's rocks forward by dt seconds without a new snapshot: flying rocks follow
 * gravity exactly as on the host, a lost rock's meteor timer runs down and its meteor starts to
 * fall on time, and held rocks stay at their holder's hand. Hits are left to the host. The
 * view keeps the sim time its rocks are at in `rockT` (set by applySnapshot), for the moon.
 * W: the world (a view made by createView has no rules of its own: pass it).
 */
export function advanceRocks(view, dt, W = worldOf(view)) {
  if (!(dt > 0)) return view;
  const t0 = view.rockT != null ? view.rockT : view.t;
  for (const rk of view.rocks) {
    if (rk.mode === 'flying') advanceRock(rk, dt, W, t0);
    else if (rk.mode === 'incoming') {
      rk.timer -= dt;
      if (rk.timer <= 0 && rk.mp) {
        const late = -rk.timer;
        rk.mode = 'flying'; rk.meteor = true; rk.owner = -1; rk.seq = 0; rk.timer = 0;
        const a = W.radius + C.METEOR_START_ALT;
        rk.p[0] = rk.mp[0] * a; rk.p[1] = rk.mp[1] * a; rk.p[2] = rk.mp[2] * a;
        rk.v[0] = -rk.mp[0] * C.METEOR_START_SPEED; rk.v[1] = -rk.mp[1] * C.METEOR_START_SPEED; rk.v[2] = -rk.mp[2] * C.METEOR_START_SPEED;
        rk.mp = null;
        advanceRock(rk, late, W, t0 + dt - late);
      }
    } else if (rk.mode === 'held') {
      const h = view.players[rk.holder];
      if (h) { const hr = handRadius(W, h.u); rk.p[0] = h.u[0] * hr; rk.p[1] = h.u[1] * hr; rk.p[2] = h.u[2] * hr; }
    }
  }
  view.rockT = t0 + dt;
  return view;
}
