// The messages between the host and the players, and the checks every arriving message goes
// through. A host must never crash on, or act on, a bad message: each check returns a clean copy
// holding only the fields it knows, with the right types and ranges, or null. Nothing here
// throws.
//
//   client -> host   hello {v, name, spectate}            (reliable)
//                    cmd {seq, seat, type, target | dir, power}   one command (reliable)
//                    ping {c}                             (fast lane)
//                    bye {}                               leaving (reliable)
//   host -> client   welcome {v, ok, you, lobby, rules, started} or {v, ok: false, why}
//                    lobby {you, seats, botsFill, started}  seats or settings changed
//                    start {you, rules, seats}            the match begins (also: a restart)
//                    snap {k, a, at, z, s}                snapshot (fast lane): host step k, the
//                                                         last command number applied from you (a)
//                                                         and the step it took effect (at), the
//                                                         host's dropped time in ms (z), and the
//                                                         snapshot itself (s; see src/sim/snapshot.js)
//                    ev {k, e}                            the events of step k (reliable)
//                    pong {c, h, z}                       answer to ping: your time c, host time h ms
//                    bye {}
// `you` is a seat number, or -1 for a spectator.
import { C, COMMAND_TYPES, SNAP_VERSION, SEQ_MOD, PHASE_CODES, REASON_CODES, RK, PF, makeRules } from '../sim/index.js';

/** Bumped whenever a message changes shape; host and client must match. */
export const PROTOCOL = 1;
/** Longest player name. */
export const NAME_MAX = 16;
/** How far from length 1 a direction may be and still count as a unit vector. */
export const UNIT_TOL = 0.02;
/** Highest command number. */
export const MAX_SEQ = 2 ** 31 - 1;
/** Most events in one message, most rocks in a snapshot. */
const MAX_EVENTS = 256, MAX_ROCKS = C.MAX_SEATS * 12;
const EVENT_TYPES = ['thrown', 'landed', 'hit', 'pickup', 'eliminated', 'meteorWarn', 'meteorLand', 'phase'];
const SEAT_STATES = ['open', 'human', 'bot'];

// ---- Constructors --------------------------------------------------------------------------

export const hello = ({ name = '', spectate = false } = {}) => ({ t: 'hello', v: PROTOCOL, name: String(name).slice(0, NAME_MAX), spectate: !!spectate });
export const welcome = ({ you, lobby, rules, started }) => ({ t: 'welcome', v: PROTOCOL, ok: true, you, lobby, rules, started });
export const refuse = (why) => ({ t: 'welcome', v: PROTOCOL, ok: false, why });
export const lobbyMsg = (lobby, you) => ({ t: 'lobby', you, ...lobby });
export const startMsg = ({ you, rules, seats }) => ({ t: 'start', you, rules, seats });
export const snapMsg = (k, a, at, z, s) => ({ t: 'snap', k, a, at, z, s });
export const evMsg = (k, e) => ({ t: 'ev', k, e });
export const ping = (c) => ({ t: 'ping', c });
export const pong = (c, h, z) => ({ t: 'pong', c, h, z });
export const bye = () => ({ t: 'bye' });

/** A command message: { t: 'cmd', seq, seat, type, ... } from a sim command. */
export function cmdMsg(seq, seat, c) {
  const m = { t: 'cmd', seq, seat, type: c.type };
  if (c.type === 'walk') m.target = c.target;
  if (c.type === 'aim' || c.type === 'throw') m.dir = c.dir;
  if (c.type === 'throw') m.power = c.power;
  return m;
}

// ---- Small checks ---------------------------------------------------------------------------

const isObj = (m) => m !== null && typeof m === 'object' && !Array.isArray(m);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

/** A copy of a 3-number array within [lo, hi] each, or null. */
function vec3(a, lo = -1e6, hi = 1e6) {
  if (!Array.isArray(a) || a.length !== 3) return null;
  for (let i = 0; i < 3; i++) if (!isNum(a[i], lo, hi)) return null;
  return [a[0], a[1], a[2]];
}

/** A copy of a unit vector (length 1 within `tol`), or null. */
export function unit3(a, tol = UNIT_TOL) {
  const v = vec3(a, -1 - tol, 1 + tol);
  if (!v) return null;
  const l = Math.hypot(v[0], v[1], v[2]);
  return Math.abs(l - 1) <= tol ? v : null;
}

/** Runs a check, turning anything thrown (a hostile object) into null. */
function safely(fn, msg) {
  try { return fn(msg); } catch { return null; }
}

// ---- From a client --------------------------------------------------------------------------

/**
 * Checks a message a client sent to the host. Returns a clean copy or null. A command's seat is
 * checked for range here; the host also checks it is the sender's own seat.
 */
export const checkFromClient = (msg) => safely(fromClient, msg);

function fromClient(m) {
  if (!isObj(m) || typeof m.t !== 'string') return null;
  switch (m.t) {
    case 'hello':
      if (!isInt(m.v, 0, 1e6)) return null;
      return { t: 'hello', v: m.v, name: typeof m.name === 'string' ? m.name.slice(0, NAME_MAX) : '', spectate: m.spectate === true };
    case 'cmd': return checkCommand(m);
    case 'ping': return isNum(m.c, -1e15, 1e15) ? { t: 'ping', c: m.c } : null;
    case 'bye': return { t: 'bye' };
    default: return null;
  }
}

/** Checks a command message; returns { t: 'cmd', seq, seat, type, ... } or null. */
function checkCommand(m) {
  if (!isInt(m.seq, 1, MAX_SEQ) || !isInt(m.seat, 0, C.MAX_SEATS - 1) || !COMMAND_TYPES.includes(m.type)) return null;
  const c = { t: 'cmd', seq: m.seq, seat: m.seat, type: m.type };
  if (m.type === 'walk') {
    c.target = unit3(m.target);
    if (!c.target) return null;
  } else if (m.type === 'aim') {
    c.dir = unit3(m.dir);
    if (!c.dir) return null;
  } else if (m.type === 'throw') {
    c.dir = unit3(m.dir);
    if (!c.dir || !isNum(m.power, C.MIN_THROW_SPEED, C.MAX_THROW_SPEED)) return null;
    c.power = m.power;
  }
  return c;
}

// ---- From the host --------------------------------------------------------------------------

/** Checks a message the host sent to a client. Returns a clean copy or null. */
export const checkFromHost = (msg) => safely(fromHost, msg);

function fromHost(m) {
  if (!isObj(m) || typeof m.t !== 'string') return null;
  switch (m.t) {
    case 'welcome': {
      if (!isInt(m.v, 0, 1e6)) return null;
      if (m.ok !== true) return { t: 'welcome', v: m.v, ok: false, why: typeof m.why === 'string' ? m.why.slice(0, 40) : 'refused' };
      const lobby = checkLobby(m.lobby);
      if (!isInt(m.you, -1, C.MAX_SEATS - 1) || !lobby) return null;
      return { t: 'welcome', v: m.v, ok: true, you: m.you, lobby, rules: makeRules(m.rules), started: m.started === true };
    }
    case 'lobby': {
      const lobby = checkLobby(m);
      if (!lobby || !isInt(m.you, -1, C.MAX_SEATS - 1)) return null;
      return { t: 'lobby', you: m.you, ...lobby };
    }
    case 'start':
      if (!isInt(m.you, -1, C.MAX_SEATS - 1) || !isInt(m.seats, 0, C.MAX_SEATS)) return null;
      return { t: 'start', you: m.you, seats: m.seats, rules: makeRules(m.rules) };
    case 'snap': {
      if (!isInt(m.k, 0, 2 ** 40) || !isInt(m.a, 0, MAX_SEQ) || !isInt(m.at, -1, 2 ** 40) || !isNum(m.z, 0, 1e12)) return null;
      const s = decodeSnapshot(m.s);
      if (!s || s[1] !== m.k) return null;
      return { t: 'snap', k: m.k, a: m.a, at: m.at, z: m.z, s };
    }
    case 'ev': {
      if (!isInt(m.k, 0, 2 ** 40) || !Array.isArray(m.e) || m.e.length > MAX_EVENTS) return null;
      const e = [];
      for (const ev of m.e) { const c = checkEvent(ev); if (c) e.push(c); }
      return { t: 'ev', k: m.k, e };
    }
    case 'pong':
      if (!isNum(m.c, -1e15, 1e15) || !isNum(m.h, -1e15, 1e15) || !isNum(m.z, 0, 1e12)) return null;
      return { t: 'pong', c: m.c, h: m.h, z: m.z };
    case 'bye': return { t: 'bye' };
    default: return null;
  }
}

/** Checks lobby fields: { seats: [{ kind, name }], botsFill, started }. */
function checkLobby(l) {
  if (!isObj(l) || !Array.isArray(l.seats) || l.seats.length > C.MAX_SEATS) return null;
  const seats = [];
  for (const s of l.seats) {
    if (!isObj(s) || !SEAT_STATES.includes(s.kind)) return null;
    seats.push({ kind: s.kind, name: typeof s.name === 'string' ? s.name.slice(0, NAME_MAX) : '' });
  }
  return { seats, botsFill: l.botsFill === true, started: l.started === true };
}

/** A clean copy of one simulation event, or null. */
function checkEvent(ev) {
  if (!isObj(ev) || !EVENT_TYPES.includes(ev.type) || !isInt(ev.tick, 0, 2 ** 40)) return null;
  const c = { type: ev.type, tick: ev.tick };
  for (const k of ['seat', 'by', 'owner']) if (ev[k] !== undefined) { if (!isInt(ev[k], -1, C.MAX_SEATS - 1)) return null; c[k] = ev[k]; }
  for (const k of ['rock', 'seq', 'round', 'place', 'lives']) if (ev[k] !== undefined) { if (!isInt(ev[k], 0, MAX_SEQ)) return null; c[k] = ev[k]; }
  for (const k of ['speed', 'delay']) if (ev[k] !== undefined) { if (!isNum(ev[k], 0, 1e3)) return null; c[k] = ev[k]; }
  if (ev.at !== undefined) { c.at = vec3(ev.at, -1e3, 1e3); if (!c.at) return null; }
  if (ev.meteor !== undefined) c.meteor = ev.meteor === true;
  if (ev.phase !== undefined) { if (!PHASE_CODES.includes(ev.phase)) return null; c.phase = ev.phase; }
  if (ev.reason !== undefined) { if (!REASON_CODES.includes(ev.reason)) return null; c.reason = ev.reason; }
  for (const k of ['winners', 'matchWinners']) {
    if (ev[k] === undefined) continue;
    if (!Array.isArray(ev[k]) || ev[k].length > C.MAX_SEATS || !ev[k].every((s) => isInt(s, 0, C.MAX_SEATS - 1))) return null;
    c[k] = ev[k].slice();
  }
  return c;
}

/**
 * Checks a snapshot's structure, sizes, types and ranges (see src/sim/snapshot.js for the
 * layout). Returns the snapshot itself if it is sound, else null. Never throws.
 */
export const decodeSnapshot = (s) => safely(checkSnapshot, s);

function checkSnapshot(s) {
  if (!Array.isArray(s) || s.length !== 11 || s[0] !== SNAP_VERSION) return null;
  if (!isInt(s[1], 0, 2 ** 40) || !isInt(s[2], 0, PHASE_CODES.length - 1) || !isInt(s[3], -1, 2 ** 40)) return null;
  if (!isInt(s[4], 0, 1e6) || !isInt(s[5], 0, 2 ** 40) || !isInt(s[6], 0, 15) || !isInt(s[7], 0, REASON_CODES.length - 1) || !isInt(s[8], 0, 15)) return null;
  const ps = s[9], rs = s[10];
  if (!Array.isArray(ps) || ps.length > C.MAX_SEATS || !Array.isArray(rs) || rs.length > MAX_ROCKS) return null;
  for (const e of ps) if (!checkPlayerEntry(e)) return null;
  for (const e of rs) if (!checkRockEntry(e, ps.length)) return null;
  return s;
}

/** One player entry of a snapshot. */
function checkPlayerEntry(e) {
  if (!Array.isArray(e) || !isInt(e[0], 0, 31)) return false;
  const f = e[0];
  const n = 13 + (f & PF.TARGET ? 3 : 0) + (f & PF.POWER ? 1 : 0);
  if (e.length !== n) return false;
  if (!isInt(e[1], 0, 9) || !isInt(e[2], 0, C.MAX_CARRY) || !isInt(e[3], 0, 1e4) || !isInt(e[4], 0, 1e6) || !isInt(e[5], 0, C.MAX_SEATS)) return false;
  if (!isNum(e[6], 0, 10)) return false;
  if (!unit3(e.slice(7, 10), 0.01) || !unit3(e.slice(10, 13), 0.01)) return false;
  let i = 13;
  if (f & PF.TARGET) { if (!unit3(e.slice(i, i + 3), 0.01)) return false; i += 3; }
  if (f & PF.POWER && !isNum(e[i], 0, C.MAX_THROW_SPEED)) return false;
  return true;
}

/** One rock entry of a snapshot. */
function checkRockEntry(e, seats) {
  if (!Array.isArray(e)) return false;
  const all = (from, to, lo, hi) => { for (let i = from; i < to; i++) if (!isNum(e[i], lo, hi)) return false; return true; };
  const P = C.ESCAPE_R + 20, V = 100;
  switch (e[0]) {
    case RK.GROUND: return e.length === 4 && all(1, 4, -P, P);
    case RK.HELD: return e.length === 2 && isInt(e[1], 0, seats - 1);
    case RK.FLYING: return e.length === 9 && all(1, 4, -P, P) && all(4, 7, -V, V) && isInt(e[7], -1, C.MAX_SEATS - 1) && isInt(e[8], 0, SEQ_MOD - 1);
    case RK.INCOMING: return e.length === 5 && !!unit3(e.slice(1, 4), 0.01) && isNum(e[4], -1, C.METEOR_DELAY + 1);
    case RK.METEOR: return e.length === 7 && all(1, 4, -P, P) && all(4, 7, -V, V);
    default: return false;
  }
}
