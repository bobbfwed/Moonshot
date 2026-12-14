// The messages between the host and the players, and the checks every arriving message goes
// through. A host must never crash on, or act on, a bad message: each check returns a clean copy
// holding only the fields it knows, with the right types and ranges, or null. Nothing here
// throws.
//
//   client -> host   hello {v, name, token, spectate}     (reliable; token only when there is one: the room
//                                                         token, src/net/roomcode.js)
//                    knock {gid, nonce, addr}             before anything else, from a page that holds a key for
//                                                         the room: prove you are the room (src/net/knock.js)
//                    cmd {seq, seat, type, target | dir, power | charge | at}   one command (reliable);
//                                                         types: walk, stop, aim, throw, jump {charge 0..1},
//                                                         catch {at: the host step the press was at, by
//                                                         the sender's clock}, swap
//                    ping {c}                             (fast lane)
//                    ready {on}                           your ready mark (lobby)
//                    color {c}                            your colour, 0..PALETTE_SIZE-1 (lobby)
//                    chat {text}                          a chat line (the host cleans it)
//                    leave {} / bye {}                    leaving (reliable)
//                    team {i, v: 0|1}                     a seat's team (lobby, team play): the owner
//                                                         moves any seat; a guest only his own, while
//                                                         not ready
//                  the room's owner (the host's own player) only; from anyone else they are refused:
//                    cfg {seats?, roundWins?, roundTime?, botsFill?, world?, worldSeed?, mode?,
//                         teams?, matchTime?, scoreTarget?, specialRocks?}   settings (lobby)
//                    seat {i, kind: 'bot'|'open'}         a computer player on a seat, or none
//                    level {i, v: 'easy'|'normal'|'hard'} how strong seat i's computer player is
//                    even {}                              balances the teams
//                    kick {i}                             removes the person on seat i
//                    start {}                             starts the match (when allowed)
//                    toLobby {}                           ends the match: everyone back to the lobby
//                    skip {}                              Last One Standing, only computer players still in
//                                                         the round: work the rest of it out now (0.0.11)
//                  anyone (0.1.00):
//                    seen {r, go}                         I have finished (or skipped) the highlights of round r
//                                                         and see the standings; go: and I would go on now. It
//                                                         only ever counts for the sender (src/net/host.js)
//   host -> client   proof {mac} / not-room {}            the answer to a knock (src/net/knock.js)
//                    welcome {v, ok, you, lobby, rules, started, chat, away, owner, gid, key}   gid, key: your
//                                                         link key in this room (keep it; knock with it)
//                      or {v, ok: false, why}  (why: 'full', 'version', 'kicked'; 'not-host' from an heir
//                                               who has not taken the room over: try elsewhere)
//                    lobby {you, seats, cfg, botsFill, started, can, why, watchers, owner, gen, heir,
//                           next, heirYou}       gen: the room's generation (how many times its host
//                                                changed); heir: the seat of the guest who takes over
//                                                if the host goes (-1: none, or a watcher); next: the
//                                                heir's own address, where the room goes then ('': none;
//                                                the only address a guest ever tries besides his host's);
//                                                heirYou: it is you
//                    start {you, rules, seats, n}         the match begins (also: a restart); n: its number
//                    snap {k, a, at, z, s, n, w?, q?}     snapshot (fast lane, of match n): host step k, the
//                                                         last command number applied from you (a)
//                                                         and the step it took effect (at), the
//                                                         host's dropped time in ms (z), and the
//                                                         snapshot itself (s; see src/sim/snapshot.js);
//                                                         w: ms until a new host's "NEW HOST" hold ends
//                                                         (nothing moves until then; 0 or absent: none);
//                                                         q: how many skips this match has had (0 or absent:
//                                                         none): a snapshot from before the last skip is dropped
//                    skip {q, on: true} / skip {q, k, j}  (0.0.11) the host is working the rest of the round out
//                                                         (nothing moves meanwhile), then: it is done, the match
//                                                         is at step k and the host's clock jumped j ms (the
//                                                         clock estimate moves with it)
//                    ckpt {ck}                            to the heir only: everything a new host needs
//                                                         (src/net/checkpoint.js); never shown or logged
//                    handover {gen, addr}                 the room moves to `addr` as generation `gen`: the
//                                                         host is leaving on purpose (the heir takes over at
//                                                         once), or a host left alone found his heir hosting;
//                                                         taken only for the current generation + 1 and the
//                                                         next address the host announced
//                    ev {k, e}                            the events of step k (reliable)
//                    mark {c}                             (0.1.00) a moment worth a highlight just happened: c is a
//                                                         clip (src/net/highlights.js); keep the snapshots in it
//                    rend {r, n, c, rh, ms}               (0.1.00) round r of match n is over: the reel to play (clips,
//                                                         in order), this round's hits per seat, the reel's length (ms)
//                    pong {c, h, z}                       answer to ping: your time c, host time h ms
//                    chat {line}                          one chat line (a person's, or the room's own)
//                    nope {why}                           your last request was refused
//                    away {on}                            the host's page is hidden (on) or back
//                    bye {why?}                           the room is closing ('closed'), or you were
//                                                         removed ('kicked')
// `you` is a seat number, or -1 for a spectator. Lobby seats (each also has team: 0 | 1 and
// level, the strength its computer player has or would have):
//   { kind: 'open' }
//   { kind: 'human', name, color, ready, conn, host }   conn: connected now; host: the room's owner
//   { kind: 'bot', name, color, hold }   hold: playing for a person who dropped out (name is theirs)
import {
  C, COMMAND_TYPES, SNAP_VERSION, SEQ_MOD, PHASE_CODES, REASON_CODES, RK, RK_LEN, PF, PF_MAX, S_FIELDS, ST_FIELDS, makeRules, WORLD_IDS, MODE_IDS,
  LEVEL_IDS, DEFAULT_LEVEL, DEFAULT_RULES, ROCK_KINDS,
} from '../sim/index.js';
import { CHAT_RAW_MAX } from './chat.js';
import { GID_RE, KEY_RE, NONCE_RE, MAC_RE } from './knock.js';
import { isClip, HL } from './highlights.js';

/**
 * Bumped whenever a message changes shape; host and client must match. 2: lobby, chat, tokens.
 * 3: worlds, modes, teams, levels, 8 seats; snapshot version 2. 4 (0.0.07): jump, catch and swap
 * commands, their events, rock kinds, the special-rocks setting; snapshot version 3. 6 (0.0.08):
 * the room outlives its host: the generation, the heir and his address, checkpoints, the hand-over,
 * the hold, room tokens in the hello. 7 (0.0.08): the link key in the welcome (gid, key), the knock and
 * its answers (proof, not-room). 5 and 6 were versions of 0.0.08 never published. 8 (0.0.09): ring
 * shots (ring: true on a hit event), snapshot version 4 (the awards' counters once a match has ended).
 * 9 (0.0.11): the skip to the end of a round (skip both ways, q on snap, nope 'skip').
 * 10 (0.1.00): the end of a round as a sequence: close calls (the near event), jump shots (air on thrown,
 * jump on hit), the marks of moments, the round's end with its reel (rend), seen from players.
 */
export const PROTOCOL = 10;
/** The highest generation a message may carry (a counter, not a limit on hand-overs). */
export const GEN_MAX = 1e6;
/** Longest address (a PeerJS id or a channel name; see src/net/transports.js). */
const ADDR_RE = /^moonshot-v1-[A-Za-z0-9_-]{1,64}$/;
/** The longest "NEW HOST" hold a snapshot may announce (ms). */
const HOLD_MAX_MS = 60000;
/** The largest jump of the host's clock a skip may announce (ms; a round is at most a few minutes). */
const SKIP_JUMP_MAX_MS = 1e7;
/** Longest player name in a message (names are cleaned to 14 characters; see src/net/chat.js). */
export const NAME_MAX = 16;
/** Player colours to choose from (src/render/render.js PALETTE_CSS). */
export const PALETTE_SIZE = 8;
/** Most seats a lobby message may list (the most a match may have). */
export const LOBBY_SEATS_MAX = C.MAX_SEATS;
/** The world choice meaning "the host picks one when the match starts". */
export const RANDOM_WORLD = 'random';
/** Choices the lobby offers (the host's settings). scoreTarget 0: no target. */
export const CFG_CHOICES = Object.freeze({
  roundWins: [1, 3, 5],
  roundTime: [120, 180, 240],
  matchTime: [180, 300, 480],
  scoreTarget: [0, 10, 15, 20],
  mode: MODE_IDS.slice(),
  world: [...WORLD_IDS, RANDOM_WORLD],
});
/** Highest world seed. */
export const SEED_MAX = 4294967295;
/** Reasons a lobby gives for not being able to start. */
export const START_WHY = Object.freeze(['', 'started', 'players', 'ready', 'teams']);
/** Reasons for 'nope'. */
export const NOPE_WHY = Object.freeze(['chat-fast', 'color', 'start', 'seat', 'cfg', 'kick', 'owner', 'team', 'level', 'even', 'skip']);
/** Longest token. */
const TOKEN_MAX = 64;
/** Most chat lines in a welcome. */
const CHAT_LINES_MAX = 100;
/** How far from length 1 a direction may be and still count as a unit vector. */
export const UNIT_TOL = 0.02;
/** Highest command number. */
export const MAX_SEQ = 2 ** 31 - 1;
/** Most events in one message, most rocks in a snapshot. */
const MAX_EVENTS = 256, MAX_ROCKS = C.MAX_SEATS * 12;
/** Most splitter parts in a snapshot (three for every rock, far more than ever fly). */
const MAX_FRAGS = MAX_ROCKS * 3;
const EVENT_TYPES = ['thrown', 'landed', 'hit', 'pickup', 'eliminated', 'respawn', 'sudden', 'meteorWarn', 'meteorLand', 'phase',
  'jump', 'jumpLand', 'catchOpen', 'caught', 'catchMiss', 'knock', 'split', 'mineArm', 'blast', 'near'];
/** Most clips in a round's reel (the host sends at most HL.REEL_MAX). */
const REEL_MAX = HL.REEL_MAX;
/** What caused a hit that was not a rock in flight. */
const HIT_CAUSES = ['lava', 'mine'];
/** The highest rock kind id. */
const KIND_MAX = ROCK_KINDS.length - 1;
/** The furthest back a catch command's step may be (2^40, like every step number). */
const TICK_MAX = 2 ** 40;
const SEAT_STATES = ['open', 'human', 'bot'];

// ---- Constructors --------------------------------------------------------------------------

/** A hello; the token is left out when there is none (a session with no identity). */
export const hello = ({ name = '', spectate = false, token = '' } = {}) => {
  const m = { t: 'hello', v: PROTOCOL, name: String(name).slice(0, NAME_MAX), spectate: !!spectate };
  if (token) m.token = String(token).slice(0, TOKEN_MAX);
  return m;
};
export const welcome = ({ you, lobby, rules, started, chat = [], away = false, owner = false, gid = '', key = '' }) => ({ t: 'welcome', v: PROTOCOL, ok: true, you, lobby, rules, started, chat, away, owner, gid, key });
export const knockMsg = (gid, nonce, addr) => ({ t: 'knock', gid, nonce, addr });
export const refuse = (why) => ({ t: 'welcome', v: PROTOCOL, ok: false, why });
export const lobbyMsg = (lobby, you, owner = false, heirYou = false) => ({ t: 'lobby', you, owner, heirYou, ...lobby });
export const startMsg = ({ you, rules, seats, n = 0 }) => ({ t: 'start', you, rules, seats, n });
export const snapMsg = (k, a, at, z, s, n = 0, w = 0, q = 0) => {
  const m = { t: 'snap', k, a, at, z, s, n };
  if (w > 0) m.w = Math.ceil(w);
  if (q > 0) m.q = q;
  return m;
};
/** The skip (0.0.11): begun (no `k`), or done at step k with the host's clock moved on by j ms. */
export const skipMsg = (q, k = -1, j = 0) => (k < 0 ? { t: 'skip', q, on: true } : { t: 'skip', q, k, j });
export const ckptMsg = (ck) => ({ t: 'ckpt', ck });
/** A moment worth a highlight (0.1.00): c is a clip array (src/net/highlights.js). */
export const markMsg = (c) => ({ t: 'mark', c });
/** A round's end (0.1.00): round r of match n, the reel's clips, this round's hits per seat, the reel's length (ms). */
export const rendMsg = (r, n, c, rh, ms) => ({ t: 'rend', r, n, c, rh, ms });
/** I have seen round r's highlights (0.1.00); go: and would go on now. */
export const seenMsg = (r, go = false) => ({ t: 'seen', r, go: !!go });
export const handoverMsg = (gen, addr) => ({ t: 'handover', gen, addr });
export const evMsg = (k, e) => ({ t: 'ev', k, e });
export const ping = (c) => ({ t: 'ping', c });
export const pong = (c, h, z) => ({ t: 'pong', c, h, z });
export const bye = (why = '') => (why ? { t: 'bye', why } : { t: 'bye' });
export const chatMsg = (line) => ({ t: 'chat', line });
export const nope = (why) => ({ t: 'nope', why });
export const awayMsg = (on) => ({ t: 'away', on: !!on });

/** A command message: { t: 'cmd', seq, seat, type, ... } from a sim command. */
export function cmdMsg(seq, seat, c) {
  const m = { t: 'cmd', seq, seat, type: c.type };
  if (c.type === 'walk') m.target = c.target;
  if (c.type === 'aim' || c.type === 'throw') m.dir = c.dir;
  if (c.type === 'throw') m.power = c.power;
  if (c.type === 'jump') m.charge = c.charge;
  if (c.type === 'catch') m.at = c.at;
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
    case 'hello': {
      if (!isInt(m.v, 0, 1e6)) return null;
      const h = { t: 'hello', v: m.v, name: typeof m.name === 'string' ? m.name.slice(0, NAME_MAX) : '', spectate: m.spectate === true };
      if (m.token !== undefined) {
        if (typeof m.token !== 'string' || m.token.length > TOKEN_MAX || !/^[A-Za-z0-9_-]*$/.test(m.token)) return null;
        if (m.token) h.token = m.token;
      }
      return h;
    }
    case 'knock': return typeof m.gid === 'string' && GID_RE.test(m.gid) && typeof m.nonce === 'string' && NONCE_RE.test(m.nonce) && typeof m.addr === 'string' && ADDR_RE.test(m.addr) ? { t: 'knock', gid: m.gid, nonce: m.nonce, addr: m.addr } : null;
    case 'cmd': return checkCommand(m);
    case 'ping': return isNum(m.c, -1e15, 1e15) ? { t: 'ping', c: m.c } : null;
    case 'bye': return { t: 'bye' };
    case 'leave': return { t: 'leave' };
    case 'ready': return typeof m.on === 'boolean' ? { t: 'ready', on: m.on } : null;
    case 'color': return isInt(m.c, 0, PALETTE_SIZE - 1) ? { t: 'color', c: m.c } : null;
    case 'chat': return typeof m.text === 'string' && m.text.length <= CHAT_RAW_MAX ? { t: 'chat', text: m.text } : null;
    case 'cfg': return checkCfg(m);
    case 'seat':
      return isInt(m.i, 0, LOBBY_SEATS_MAX - 1) && (m.kind === 'bot' || m.kind === 'open') ? { t: 'seat', i: m.i, kind: m.kind } : null;
    case 'kick': return isInt(m.i, 0, LOBBY_SEATS_MAX - 1) ? { t: 'kick', i: m.i } : null;
    case 'team': return isInt(m.i, 0, LOBBY_SEATS_MAX - 1) && (m.v === 0 || m.v === 1) ? { t: 'team', i: m.i, v: m.v } : null;
    case 'level': return isInt(m.i, 0, LOBBY_SEATS_MAX - 1) && LEVEL_IDS.includes(m.v) ? { t: 'level', i: m.i, v: m.v } : null;
    case 'even': return { t: 'even' };
    case 'start': return { t: 'start' };
    case 'toLobby': return { t: 'toLobby' };
    case 'skip': return { t: 'skip' };
    case 'seen': return isInt(m.r, 1, 1e6) ? { t: 'seen', r: m.r, go: m.go === true } : null;
    default: return null;
  }
}

/**
 * Checks settings: every field optional, each must be one of the choices the lobby offers, and at
 * least one must be there. The seat count is checked against the most a lobby message may hold;
 * the host clamps it to what a match can have.
 */
function checkCfg(m) {
  const c = { t: 'cfg' };
  let any = false;
  if (m.seats !== undefined) { if (!isInt(m.seats, C.MIN_SEATS, LOBBY_SEATS_MAX)) return null; c.seats = m.seats; any = true; }
  for (const k of ['roundWins', 'roundTime', 'matchTime', 'scoreTarget', 'mode', 'world']) {
    if (m[k] === undefined) continue;
    if (!CFG_CHOICES[k].includes(m[k])) return null;
    c[k] = m[k]; any = true;
  }
  for (const k of ['botsFill', 'teams', 'specialRocks']) {
    if (m[k] === undefined) continue;
    if (typeof m[k] !== 'boolean') return null;
    c[k] = m[k]; any = true;
  }
  if (m.worldSeed !== undefined) { if (!isInt(m.worldSeed, 0, SEED_MAX)) return null; c.worldSeed = m.worldSeed; any = true; }
  return any ? c : null;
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
  } else if (m.type === 'jump') {
    if (!isNum(m.charge, 0, 1)) return null;
    c.charge = m.charge;
  } else if (m.type === 'catch') {
    if (!isInt(m.at, 0, TICK_MAX)) return null;
    c.at = m.at;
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
      if (!isInt(m.you, -1, LOBBY_SEATS_MAX - 1) || !lobby) return null;
      const chat = [];
      if (Array.isArray(m.chat)) for (const l of m.chat.slice(-CHAT_LINES_MAX)) { const c = checkChatLine(l); if (c) chat.push(c); }
      // The link key: this player's public id and secret key in this room (only on his own link).
      const gid = typeof m.gid === 'string' && GID_RE.test(m.gid) ? m.gid : '';
      const key = gid && typeof m.key === 'string' && KEY_RE.test(m.key) ? m.key : '';
      return { t: 'welcome', v: m.v, ok: true, you: m.you, lobby, rules: makeRules(m.rules), started: m.started === true, chat, away: m.away === true, owner: m.owner === true, gid: key ? gid : '', key };
    }
    case 'lobby': {
      const lobby = checkLobby(m);
      if (!lobby || !isInt(m.you, -1, LOBBY_SEATS_MAX - 1)) return null;
      return { t: 'lobby', you: m.you, owner: m.owner === true, heirYou: m.heirYou === true, ...lobby };
    }
    case 'chat': {
      const line = checkChatLine(m.line);
      return line ? { t: 'chat', line } : null;
    }
    case 'nope': return NOPE_WHY.includes(m.why) ? { t: 'nope', why: m.why } : null;
    case 'away': return { t: 'away', on: m.on === true };
    case 'start':
      if (!isInt(m.you, -1, C.MAX_SEATS - 1) || !isInt(m.seats, 0, C.MAX_SEATS)) return null;
      return { t: 'start', you: m.you, seats: m.seats, rules: makeRules(m.rules), n: isInt(m.n, 0, MAX_SEQ) ? m.n : 0 };
    case 'snap': {
      if (!isInt(m.k, 0, 2 ** 40) || !isInt(m.a, 0, MAX_SEQ) || !isInt(m.at, -1, 2 ** 40) || !isNum(m.z, 0, 1e12)) return null;
      const s = decodeSnapshot(m.s);
      if (!s || s[1] !== m.k) return null;
      return { t: 'snap', k: m.k, a: m.a, at: m.at, z: m.z, s, n: isInt(m.n, 0, MAX_SEQ) ? m.n : 0, w: isInt(m.w, 0, HOLD_MAX_MS) ? m.w : 0, q: isInt(m.q, 0, MAX_SEQ) ? m.q : 0 };
    }
    case 'skip':
      if (!isInt(m.q, 1, MAX_SEQ)) return null;
      if (m.on === true) return { t: 'skip', q: m.q, on: true };
      return isInt(m.k, 0, 2 ** 40) && isNum(m.j, -SKIP_JUMP_MAX_MS, SKIP_JUMP_MAX_MS) ? { t: 'skip', q: m.q, k: m.k, j: m.j, on: false } : null;
    // A checkpoint is only kept on arrival; it is checked field by field when it is used (a new
    // host is built from it by HostSession.fromCheckpoint, which refuses anything malformed).
    case 'ckpt': return isObj(m.ck) && isInt(m.ck.gen, 0, GEN_MAX - 1) ? { t: 'ckpt', ck: m.ck } : null;
    case 'proof': return typeof m.mac === 'string' && MAC_RE.test(m.mac) ? { t: 'proof', mac: m.mac } : null;
    case 'not-room': return { t: 'not-room' };
    case 'mark': return isClip(m.c) ? { t: 'mark', c: m.c.slice() } : null;
    case 'rend': {
      if (!isInt(m.r, 1, 1e6) || !isInt(m.n, 0, MAX_SEQ) || !Array.isArray(m.c) || m.c.length > REEL_MAX || !m.c.every(isClip)) return null;
      if (!Array.isArray(m.rh) || m.rh.length > C.MAX_SEATS || !m.rh.every((x) => isInt(x, 0, 1e6)) || !isNum(m.ms, 0, 120000)) return null;
      return { t: 'rend', r: m.r, n: m.n, c: m.c.map((c) => c.slice()), rh: m.rh.slice(), ms: m.ms };
    }
    case 'handover': return isInt(m.gen, 1, GEN_MAX) && typeof m.addr === 'string' && ADDR_RE.test(m.addr) ? { t: 'handover', gen: m.gen, addr: m.addr } : null;
    case 'ev': {
      if (!isInt(m.k, 0, 2 ** 40) || !Array.isArray(m.e) || m.e.length > MAX_EVENTS) return null;
      const e = [];
      for (const ev of m.e) { const c = checkEvent(ev); if (c) e.push(c); }
      return { t: 'ev', k: m.k, e };
    }
    case 'pong':
      if (!isNum(m.c, -1e15, 1e15) || !isNum(m.h, -1e15, 1e15) || !isNum(m.z, 0, 1e12)) return null;
      return { t: 'pong', c: m.c, h: m.h, z: m.z };
    case 'bye': return m.why === 'closed' || m.why === 'kicked' ? { t: 'bye', why: m.why } : { t: 'bye' };
    default: return null;
  }
}

/**
 * Checks lobby fields: { seats, cfg, botsFill, started, can, why, watchers } (see the top of this
 * file for a seat). Settings the message leaves out take their defaults.
 */
function checkLobby(l) {
  if (!isObj(l) || !Array.isArray(l.seats) || l.seats.length > LOBBY_SEATS_MAX) return null;
  const seats = [];
  for (const s of l.seats) {
    if (!isObj(s) || !SEAT_STATES.includes(s.kind)) return null;
    const seat = { kind: s.kind, name: typeof s.name === 'string' ? s.name.slice(0, NAME_MAX) : '' };
    seat.color = isInt(s.color, 0, PALETTE_SIZE - 1) ? s.color : -1;
    if (s.kind === 'human') {
      seat.ready = s.ready === true; seat.conn = s.conn !== false; seat.host = s.host === true;
    } else if (s.kind === 'bot') seat.hold = s.hold === true;
    seat.team = s.team === 1 ? 1 : 0;
    seat.level = LEVEL_IDS.includes(s.level) ? s.level : DEFAULT_LEVEL;
    seats.push(seat);
  }
  const c = isObj(l.cfg) ? l.cfg : {};
  const pick = (k, dflt) => (CFG_CHOICES[k].includes(c[k]) ? c[k] : dflt);
  const cfg = {
    seats: isInt(c.seats, C.MIN_SEATS, LOBBY_SEATS_MAX) ? c.seats : Math.max(C.MIN_SEATS, seats.length),
    roundWins: pick('roundWins', 3),
    roundTime: pick('roundTime', 180),
    botsFill: c.botsFill !== undefined ? c.botsFill === true : l.botsFill === true,
    world: pick('world', DEFAULT_RULES.world),
    worldSeed: isInt(c.worldSeed, 0, SEED_MAX) ? c.worldSeed : 1,
    mode: pick('mode', DEFAULT_RULES.mode),
    teams: c.teams === true,
    specialRocks: c.specialRocks !== false,
    matchTime: pick('matchTime', DEFAULT_RULES.matchTime),
    scoreTarget: pick('scoreTarget', DEFAULT_RULES.scoreTarget),
  };
  return {
    seats, cfg, botsFill: l.botsFill === true, started: l.started === true,
    can: l.can === true, why: START_WHY.includes(l.why) ? l.why : '',
    watchers: isInt(l.watchers, 0, 64) ? l.watchers : 0,
    gen: isInt(l.gen, 0, GEN_MAX) ? l.gen : 0,
    heir: isInt(l.heir, -1, LOBBY_SEATS_MAX - 1) ? l.heir : -1,
    next: typeof l.next === 'string' && ADDR_RE.test(l.next) ? l.next : '',
  };
}

/** One chat line: { id, seat, name, color, text, sys }, or null. Text and name are clipped. */
export function checkChatLine(l) {
  if (!isObj(l) || !isInt(l.id, 1, MAX_SEQ) || typeof l.text !== 'string' || !l.text) return null;
  return {
    id: l.id,
    seat: isInt(l.seat, -1, LOBBY_SEATS_MAX - 1) ? l.seat : -1,
    name: typeof l.name === 'string' ? l.name.slice(0, NAME_MAX) : '',
    color: isInt(l.color, 0, PALETTE_SIZE - 1) ? l.color : -1,
    text: l.text.slice(0, CHAT_RAW_MAX),
    sys: l.sys === true,
  };
}

/** A clean copy of one simulation event, or null. */
function checkEvent(ev) {
  if (!isObj(ev) || !EVENT_TYPES.includes(ev.type) || !isInt(ev.tick, 0, 2 ** 40)) return null;
  const c = { type: ev.type, tick: ev.tick };
  for (const k of ['seat', 'by', 'owner']) if (ev[k] !== undefined) { if (!isInt(ev[k], -1, C.MAX_SEATS - 1)) return null; c[k] = ev[k]; }
  for (const k of ['rock', 'seq', 'round', 'place', 'lives', 'from']) if (ev[k] !== undefined) { if (!isInt(ev[k], 0, MAX_SEQ)) return null; c[k] = ev[k]; }
  if (ev.kind !== undefined) { if (!isInt(ev.kind, 0, KIND_MAX)) return null; c.kind = ev.kind; }
  if (ev.cause !== undefined) { if (!HIT_CAUSES.includes(ev.cause)) return null; c.cause = ev.cause; }
  if (ev.charge !== undefined) { if (!isNum(ev.charge, 0, 1)) return null; c.charge = ev.charge; }
  for (const k of ['drop', 'frag', 'ring', 'jump', 'air']) if (ev[k] !== undefined) c[k] = ev[k] === true;
  if (ev.d !== undefined) { if (!isNum(ev.d, 0, 10)) return null; c.d = ev.d; }
  if (ev.score !== undefined) { if (!isInt(ev.score, -1e6, 1e6)) return null; c.score = ev.score; }
  for (const k of ['speed', 'delay', 'back']) if (ev[k] !== undefined) { if (!isNum(ev[k], 0, 1e3)) return null; c[k] = ev[k]; }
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

/** The largest seat mask (every seat a match may have). */
const SEAT_MASK_MAX = (1 << C.MAX_SEATS) - 1;

function checkSnapshot(s) {
  if (!Array.isArray(s) || s.length !== S_FIELDS.LENGTH || s[0] !== SNAP_VERSION) return null;
  if (!isInt(s[1], 0, 2 ** 40) || !isInt(s[2], 0, PHASE_CODES.length - 1) || !isInt(s[3], -1, 2 ** 40)) return null;
  if (!isInt(s[4], 0, 1e6) || !isInt(s[5], 0, 2 ** 40) || !isInt(s[6], 0, SEAT_MASK_MAX) || !isInt(s[7], 0, REASON_CODES.length - 1) || !isInt(s[8], 0, SEAT_MASK_MAX)) return null;
  if (!isInt(s[S_FIELDS.FLAGS], 0, 1)) return null;
  const ps = s[S_FIELDS.PLAYERS], rs = s[S_FIELDS.ROCKS];
  const fs = s[S_FIELDS.FRAGS];
  if (!Array.isArray(ps) || ps.length > C.MAX_SEATS || !Array.isArray(rs) || rs.length > MAX_ROCKS || !Array.isArray(fs) || fs.length > MAX_FRAGS) return null;
  for (const e of ps) if (!checkPlayerEntry(e)) return null;
  for (const e of rs) if (!checkRockEntry(e, ps.length)) return null;
  for (const e of fs) if (!checkFragEntry(e)) return null;
  if (!checkStats(s[S_FIELDS.STATS], ps.length)) return null;
  return s;
}

/** The awards' counters: 0 during a match; once it has ended, one entry per seat (src/sim/snapshot.js). */
function checkStats(st, seats) {
  if (st === 0) return true;
  if (!Array.isArray(st) || st.length !== seats) return false;
  for (const e of st) {
    if (!Array.isArray(e) || e.length !== ST_FIELDS.LENGTH) return false;
    for (const k of [ST_FIELDS.THROWS, ST_FIELDS.HITS, ST_FIELDS.RINGS, ST_FIELDS.CATCHES]) if (!isInt(e[k], 0, 1e6)) return false;
    if (!isNum(e[ST_FIELDS.BEST], 0, 1e5) || !isInt(e[ST_FIELDS.ALIVE], 0, 1e8)) return false;
  }
  return true;
}

/** One player entry of a snapshot. */
function checkPlayerEntry(e) {
  if (!Array.isArray(e) || !isInt(e[0], 0, PF_MAX)) return false;
  const f = e[0];
  if ((f & PF.TEAM_B) && !(f & PF.TEAM)) return false;
  const n = 15 + (f & PF.TARGET ? 3 : 0) + (f & PF.POWER ? 1 : 0) + (f & PF.AIR ? 4 : 0) + (f & PF.ROOT ? 1 : 0) + (f & PF.STUN ? 1 : 0) + (f & PF.JWAIT ? 1 : 0);
  if (e.length !== n) return false;
  if (!isInt(e[1], 0, 9) || !isInt(e[2], 0, C.MAX_CARRY) || !isInt(e[3], 0, 1e4) || !isInt(e[4], 0, 1e6) || !isInt(e[5], 0, C.MAX_SEATS)) return false;
  if (!isNum(e[6], 0, 10)) return false;
  if (!unit3(e.slice(7, 10), 0.01) || !unit3(e.slice(10, 13), 0.01)) return false;
  if (!isInt(e[13], -1e6, 1e6) || !isNum(e[14], 0, 60)) return false;
  let i = 15;
  if (f & PF.TARGET) { if (!unit3(e.slice(i, i + 3), 0.01)) return false; i += 3; }
  if (f & PF.POWER) { if (!isNum(e[i], 0, C.MAX_THROW_SPEED)) return false; i++; }
  if (f & PF.AIR) {
    if (!isNum(e[i], 0, 100)) return false;
    for (let k = 1; k <= 3; k++) if (!isNum(e[i + k], -100, 100)) return false;
    i += 4;
  }
  for (const flag of [PF.ROOT, PF.STUN, PF.JWAIT]) if (f & flag) { if (!isNum(e[i], 0, 10)) return false; i++; }
  return true;
}

/** One rock entry of a snapshot. */
function checkRockEntry(e, seats) {
  if (!Array.isArray(e) || !isInt(e[0], 0, RK_LEN.length - 1)) return false;
  const all = (from, to, lo, hi) => { for (let i = from; i < to; i++) if (!isNum(e[i], lo, hi)) return false; return true; };
  const P = C.ESCAPE_R + 20, V = 100;
  // An entry may carry one more number: its rock's kind, when not plain (never for a mine or a split).
  const base = RK_LEN[e[0]];
  const kinded = e[0] !== RK.MINE && e[0] !== RK.SPLIT && e.length === base + 1;
  if (e.length !== base && !kinded) return false;
  if (kinded && !isInt(e[base], 1, KIND_MAX)) return false;
  switch (e[0]) {
    case RK.GROUND: return all(1, 4, -P, P);
    case RK.HELD: return isInt(e[1], 0, seats - 1) && isInt(e[2], 0, C.MAX_CARRY - 1);
    case RK.FLYING: return all(1, 4, -P, P) && all(4, 7, -V, V) && isInt(e[7], -1, C.MAX_SEATS - 1) && isInt(e[8], 0, SEQ_MOD - 1);
    case RK.INCOMING: return !!unit3(e.slice(1, 4), 0.01) && isNum(e[4], -1, C.METEOR_DELAY + 1);
    case RK.METEOR: return all(1, 4, -P, P) && all(4, 7, -V, V);
    case RK.MINE: return all(1, 4, -P, P) && isNum(e[4], 0, 1000) && isInt(e[5], -1, C.MAX_SEATS - 1);
    case RK.SPLIT: return isInt(e[1], -1, C.MAX_SEATS - 1) && isInt(e[2], 0, SEQ_MOD - 1);
    default: return false;
  }
}

/** One splitter part of a snapshot: [slot, x, y, z, vx, vy, vz]. */
function checkFragEntry(e) {
  if (!Array.isArray(e) || e.length !== 7 || !isInt(e[0], 0, MAX_FRAGS - 1)) return false;
  for (let i = 1; i < 4; i++) if (!isNum(e[i], -(C.ESCAPE_R + 20), C.ESCAPE_R + 20)) return false;
  for (let i = 4; i < 7; i++) if (!isNum(e[i], -100, 100)) return false;
  return true;
}
