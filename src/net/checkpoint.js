// Checkpoints: what the host sends the heir (the guest who takes over if the host goes) so that a
// new host can carry on the room exactly where the old one was. Two parts:
//   - The simulation's full state (the state createMatch builds and step advances, not the compact
//     snapshot), packed so the heir can go on stepping it and get exactly what the old host would
//     have got: every number exact (not rounded), infinities and -0 kept, and the parts that are
//     rebuilt from the match's seed, seats and rules (each rock's id and kind, the splitters' part
//     slots) left out and rebuilt with createMatch. Records of one kind (players, rocks, parts)
//     travel as rows under one list of field names instead of repeating the names.
//   - The room: seats with tokens, names, colours, teams and levels, the settings, the world
//     choice, the chat lines the heir has not had yet, removed players' tokens, the match number,
//     the lobby/started flags; since 0.1.00 the highlights' collector (the round's best moments so far,
//     src/net/highlights.js) and the round's end once it has come. HostSession builds it (checkpoint()) and rebuilds from it
//     (HostSession.fromCheckpoint), through cleanCheckpoint here, which refuses anything malformed.
// Checkpoints hold other players' room tokens (good for this room only; src/net/roomcode.js): only
// ever sent to the heir, never shown or logged.
// The world itself is built from (id, seed) and is never sent.
//
//   packState(state) -> plain JSON-safe object          unpackState(packed) -> state
//   cleanCheckpoint(ck) -> a checked copy, or throws
import { C, createMatch, makeRules, isLevel, DEFAULT_LEVEL, isWorldId, hasNaN } from '../sim/index.js';
import { cleanName, CHAT_KEEP } from './chat.js';
import { RANDOM_WORLD, PALETTE_SIZE, GEN_MAX, checkChatLine, checkFromHost } from './protocol.js';
import { GID_RE, KEY_RE } from './knock.js';

/** Checkpoint format version (inside the protocol version). */
export const CKPT_VERSION = 1;

/** Fields of each record kind rebuilt from the seed, seats and rules by createMatch, so not sent. */
const REBUILT = Object.freeze({ rocks: ['id', 'kind', 'frag0'], frags: ['id', 'parent', 'kind', 'frag'] });
/** Lists of records packed as rows. */
const TABLES = ['players', 'rocks', 'frags'];

// ---- Exact numbers through JSON -------------------------------------------------------------------
// JSON turns Infinity and NaN into null and -0 into 0; these markers keep them. No string in the
// state starts with '~'.
const enc = (v) => {
  if (typeof v === 'number') {
    if (Number.isFinite(v)) return Object.is(v, -0) ? '~-0' : v;
    return Number.isNaN(v) ? '~nan' : v > 0 ? '~inf' : '~-inf';
  }
  if (Array.isArray(v)) return v.map(enc);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = enc(v[k]);
    return o;
  }
  return v;
};
const NUM_MARK = { '~-0': -0, '~nan': NaN, '~inf': Infinity, '~-inf': -Infinity };
const dec = (v) => {
  if (typeof v === 'string') return v in NUM_MARK ? NUM_MARK[v] : v;
  if (Array.isArray(v)) return v.map(dec);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = dec(v[k]);
    return o;
  }
  return v;
};

/** A list of records as { k: field names, r: rows }; a record with other fields travels whole ({ o }). */
function toTable(list, skip = []) {
  if (!list.length) return { k: [], r: [] };
  const keys = Object.keys(list[0]).filter((k) => !skip.includes(k));
  const all = Object.keys(list[0]).length;
  const rows = list.map((rec) => {
    const own = Object.keys(rec);
    if (own.length !== all || keys.some((k) => !(k in rec))) {
      const o = {};
      for (const k of own) if (!skip.includes(k)) o[k] = enc(rec[k]);
      return { o };
    }
    return keys.map((k) => enc(rec[k]));
  });
  return { k: keys, r: rows };
}

/** The records of a table, as plain objects. */
function fromTable(t) {
  if (!t || !Array.isArray(t.k) || !Array.isArray(t.r)) throw new Error('bad table');
  return t.r.map((row) => {
    if (Array.isArray(row)) {
      if (row.length !== t.k.length) throw new Error('bad row');
      const o = {};
      for (let i = 0; i < t.k.length; i++) o[t.k[i]] = dec(row[i]);
      return o;
    }
    if (row && typeof row === 'object' && row.o && typeof row.o === 'object') return dec(row.o);
    throw new Error('bad row');
  });
}

/** The simulation state, packed for a checkpoint (see the top of this file). */
export function packState(state) {
  const out = {};
  for (const k of Object.keys(state)) out[k] = TABLES.includes(k) ? toTable(state[k], REBUILT[k] || []) : enc(state[k]);
  return out;
}

/**
 * A state from packState's output: a match made afresh from the same seed, seats and rules (which
 * rebuilds what was left out), with every packed value put back in place. Throws if anything does
 * not fit.
 */
export function unpackState(p) {
  if (!p || typeof p !== 'object') throw new Error('no state');
  const players = fromTable(p.players), rocks = fromTable(p.rocks), frags = fromTable(p.frags);
  const rules = makeRules(dec(p.rules));
  const seed = Number(p.seed) >>> 0;
  if (players.length < 2 || players.length > C.MAX_SEATS) throw new Error('bad seat count');
  const st = createMatch({ seed, seats: players.map((pl) => ({ kind: pl.kind === 'bot' ? 'bot' : 'human', team: pl.team, level: pl.level })), rules });
  if (st.rocks.length !== rocks.length || st.frags.length !== frags.length) throw new Error('rocks do not fit the rules');
  for (const k of Object.keys(p)) if (!TABLES.includes(k)) st[k] = dec(p[k]);
  st.rules = rules;
  st.seed = seed;
  players.forEach((pl, i) => Object.assign(st.players[i], pl));
  rocks.forEach((r, i) => Object.assign(st.rocks[i], r));
  frags.forEach((f, i) => Object.assign(st.frags[i], f));
  // moveDir is the walker's own mdir array while moving (src/sim/walk.js); keep them one array.
  for (const pl of st.players) {
    if (pl.moveDir && pl.mdir && pl.moveDir.length === 3) { pl.mdir[0] = pl.moveDir[0]; pl.mdir[1] = pl.moveDir[1]; pl.mdir[2] = pl.moveDir[2]; pl.moveDir = pl.mdir; }
  }
  if (!Number.isInteger(st.tick) || st.tick < 0 || hasNaN(st)) throw new Error('bad state');
  return st;
}

// ---- The room part ---------------------------------------------------------------------------------
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const TOKEN_RE = /^[A-Za-z0-9_-]{0,64}$/;

/**
 * A checked copy of a checkpoint (see HostSession.checkpoint for its fields), or throws. Names are
 * cleaned again, tokens checked, numbers clamped; the state is unpacked (and so checked) here.
 */
export function cleanCheckpoint(ck) {
  if (!ck || typeof ck !== 'object' || ck.v !== CKPT_VERSION) throw new Error('checkpoint version');
  if (!isInt(ck.gen, 0, GEN_MAX - 1)) throw new Error('generation');
  if (!Array.isArray(ck.seats) || ck.seats.length < C.MIN_SEATS || ck.seats.length > C.MAX_SEATS) throw new Error('seats');
  const seats = ck.seats.map((s) => {
    if (!s || typeof s !== 'object' || !['open', 'human', 'bot'].includes(s.kind)) throw new Error('seat');
    if (typeof s.token !== 'string' || !TOKEN_RE.test(s.token)) throw new Error('token');
    return {
      kind: s.kind, name: cleanName(typeof s.name === 'string' ? s.name : ''), color: isInt(s.color, -1, PALETTE_SIZE - 1) ? s.color : -1,
      ready: s.ready === true, token: s.token, auto: s.auto === true, owner: s.owner === true,
      team: s.team === 1 ? 1 : 0, level: isLevel(s.level) ? s.level : DEFAULT_LEVEL,
    };
  });
  const chat = [];
  if (Array.isArray(ck.chat)) for (const l of ck.chat.slice(-CHAT_KEEP)) { const c = checkChatLine(l); if (c) chat.push(c); }
  // The link keys (src/net/knock.js): well-formed ones only.
  const keys = Array.isArray(ck.keys) ? ck.keys.filter((k) => Array.isArray(k) && GID_RE.test(String(k[0])) && KEY_RE.test(String(k[1])) && typeof k[2] === 'string' && TOKEN_RE.test(k[2])).slice(-64).map((k) => [k[0], k[1], k[2]]) : [];
  const banned = Array.isArray(ck.banned) ? ck.banned.filter((t) => typeof t === 'string' && t && TOKEN_RE.test(t)).slice(0, 256) : [];
  const out = {
    gen: ck.gen, heirSeat: isInt(ck.heirSeat, -1, seats.length - 1) ? ck.heirSeat : -1, final: ck.final === true,
    seed: isInt(ck.seed, 0, 4294967295) ? ck.seed : 1, level: isLevel(ck.level) ? ck.level : DEFAULT_LEVEL,
    botsFill: ck.botsFill === true, seatCount: isInt(ck.seatCount, C.MIN_SEATS, C.MAX_SEATS) ? ck.seatCount : seats.length,
    worldChoice: ck.worldChoice === RANDOM_WORLD || isWorldId(ck.worldChoice) ? ck.worldChoice : null,
    rules: makeRules(ck.rules), seats, banned, keys, chat, chatId: isInt(ck.chatId, 0, 2 ** 31 - 1) ? ck.chatId : 0,
    started: ck.started === true, matchNo: isInt(ck.matchNo, 0, 2 ** 31 - 1) ? ck.matchNo : 0,
    endIn: typeof ck.endIn === 'number' && Number.isFinite(ck.endIn) ? Math.min(60000, ck.endIn) : -1,
    state: null,
    // The highlights (0.1.00): the collector (checked as it is unpacked: src/net/highlights.js) and the
    // round's end, checked as any page checks it.
    hl: ck.hl && typeof ck.hl === 'object' && !Array.isArray(ck.hl) ? ck.hl : null,
    rend: null,
  };
  if (ck.rend && typeof ck.rend === 'object') {
    const r = checkFromHost({ ...ck.rend, t: 'rend' });
    if (r) out.rend = r;
  }
  if (!out.worldChoice) out.worldChoice = out.rules.world;
  if (out.started) {
    out.state = unpackState(ck.state);
    if (out.state.players.length !== seats.length) throw new Error('the match does not fit the seats');
  }
  return out;
}
