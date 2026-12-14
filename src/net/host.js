// The host session: owns the one real simulation, the seats, the lobby and the chat. Players
// connect through any transport (src/net/transports.js); the host checks every message
// (src/net/protocol.js), applies valid commands at its next step, steps the simulation at a
// fixed rate from the clock it is given, and sends snapshots about 15 times a second on the fast
// lane and the simulation's events on the reliable one.
//
// The host has no seat of its own: the person at the host's screen plays through a
// ClientSession joined over a memory link, exactly like everyone else. That connection is the
// room's owner (accept(conn, { owner: true })): it sits on seat 1 (index 0), is always ready, and
// only it may change the settings (world, mode, teams, seats, ...), seat or remove players, set a
// computer player's level, even out the teams, start, and end a match. A guest may switch his own
// team while he is not ready.
//
//   const host = new HostSession({ clock, seats: 4, seed, rules, botsFill: true, lobbyAfterMs, level })
//   host.accept(conn, { owner })   a player's connection (the player sends 'hello' next)
//   host.start()                   the match begins now (the 'start' message checks canStart first)
//   host.update()                  run any steps that are due (call often: every frame)
//   host.restart({ seed })         a fresh match with the same seats
//   host.toLobby()                 ends the match: everyone back in the lobby, ready marks cleared
//   host.setAway(on)               the host's page is hidden (or back): everyone is told
//   host.lobby()                   what the lobby shows (see protocol.js for a seat)
//   host.on('lobby' | 'events' | 'chat', fn)
//   host.close()                   ends the room: everyone is told and disconnected
//
// Seats: in the lobby, each player who says hello takes the first open seat; a full room turns
// him away. A person who drops out of the lobby keeps his seat for LOBBY.GRACE_MS so he can come
// back to it. Mid-match, a person who leaves is replaced by a computer player at once, which keeps
// his lives and round wins; if he comes back with the same token (a random id his browser keeps)
// he takes the seat back at once. Someone who joins mid-match watches until the next round's
// countdown (in Respawn, which has no rounds: at once), then takes over a computer player's seat
// (one not kept for someone who dropped out), with its lives, wins and score;
// a hello with spectate: true only ever watches. A removed ('kicked') player's token is refused
// for the rest of the room's life.
//
// Time: the host's time is the match's simulation time, step * DT, in ms when sent: tick 0 is
// the moment the match started. If the host falls more than MAX_STEPS behind (a frozen tab), it
// drops the missed time instead of racing through it, and counts the dropped ms in `dropped`,
// which every snapshot and pong carries so players can keep their clocks right. Nothing here reads
// the wall clock or sets a timer: lobby timeouts are checked in update() against `clock`.
//
// The room outlives its host (0.0.08). The room has a generation (`gen`: 0 as opened, one more for
// each new host; a counter only). The host names one connected person as the heir: the guest on
// the lowest seat, or, with no seated guest, the watcher who came first; only someone with an
// address of his own (his PeerJS id or tab channel, `conn.remote`; see src/net/transports.js) can be
// the heir, and that address is announced in every lobby message as the room's next one. The heir
// gets a checkpoint (src/net/checkpoint.js) on the reliable lane at once on any lobby change,
// about every HANDOVER.CKPT_MS during a match (or after new chat lines), and a final one when the
// host leaves on purpose (handOver(): the final checkpoint to the heir, then 'handover' to everyone,
// naming the next generation and the heir's address). The heir builds a new host from his last
// checkpoint (HostSession.fromCheckpoint) and hosts at his own address; everyone else joins it with
// his room token and gets his seat back. A match carried over waits HANDOVER.HOLD_MS first (the
// "NEW HOST" hold): its clock is set back so nothing moves until everyone is back.
//   const h = HostSession.fromCheckpoint(ck, { clock, lobbyAfterMs })
//   host.handOver()                 leaving on purpose; false (and the room closes) with no heir
//   host.moveTo(addr)               a host left alone found his heir hosting at addr (the address he
//                                   announced last, host.lastNext): everyone still here is sent there
//   host.checkpoint()               what the heir is sent (other players' room tokens: never show it)
//   host.setAddresses([...])        the addresses this host holds now (its own id, the code once claimed):
//                                   a knock is answered with a proof only for one of these
// The knock (src/net/knock.js): every player welcomed gets a link key (gid, key) on his own link; the
// host keeps them all (KEYS_MAX) and they travel in the checkpoint. A page coming back knocks first
// and is told nothing unless this host can prove it is the room.
//
// The skip (0.0.11, the owner's request: "when only bots are left, allow the host to simulate the
// rest of the game, instead of waiting to watch"). In Last One Standing, once no person is still in
// the round, the owner may ask ('skip'). The host then steps the simulation, with no commands (an out
// person's commands change nothing anyway), until the round ends: a few thousand steps each update,
// for at most SKIP.BUDGET_MS of the page's time, so the page never freezes. The state is exactly what
// playing on would have made (the simulation is deterministic). Meanwhile nothing is sent but
// 'skip {q, on}' at the start (pages stop moving anything), commands are refused and hellos wait.
// When the round is over the host's clock is moved on to the match's new step, and everyone is told
// by how much ('skip {q, k, j}'); every snapshot from then on carries q, the number of skips in this
// match, so one sent before the jump is never drawn after it. The skipped part's events are not
// sent: no sounds, no hit feed; the scores, places, wins and awards ride in the snapshots as always.
//   host.skipWhy()                  '' if the owner may skip now, else why not
//   host.skipRound()                starts the skip (the 'skip' request checks the owner first)
//
// The end of a round as a sequence (0.1.00): the winner, the highlights, the standings, then the next
// round. A collector beside the simulation (src/net/highlights.js) reads every step's events and scores
// the moments in them; right after each one worth it, every page is sent a mark (so it keeps the
// snapshots of that clip). When a round ends (or a match: Respawn has no rounds) the host chooses the reel
// and sends 'rend' (the clips, this round's hits per seat, the reel's length). With `endSequence` (the
// game's pages; tests leave it out and get the plain pause of rules.roundEndPause) the host then holds the
// simulation in its pause (setRoundEndTick) until the limit (the winner, the reel and HL.EXTRA_S), and cuts
// it once every connected person has said he has seen the highlights ('seen', which counts only for its
// sender) and the standings have been up HL.STANDINGS_MIN_S; alone, a person who asks to go on ('seen' with
// go) goes on at once. After the last round, the lobby comes lobbyAfterMs after that. The pause's end is in
// the simulation's state, and the collector and the round's end in the checkpoint, so a new host after a
// hand-over neither hangs in the sequence nor skips the standings.
import { C, createMatch, step, setSeatKind, snapshot, makeRules, modeOf, skippable, WORLD_INFO, isWorldId, DEFAULT_LEVEL, isLevel, setRoundEndTick, ticksFor } from '../sim/index.js';
import {
  PROTOCOL, PALETTE_SIZE, RANDOM_WORLD, GEN_MAX, checkFromClient, welcome, refuse, lobbyMsg, startMsg, snapMsg, evMsg, pong, bye, chatMsg, nope,
  awayMsg, ckptMsg, handoverMsg, skipMsg, markMsg, rendMsg,
} from './protocol.js';
import { HL, createCollector, collectorNewRound, collect, collectorSkipped, chooseReel, reelPlayMs, roundHits, packCollector, unpackCollector } from './highlights.js';
import { cleanName, cleanChatText, defaultName, ChatRateLimit, CHAT_KEEP } from './chat.js';
import { Emitter } from './emitter.js';
import { CKPT_VERSION, packState, cleanCheckpoint } from './checkpoint.js';
import { answerKnock, randomHex } from './knock.js';

export const TICK_MS = 1000 / C.TICK_HZ;
/** Steps between snapshots: 8 steps at 120 Hz is 15 a second. */
export const SNAP_EVERY = 8;
/** The most steps one update() runs (half a second); beyond that, time is dropped. */
const MAX_STEPS = 60;
/** Most connections at once (players and spectators). */
const MAX_PEERS = 12;
/** Commands one player may send: a burst of CMD_BURST, refilled at CMD_RATE a second. */
const CMD_BURST = 40, CMD_RATE = 40;
/** Lobby and chat messages one player may send: a burst, refilled at a rate a second. */
const MSG_BURST = 20, MSG_RATE = 5;

/** Lobby timing (ms). */
export const LOBBY = Object.freeze({
  GRACE_MS: 15000,        // a person who drops out of the lobby keeps his seat this long
  // A seat whose connection has said nothing for this long may be taken over by a hello with the
  // same token: the person's page noticed its link had died and came back before the host noticed.
  // (Players ping several times a second, so a live connection is never this quiet.)
  STALE_MS: 3000,
});

/** The most link keys a host keeps (the oldest go first). */
const KEYS_MAX = 64;
/** The best moments of the round a checkpoint carries (0.1.00; the checkpoint should stay under about 16 KB). */
const CKPT_MOMENTS = 8;

/** Handing the room over (ms). */
export const HANDOVER = Object.freeze({
  CKPT_MS: 2000,          // a checkpoint to the heir this often during a match (and at once on a lobby change)
  HOLD_MS: 3000,          // a match carried over by a new host stands still this long ("NEW HOST")
  HOLD_SNAP_MS: 100,      // snapshots during the hold (no steps run, so none would go otherwise)
});

/** The skip to the end of a round (0.0.11). */
export const SKIP = Object.freeze({
  BUDGET_MS: 30,          // the most of the page's time one update spends on it (the page never freezes)
  CHUNK_STEPS: 2400,      // ...and the most steps (20 s of play; in tests, whose clock does not move, this bounds it)
  CHECK_EVERY: 32,        // steps between looks at the clock
});

/** A seat with nobody on it. A seat keeps its team and its computer player's level whoever sits there. */
const openSeat = (team = 0, level = DEFAULT_LEVEL) => ({ kind: 'open', peer: null, name: '', color: -1, ready: false, token: '', auto: false, owner: false, dropAt: -1, team, level });

/**
 * The world a "random" choice becomes when a match starts: one of the presets that suits this
 * many players (any preset if none does), picked from the room's seed so the host alone decides.
 */
export function pickRandomWorld(seed, players) {
  const fit = WORLD_INFO.filter((w) => players >= w.players[0] && players <= w.players[1]);
  const list = fit.length ? fit : WORLD_INFO;
  const h = Math.imul((seed >>> 0) ^ 0x9E3779B9, 2654435761) >>> 0;
  return list[h % list.length].id;
}

export class HostSession extends Emitter {
  /**
   * @param {Object} o
   * @param {() => number} o.clock   the current time in ms (the game's clock, or a test's)
   * @param {number} [o.seats=4]     2 to 8
   * @param {number} [o.seed=1]
   * @param {Object} [o.rules]       overrides of DEFAULT_RULES (src/sim/constants.js)
   * @param {boolean} [o.botsFill=true] computer players take the seats nobody has at the start
   * @param {number} [o.lobbyAfterMs=0] after a match ends, everyone goes back to the lobby this
   *   long later (0: never by itself; solo play offers "again" instead)
   * @param {string} [o.level]       every seat's computer player level to start with (default normal)
   * @param {number} [o.gen=0]       the room's generation (see the top of this file)
   * @param {() => number} [o.workClock] a clock (ms) that runs while the page works, for the skip's
   *   time budget (0.0.11): solo play's game clock stands still within a frame, so the page passes its
   *   real one; tests leave it out (then `clock`, and the skip's step limit bounds each update)
   * @param {boolean} [o.endSequence=false] the pause after a round waits for the pages' sequence (0.1.00;
   *   see the top of this file); without it the pause is rules.roundEndPause
   */
  constructor({ clock, seats = 4, seed = 1, rules = null, botsFill = true, lobbyAfterMs = 0, level = DEFAULT_LEVEL, gen = 0, workClock = null, endSequence = false }) {
    super();
    this.clock = clock;
    this.workClock = workClock || clock;
    this.endSequence = !!endSequence;
    /** The highlights (0.1.00): the collector, the round's end as last sent, the match end's limit, when all had seen it. */
    this.hl = createCollector();
    this._rend = null;
    this._seqLimitAt = -1;
    this._allDoneAt = -1;
    /** The room's generation: how many times its host has changed. */
    this.gen = Math.max(0, Math.min(GEN_MAX, Math.floor(gen) || 0));
    /** The next address this host announced last (its heir's), '' if none yet: kept after the heir goes. */
    this.lastNext = '';
    this.seed = seed >>> 0;
    this.rules = makeRules(rules);
    /** The world chosen in the lobby: a world id, or RANDOM_WORLD (picked at the start). */
    this.worldChoice = rules && rules.world === RANDOM_WORLD ? RANDOM_WORLD : this.rules.world;
    this._level = isLevel(level) ? level : DEFAULT_LEVEL;
    this.botsFill = !!botsFill;
    this.lobbyAfterMs = Math.max(0, lobbyAfterMs || 0);
    /** Seats wanted in the lobby (a match without computer fill may have fewer). */
    this.seatCount = Math.max(C.MIN_SEATS, Math.min(C.MAX_SEATS, seats | 0));
    /** Seats: { kind: 'open' | 'human' | 'bot', peer, name, color, ready, token, auto, owner, dropAt } */
    this.seats = Array.from({ length: this.seatCount }, (_, i) => openSeat(i % 2, this._level));
    /** @type {Map<Object, Object>} connection -> peer (see accept) */
    this.peers = new Map();
    this.state = null;
    this.started = false;
    this.away = false;
    this._zero = clock();
    /** Ms of host time dropped after falling far behind (see the top of this file). */
    this.dropped = 0;
    this._queue = [];   // commands for the next step
    this._owners = [];  // the peer each queued command came from
    this._spareQueue = [];
    this._spareOwners = [];
    this._matchEndAt = -1;
    /** Tokens of removed players: refused for the rest of the room's life. */
    this._banned = new Set();
    /** The last CHAT_KEEP chat lines, oldest first. */
    this.chat = [];
    this._chatId = 0;
    this.stats = { steps: 0, snaps: 0, bad: 0, refusedCmds: 0, refused: 0, errors: 0, ckpts: 0, ckptBytes: 0, ckptMaxBytes: 0 };
    this._joinNo = 0;
    /** The heir (a peer), as of the last lobby; the one the last checkpoint went to; chat it has. */
    this._heir = null;
    this._ckHeir = null;
    this._ckChat = 0;
    this._ckAt = -1e12;
    this._ckDirty = false;
    /** During a new host's hold: the step the match stands at until host time reaches it; else -1. */
    this._holdTick = -1;
    this._holdSnapAt = -1e12;
    /** Link keys given out: gid -> { key, token }, and token -> gid (a player keeps his key in this room). */
    this.keys = new Map();
    this._gidOf = new Map();
    /** The addresses this host holds now (set by the page: its own id, the code once claimed). */
    this.addresses = [];
    /** Skips in this match (0.0.11; every snapshot carries it), the one under way ({ q, steps, at }), hellos waiting for it. */
    this.skipNo = 0;
    this._skip = null;
    this._deferred = [];
    this.lastSkip = null;
  }

  /** The addresses this host holds now: only a knock that dialled one of them is answered with a proof. */
  setAddresses(list) {
    this.addresses = Array.isArray(list) ? list.filter((a) => typeof a === 'string' && a) : [];
  }

  /** This player's link key (the same again for the same room token), made on his first welcome. */
  _linkKey(token) {
    const known = token ? this._gidOf.get(token) : null;
    if (known && this.keys.has(known)) return { gid: known, key: this.keys.get(known).key };
    const gid = randomHex(8), key = randomHex(16);
    this.keys.set(gid, { key, token: token || '' });
    if (token) this._gidOf.set(token, gid);
    while (this.keys.size > KEYS_MAX) {
      const [old, e] = this.keys.entries().next().value;
      this.keys.delete(old);
      if (e.token && this._gidOf.get(e.token) === old) this._gidOf.delete(e.token);
    }
    return { gid, key };
  }

  /** The host's time in ms: the match's simulation time (see the top of this file). */
  hostTime() {
    return this.clock() - this._zero - this.dropped;
  }

  /**
   * Takes over a new connection from a transport. The player must send 'hello' next.
   * @param {Object} conn
   * @param {Object} [o] { owner: true } for the host's own player
   */
  accept(conn, { owner = false } = {}) {
    const now = this.clock();
    const peer = { conn, seat: -1, name: '', token: '', spectate: false, helloed: false, owner: !!owner, ack: 0, ackTick: -1, lastSeq: 0,
      tokens: CMD_BURST, tokenT: now, msgTokens: MSG_BURST, msgT: now, chatRate: new ChatRateLimit(), lastHeard: now, joinNo: ++this._joinNo,
      // The player's own address (his PeerJS id, or his tab's channel): announced if he is the heir.
      addr: typeof conn.remote === 'string' && /^moonshot-v1-[A-Za-z0-9_-]{1,64}$/.test(conn.remote) ? conn.remote : '' };
    this.peers.set(conn, peer);
    conn.onmessage = (m) => this._onMessage(peer, m);
    conn.onclose = () => this._onClose(peer, 'lost');
  }

  // ---- What the lobby shows --------------------------------------------------------------------

  /** One seat as players see it (see protocol.js). */
  _seatView(s, i) {
    const team = s.team === 1 ? 1 : 0, level = s.level;
    if (s.kind === 'open') return { kind: 'open', name: '', team, level };
    if (s.kind === 'bot') return { kind: 'bot', name: s.token ? s.name || defaultName(i) : '', color: s.color, hold: !!s.token, team, level };
    return { kind: 'human', name: s.name || defaultName(i), color: s.color, ready: s.owner || s.ready, conn: !!s.peer, host: s.owner, team, level };
  }

  /** Seat i becomes a new record (fields), keeping the seat's team and level. */
  _reseat(i, fields) {
    const old = this.seats[i];
    this.seats[i] = { ...openSeat(old ? old.team : i % 2, old ? old.level : this._level), ...fields };
    return this.seats[i];
  }

  /** The seats that will play if the match starts now (people and computer players; open ones with fill on). */
  _playing() {
    return this.seats.filter((s) => s.kind !== 'open' || this.botsFill);
  }

  /** Why the match cannot start now ('' when it can): 'started', 'players', 'teams' or 'ready'. */
  startWhy() {
    if (this.started) return 'started';
    const playing = this._playing();
    if (playing.length < C.MIN_SEATS) return 'players';
    if (this.rules.teams && (!playing.some((s) => s.team === 0) || !playing.some((s) => s.team === 1))) return 'teams';
    for (const s of this.seats) if (s.kind === 'human' && s.peer && !s.owner && !s.ready) return 'ready';
    return '';
  }

  /**
   * The heir: the connected guest on the lowest seat; with no seated guest, the watcher who came
   * first; null when there is nobody. Only someone with an address of his own can be the heir (the
   * room goes there if the host goes).
   */
  _heirPeer() {
    let best = null, bestKey = Infinity;
    for (const p of this.peers.values()) {
      if (!p.helloed || p.owner || !p.conn.open || !p.addr) continue;
      const seated = p.seat >= 0 && this.seats[p.seat] && this.seats[p.seat].peer === p;
      const key = seated ? p.seat : 1000 + p.joinNo;
      if (key < bestKey) { bestKey = key; best = p; }
    }
    return best;
  }

  /** What the lobby shows: who sits where, the settings, and whether the match can start. */
  lobby() {
    const why = this.startWhy();
    let watchers = 0;
    for (const p of this.peers.values()) if (p.helloed && p.seat < 0) watchers++;
    const heir = this._heir = this._heirPeer();
    if (heir) this.lastNext = heir.addr;
    return {
      seats: this.seats.map((s, i) => this._seatView(s, i)),
      cfg: {
        seats: this.seatCount, roundWins: this.rules.roundWins, roundTime: this.rules.roundTime, botsFill: this.botsFill,
        world: this.worldChoice, worldSeed: this.rules.worldSeed, mode: this.rules.mode, teams: this.rules.teams,
        matchTime: this.rules.matchTime, scoreTarget: this.rules.scoreTarget, specialRocks: this.rules.specialRocks,
      },
      botsFill: this.botsFill,
      started: this.started,
      can: !why,
      why,
      watchers,
      gen: this.gen,
      heir: heir && heir.seat >= 0 ? heir.seat : -1,
      next: heir ? heir.addr : '',
    };
  }

  /** Before the start: whether computer players fill the empty seats. */
  setBotsFill(on) {
    if (this.started) return;
    this.botsFill = !!on;
    this._lobbyChanged();
  }

  /** The first colour no seat is using, preferring `want`. */
  _freeColor(want = -1) {
    const used = new Set(this.seats.filter((s) => s.kind !== 'open').map((s) => s.color));
    if (want >= 0 && want < PALETTE_SIZE && !used.has(want)) return want;
    for (let c = 0; c < PALETTE_SIZE; c++) if (!used.has(c)) return c;
    return 0;
  }

  /** The name a peer shows in chat and the lobby. */
  _nameOf(peer) {
    return peer.name || defaultName(peer.seat);
  }

  // ---- Messages ----------------------------------------------------------------------------------

  /** One message from a player, checked first. Bad messages are counted and dropped. */
  _onMessage(peer, raw) {
    if (!this.peers.has(peer.conn)) return;
    peer.lastHeard = this.clock();
    const m = checkFromClient(raw);
    if (!m) { this.stats.bad++; return; }
    // Before the hello only a knock and pings are answered (the fast lane may overtake the hello).
    if (!peer.helloed && m.t !== 'hello' && m.t !== 'ping' && m.t !== 'knock') { this.stats.refused++; return; }
    // During a skip a hello waits for its end: a newcomer starts from the match as it is after it.
    if (this._skip && m.t === 'hello') { this._deferred.push([peer, raw]); return; }
    try {
      switch (m.t) {
        case 'hello': this._hello(peer, m); break;
        case 'knock':
          // Once per link, before the hello: a proof if this host is the room at the address dialled.
          if (peer.helloed || peer.knocked) { this.stats.refused++; break; }
          peer.knocked = true;
          peer.conn.send(answerKnock({ knock: m, keys: this.keys, addresses: this.addresses }));
          break;
        case 'cmd': this._command(peer, m); break;
        case 'ping': peer.conn.sendFast(pong(m.c, this.hostTime(), this.dropped)); break;
        case 'bye': case 'leave': this._drop(peer); break;
        default:
          if (!this._takeMsg(peer)) { this.stats.refused++; break; }
          this._request(peer, m);
          break;
      }
    } catch (e) {
      // A host must never fall over on a message; the error is counted for checks.
      this.stats.errors++;
      this.lastError = String(e && e.stack ? e.stack : e).slice(0, 500);
    }
  }

  /** The lobby and chat message rate: true if this one may go. */
  _takeMsg(peer) {
    const now = this.clock();
    peer.msgTokens = Math.min(MSG_BURST, peer.msgTokens + (now - peer.msgT) * MSG_RATE / 1000);
    peer.msgT = now;
    if (peer.msgTokens < 1) return false;
    peer.msgTokens -= 1;
    return true;
  }

  /** The lobby requests and chat. Host-only ones from anyone but the owner change nothing. */
  _request(peer, m) {
    const ownerOnly = m.t === 'cfg' || m.t === 'seat' || m.t === 'kick' || m.t === 'start' || m.t === 'toLobby' || m.t === 'level' || m.t === 'even' || m.t === 'skip';
    if (ownerOnly && !peer.owner) { this.stats.refused++; peer.conn.send(nope('owner')); return; }
    switch (m.t) {
      case 'chat': this._chat(peer, m.text); break;
      case 'ready': this._ready(peer, m.on); break;
      case 'color': this._color(peer, m.c); break;
      case 'cfg': if (!this._cfg(m)) peer.conn.send(nope('cfg')); break;
      case 'seat': if (!this.setSeat(m.i, m.kind)) peer.conn.send(nope('seat')); break;
      case 'team': if (!this.setTeam(peer, m.i, m.v)) peer.conn.send(nope('team')); break;
      case 'level': if (!this.setLevel(m.i, m.v)) peer.conn.send(nope('level')); break;
      case 'even': if (!this.evenTeams()) peer.conn.send(nope('even')); break;
      case 'kick': if (!this.kick(m.i)) peer.conn.send(nope('kick')); break;
      case 'start':
        if (this.startWhy() || !this.start()) peer.conn.send(nope('start'));
        break;
      case 'toLobby': this.toLobby(); break;
      case 'skip': if (!this.skipRound()) peer.conn.send(nope('skip')); break;
      case 'seen': this._seenBy(peer, m); break;
      default: break;
    }
  }

  /** A player says hello: version check, a seat (or a place to watch from), the welcome. */
  _hello(peer, m) {
    if (peer.helloed) return;
    if (m.v !== PROTOCOL) { this._turnAway(peer, 'version'); return; }
    if (m.token && this._banned.has(m.token)) { this._turnAway(peer, 'kicked'); return; }
    if (this.peers.size > MAX_PEERS) { this._turnAway(peer, 'full'); return; }
    peer.name = cleanName(m.name);
    peer.token = m.token || '';
    peer.spectate = m.spectate;
    let back = false;
    // Someone coming back: the seat kept for his token (in the lobby, or played by a computer), or
    // his seat whose old connection has gone quiet (it died without the host noticing yet).
    const now = this.clock();
    const stale = (s) => s.kind === 'human' && s.peer && s.peer !== peer && !s.owner && now - s.peer.lastHeard >= LOBBY.STALE_MS;
    const mine = (s) => s.token === peer.token && ((!s.peer && (s.kind === 'human' || (s.kind === 'bot' && this.started))) || stale(s));
    // The owner's own player goes back to the seat marked as the owner's (a new host after a
    // hand-over); others look first for a person's seat waiting for them, then for a computer player
    // keeping one (tabs of one browser share a token: after a hand-over a guest still coming back
    // goes to his own waiting seat, not to the one a computer player keeps for the old host).
    let kept = -1;
    if (peer.owner) kept = this.seats.findIndex((s) => s.owner && s.kind === 'human' && !s.peer);
    if (kept < 0 && peer.token && !m.spectate) {
      kept = this.seats.findIndex((s) => s.kind === 'human' && mine(s));
      if (kept < 0) kept = this.seats.findIndex((s) => mine(s));
    }
    if (kept >= 0) {
      const old = this.seats[kept].peer;
      if (old) {
        // The old connection is dead: it goes quietly (the seat is not handed to a computer).
        this.peers.delete(old.conn);
        old.conn.close();
      }
      this._seatPeer(peer, kept);
      back = true;
    } else if (!m.spectate && !this.started) {
      let seat = peer.owner && this.seats[0] && this.seats[0].kind === 'open' ? 0 : this.seats.findIndex((s) => s.kind === 'open');
      if (seat < 0) { this._turnAway(peer, 'full'); return; }
      this._seatPeer(peer, seat);
    } else if (!m.spectate && this.started && !modeOf(this.rules).rounds) {
      // Respawn has no rounds to wait for: a computer player's seat (not one kept for someone who
      // dropped out) is taken over at once, with its score.
      const seat = this.seats.findIndex((s) => s.kind === 'bot' && !s.token);
      if (seat >= 0) this._seatPeer(peer, seat);
    }
    peer.helloed = true;
    const lk = this._linkKey(peer.token);
    peer.conn.send(welcome({ you: peer.seat, lobby: this.lobby(), rules: this.rules, started: this.started, chat: this.chat, away: this.away, owner: peer.owner, gid: lk.gid, key: lk.key }));
    this._lobbyChanged();
    if (this.started) peer.conn.sendFast(snapMsg(this.state.tick, 0, -1, this.dropped, snapshot(this.state), this.matchNo, this._holdLeft(), this.skipNo));
    // In the pause after a round (0.1.00): the round's end, so his page shows the standings too.
    if (this.started && this._rend && this.state.phase !== 'play' && this.state.phase !== 'countdown') peer.conn.send(this._rend);
    if (!peer.owner) this._system(back ? `${this._nameOf(peer)} is back` : peer.seat < 0 ? `${this._nameOf(peer)} joined · watching` : `${this._nameOf(peer)} joined`);
  }

  /** Puts a peer on a seat (open, a kept one, or a computer player's mid-match). */
  _seatPeer(peer, i) {
    const s = this.seats[i];
    if (this.started && this.state && s.kind === 'bot') setSeatKind(this.state, i, 'human');
    const color = s.kind === 'open' ? this._freeColor(i) : s.color;
    this._reseat(i, { kind: 'human', peer, name: peer.name || s.name, color, token: peer.token, owner: peer.owner });
    peer.seat = i;
    peer.ack = peer.lastSeq;
  }

  /** Refuses a player and closes the connection. */
  _turnAway(peer, why) {
    peer.conn.send(refuse(why));
    this.peers.delete(peer.conn);
    peer.conn.close();
  }

  /** A command: checked against the sender's seat and rate, then queued for the next step. */
  _command(peer, m) {
    if (m.seq <= peer.lastSeq) return; // a repeat
    peer.lastSeq = m.seq;
    const now = this.clock();
    peer.tokens = Math.min(CMD_BURST, peer.tokens + (now - peer.tokenT) * CMD_RATE / 1000);
    peer.tokenT = now;
    if (!this.started || this._skip || peer.seat < 0 || m.seat !== peer.seat || peer.tokens < 1) {
      this.stats.refusedCmds++;
      // Answered (by refusing), so the player stops predicting it; but not ahead of commands of
      // theirs still waiting for the next step (those are answered when they run).
      if (!this._owners.includes(peer)) peer.ack = Math.max(peer.ack, m.seq);
      return;
    }
    peer.tokens -= 1;
    const cmd = { seat: m.seat, type: m.type, seq: m.seq };
    if (m.target) cmd.target = m.target;
    if (m.dir) cmd.dir = m.dir;
    if (m.power !== undefined) cmd.power = m.power;
    if (m.charge !== undefined) cmd.charge = m.charge;
    if (m.at !== undefined) cmd.at = m.at;
    this._queue.push(cmd);
    this._owners.push(peer);
  }

  /** A player says bye (or leave). */
  _drop(peer) {
    if (!this.peers.has(peer.conn)) return;
    peer.conn.close();
    this._onClose(peer, 'left');
  }

  /**
   * A player's connection is gone. Mid-match a computer player takes the seat at once and keeps it
   * for him (his token); in the lobby a dropped connection keeps the seat for LOBBY.GRACE_MS, and
   * one who left on purpose frees it.
   */
  _onClose(peer, why) {
    if (!this.peers.delete(peer.conn)) return;
    if (!peer.helloed) return;
    // (Told to the page: a host left by every guest at once may be the one whose link went.)
    const hadHeir = !!this._heir;
    const seat = peer.seat;
    const name = this._nameOf(peer);
    const s = seat >= 0 ? this.seats[seat] : null;
    if (s && s.peer === peer) {
      if (this.started) {
        setSeatKind(this.state, seat, 'bot');
        this._reseat(seat, { kind: 'bot', name: s.name, color: s.color, token: why === 'kicked' ? '' : s.token });
        if (why !== 'kicked') this._system(`${name} ${why === 'left' ? 'left' : 'lost connection'} · computer plays`);
      } else if (why === 'lost' && s.token) {
        s.peer = null;
        s.dropAt = this.clock();
        this._system(`${name} lost connection`);
      } else {
        this._reseat(seat, {});
        if (why !== 'kicked') this._system(`${name} left`);
      }
    } else if (why !== 'kicked') this._system(`${name} left`);
    this._lobbyChanged();
    // Someone gone holds nobody up (0.1.00): perhaps everyone left has seen the highlights.
    this._checkSeen();
    this.emit('dropped', { why, seat, heir: hadHeir });
  }

  /** Tells everyone (each with their own seat) and anyone listening here that the lobby changed. */
  _lobbyChanged() {
    const lobby = this.lobby();
    const heir = this._heir;
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(lobbyMsg(lobby, p.seat, p.owner, p === heir));
    this.emit('lobby', lobby);
    // The heir is told at once what changed (a new heir gets everything).
    this._sendCheckpoint();
  }

  // ---- Handing the room over ------------------------------------------------------------------------

  /**
   * Everything a new host needs to carry on (see src/net/checkpoint.js): the seats with their
   * tokens, the settings, the chat lines after `chatAfter`, removed players' tokens, the match
   * number, the lobby/started flags and the simulation's full state. Holds other players' tokens:
   * only for the heir.
   */
  checkpoint({ chatAfter = 0, heirSeat = -1, final = false } = {}) {
    return {
      v: CKPT_VERSION, gen: this.gen, heirSeat, final,
      seed: this.seed, level: this._level, botsFill: this.botsFill, seatCount: this.seatCount, worldChoice: this.worldChoice, rules: this.rules,
      seats: this.seats.map((s) => ({ kind: s.kind, name: s.name, color: s.color, ready: !!s.ready, token: s.token || '', auto: !!s.auto, owner: !!s.owner, team: s.team, level: s.level })),
      banned: [...this._banned],
      // Every link key given out, so the heir can prove himself to everyone who comes back.
      keys: [...this.keys].map(([gid, e]) => [gid, e.key, e.token]),
      chat: this.chat.filter((l) => l.id > chatAfter),
      chatId: this._chatId,
      started: this.started,
      matchNo: this.matchNo || 0,
      endIn: this.started && this._matchEndAt >= 0 ? Math.max(0, this.lobbyAfterMs - (this.clock() - this._matchEndAt)) : -1,
      state: this.started && this.state ? packState(this.state) : null,
      // The highlights (0.1.00): the round's best moments so far, and its end once it has come.
      hl: this.started ? packCollector(this.hl, CKPT_MOMENTS) : null,
      rend: this.started && this._rend ? { r: this._rend.r, n: this._rend.n, c: this._rend.c, rh: this._rend.rh, ms: this._rend.ms } : null,
    };
  }

  /** A checkpoint to the heir now (if there is one). `final`: the host is leaving on purpose. */
  _sendCheckpoint(final = false) {
    const heir = this._heir;
    if (!heir || !heir.conn.open || !this.peers.has(heir.conn)) return false;
    // A new heir gets the whole chat; the same heir only the lines since the last checkpoint.
    if (heir !== this._ckHeir) { this._ckHeir = heir; this._ckChat = 0; }
    const before = heir.conn.sent || 0;
    heir.conn.send(ckptMsg(this.checkpoint({ chatAfter: this._ckChat, heirSeat: heir.seat, final })));
    const bytes = (heir.conn.sent || 0) - before;
    this._ckChat = this._chatId;
    this._ckAt = this.clock();
    this._ckDirty = false;
    this.stats.ckpts++;
    this.stats.ckptBytes = bytes;
    this.stats.ckptMaxBytes = Math.max(this.stats.ckptMaxBytes, bytes);
    return true;
  }

  /**
   * The host leaves on purpose: the heir gets a final checkpoint, everyone is told where the room
   * goes ('handover': the next generation, at the heir's address) and disconnected. With no heir the
   * room just closes. Returns true if the room was handed over.
   */
  handOver() {
    this._heir = this._heirPeer();
    if (!this._heir) { this.close(); return false; }
    this._sendCheckpoint(true);
    this._moveAll(this._heir.addr);
    this.handedOver = true;
    return true;
  }

  /**
   * A host left by every guest found the room going on at the next address he himself announced
   * (his heir took over): anyone still linked to him is told to go there, and the room here ends.
   * Refused (false) for any other address.
   */
  moveTo(addr) {
    if (!addr || addr !== this.lastNext) return false;
    this._moveAll(addr);
    this.handedOver = true;
    return true;
  }

  /** 'handover' (next generation, `addr`) to every guest, then each link is closed. */
  _moveAll(addr) {
    const msg = handoverMsg(this.gen + 1, addr);
    for (const p of [...this.peers.values()]) {
      if (p.owner) continue; // the host's own player goes with the page
      if (p.helloed) p.conn.send(msg);
      p.conn.close();
      this.peers.delete(p.conn);
    }
  }

  /** Ms left of a new host's hold (0 when none). */
  _holdLeft() {
    return this._holdTick >= 0 ? Math.max(0, this._holdTick * TICK_MS - this.hostTime()) : 0;
  }

  /**
   * A new host carrying on from a checkpoint (see the top of this file). The heir keeps his seat
   * and becomes the owner (his own player says hello with { owner: true }); the old host's seat is
   * a computer player holding his token (mid-match), or in the lobby kept for him like anyone who
   * dropped out (opened if he left on purpose); everyone else's seat waits for them. A match carried
   * over stands still for HANDOVER.HOLD_MS; then anyone not back gets a computer player keeping his
   * seat. Throws if the checkpoint is malformed.
   * @param {Object} ck   the last checkpoint the heir was sent
   * @param {Object} o    { clock, lobbyAfterMs }
   */
  static fromCheckpoint(ck, { clock, lobbyAfterMs = 0, workClock = null, endSequence = false } = {}) {
    const c = cleanCheckpoint(ck);
    const h = new HostSession({ clock, seats: c.seatCount, seed: c.seed, rules: c.rules, botsFill: c.botsFill, lobbyAfterMs, level: c.level, gen: c.gen + 1, workClock, endSequence });
    h.worldChoice = c.worldChoice;
    h.seatCount = c.seatCount;
    h._banned = new Set(c.banned);
    for (const [gid, key, token] of c.keys) { h.keys.set(gid, { key, token }); if (token) h._gidOf.set(token, gid); }
    h.chat = c.chat.slice(-CHAT_KEEP);
    h._chatId = Math.max(c.chatId, ...h.chat.map((l) => l.id), 0);
    h.matchNo = c.matchNo;
    const now = clock();
    const heir = c.heirSeat;
    const oldOwners = [];
    h.seats = c.seats.map((s, i) => {
      const seat = { ...openSeat(s.team, s.level), ...s, peer: null, dropAt: -1 };
      if (seat.kind !== 'human') { seat.owner = false; return seat; }
      if (i === heir) { seat.owner = true; seat.ready = true; return seat; }
      if (seat.owner) oldOwners.push(i);
      seat.owner = false;
      seat.ready = false;
      if (!c.started) seat.dropAt = now;
      return seat;
    });
    if (c.started) {
      h.started = true;
      h.state = c.state;
      // The old host's seat: a computer player keeping it for him (he may come back as a guest).
      for (const i of oldOwners) {
        setSeatKind(h.state, i, 'bot');
        h._reseat(i, { kind: 'bot', name: h.seats[i].name, color: h.seats[i].color, token: h.seats[i].token });
      }
      // The match's clock is set back by the hold: no step runs until host time reaches its step.
      h._holdTick = h.state.tick;
      h._zero = now + HANDOVER.HOLD_MS - h.state.tick * TICK_MS;
      h.dropped = 0;
      h._matchEndAt = c.endIn >= 0 ? now + HANDOVER.HOLD_MS - Math.max(0, lobbyAfterMs - c.endIn) : -1;
      // The highlights (0.1.00): the moments the old host knew (its last checkpoint's), and the round's end.
      // Everyone's page goes to the standings after a hand-over; they stay up at least HL.STANDINGS_MIN_S
      // after the hold, and the pause's limit (in the state) still holds, so the room neither hangs nor
      // skips them.
      h.hl = unpackCollector(c.hl, h.state);
      h._rend = c.rend ? rendMsg(c.rend.r, c.rend.n, c.rend.c, c.rend.rh, c.rend.ms) : null;
      if (h.endSequence && h.state.phase === 'roundEnd') setRoundEndTick(h.state, Math.max(h.state.phaseEndTick, h.state.tick + ticksFor(HL.STANDINGS_MIN_S)));
      if (h.endSequence && h.state.phase === 'matchEnd' && h._matchEndAt < 0) h._seqLimitAt = now + HANDOVER.HOLD_MS + (HL.STANDINGS_MIN_S + HL.EXTRA_S) * 1000;
    } else if (c.final) {
      for (const i of oldOwners) h._reseat(i, {});
    }
    // The seats as they stand at the start of the match may be fewer than the setting (no fill).
    if (!h.started) while (h.seats.length < h.seatCount) h.seats.push(openSeat(h.seats.length % 2, h._level));
    const name = heir >= 0 && h.seats[heir] ? h.seats[heir].name || defaultName(heir) : 'A watcher';
    h._system(`${name} is the host now`);
    return h;
  }

  // ---- Lobby requests ----------------------------------------------------------------------------

  /** A person's ready mark (the owner is always ready). */
  _ready(peer, on) {
    const s = this.seats[peer.seat];
    if (this.started || !s || s.peer !== peer || s.owner) return;
    if (s.ready === on) return;
    s.ready = on;
    this._lobbyChanged();
  }

  /** A person's colour: any colour no other seat is using. */
  _color(peer, c) {
    const s = this.seats[peer.seat];
    if (this.started || !s || s.peer !== peer) { peer.conn.send(nope('color')); return; }
    if (s.color === c) return;
    if (this.seats.some((o) => o !== s && o.kind !== 'open' && o.color === c)) { peer.conn.send(nope('color')); return; }
    s.color = c;
    this._lobbyChanged();
  }

  /**
   * Settings (owner only, lobby only; each already checked against the lobby's choices by the
   * protocol). False if refused; nothing changes then. A world id is checked again here.
   */
  _cfg(m) {
    if (this.started) return false;
    if (m.world !== undefined && m.world !== RANDOM_WORLD && !isWorldId(m.world)) return false;
    if (m.seats !== undefined && !this._resize(Math.max(C.MIN_SEATS, Math.min(C.MAX_SEATS, m.seats)))) return false;
    const over = {};
    for (const k of ['roundWins', 'roundTime', 'matchTime', 'scoreTarget', 'mode', 'teams', 'worldSeed', 'specialRocks']) if (m[k] !== undefined) over[k] = m[k];
    if (m.world !== undefined) {
      this.worldChoice = m.world;
      if (m.world !== RANDOM_WORLD) over.world = m.world;
    }
    this.rules = makeRules({ ...this.rules, ...over });
    if (m.botsFill !== undefined) this.botsFill = m.botsFill;
    this._lobbyChanged();
    return true;
  }

  /**
   * A seat's team (team play, lobby only): the owner moves any seat; a guest only his own, and not
   * while he is marked ready. False if refused.
   */
  setTeam(peer, i, team) {
    const s = this.seats[i];
    if (this.started || !s || !this.rules.teams || (team !== 0 && team !== 1)) return false;
    if (!peer.owner && (peer.seat !== i || s.peer !== peer || s.ready)) return false;
    if (s.team !== team) { s.team = team; this._lobbyChanged(); }
    return true;
  }

  /** How strong a seat's computer player is (a computer player's seat, or an open one it would fill). Lobby only. */
  setLevel(i, level) {
    const s = this.seats[i];
    if (this.started || !s || s.kind === 'human' || !isLevel(level)) return false;
    if (s.level !== level) { s.level = level; this._lobbyChanged(); }
    return true;
  }

  /**
   * Balances the teams (team play, lobby only): seats that will play move from the larger team to
   * the smaller until they differ by at most one, computer players first, then open seats, then
   * people (the owner last). False if teams are off or a match is on.
   */
  evenTeams() {
    if (this.started || !this.rules.teams) return false;
    const rank = (s) => (s.kind === 'bot' && !s.token ? 0 : s.kind === 'open' ? 1 : s.owner ? 3 : 2);
    let moved = false;
    for (let guard = 0; guard < C.MAX_SEATS; guard++) {
      const playing = this._playing();
      const a = playing.filter((s) => s.team === 0).length, b = playing.length - a;
      if (Math.abs(a - b) <= 1) break;
      const from = a > b ? 0 : 1;
      let pick = null;
      for (let k = this.seats.length - 1; k >= 0; k--) {
        const s = this.seats[k];
        if (!playing.includes(s) || s.team !== from) continue;
        if (!pick || rank(s) < rank(pick)) pick = s;
      }
      if (!pick) break;
      pick.team = 1 - from;
      moved = true;
    }
    if (moved) this._lobbyChanged();
    return true;
  }

  /**
   * The number of seats. Grows with open seats at the end; shrinks by taking out open seats, then
   * computer players, from the end. Never takes out a person: false if it would have to.
   */
  _resize(n) {
    const seats = this.seats.slice();
    while (seats.length < n) seats.push(openSeat(seats.length % 2, this._level));
    while (seats.length > n) {
      let i = -1;
      for (let k = seats.length - 1; k >= 0 && i < 0; k--) if (seats[k].kind === 'open') i = k;
      for (let k = seats.length - 1; k >= 0 && i < 0; k--) if (seats[k].kind === 'bot') i = k;
      if (i < 0) return false;
      seats.splice(i, 1);
    }
    this.seats = seats;
    this.seatCount = n;
    this._reindex();
    return true;
  }

  /** Every seated peer's seat number from where its seat now is. */
  _reindex() {
    for (const p of this.peers.values()) if (p.seat >= 0) p.seat = -1;
    this.seats.forEach((s, i) => { if (s.peer) s.peer.seat = i; });
  }

  /** A computer player on an open seat ('bot'), or none on a computer player's seat ('open'). Lobby only. */
  setSeat(i, kind) {
    const s = this.seats[i];
    if (this.started || !s || s.kind === 'human' || s.kind === kind) return false;
    this._reseat(i, kind === 'bot' ? { kind: 'bot', color: this._freeColor(i) } : {});
    this._lobbyChanged();
    return true;
  }

  /**
   * Removes the person on seat i (never the owner): he is told ('kicked') and his token is refused
   * from then on. The seat opens (lobby) or a computer player takes it (match). False if refused.
   */
  kick(i) {
    const s = this.seats[i];
    if (!s || s.kind !== 'human' || s.owner) return false;
    if (s.token) this._banned.add(s.token);
    const peer = s.peer;
    this._system(`${s.name || defaultName(i)} was removed`);
    if (peer) {
      peer.conn.send(bye('kicked'));
      peer.conn.close();
      this._onClose(peer, 'kicked');
    } else {
      // Dropped out of the lobby, his seat kept: it opens.
      this._reseat(i, {});
      this._lobbyChanged();
    }
    return true;
  }

  // ---- Chat ----------------------------------------------------------------------------------------

  /** A chat line from a player: cleaned, rate limited (a refusal goes to the sender only), sent to all. */
  _chat(peer, text) {
    const clean = cleanChatText(text);
    if (!clean) return;
    if (!peer.chatRate.take(this.clock())) { peer.conn.send(nope('chat-fast')); return; }
    const s = this.seats[peer.seat];
    this._addLine({ seat: peer.seat, name: this._nameOf(peer), color: s && s.peer === peer ? s.color : -1, text: clean, sys: false });
  }

  /** A line from the room itself (joined, left, removed, a computer took over). */
  _system(text) {
    this._addLine({ seat: -1, name: '', color: -1, text, sys: true });
  }

  _addLine(line) {
    this._ckDirty = true;
    line.id = ++this._chatId;
    this.chat.push(line);
    if (this.chat.length > CHAT_KEEP) this.chat.splice(0, this.chat.length - CHAT_KEEP);
    const msg = chatMsg(line);
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
    this.emit('chat', line);
  }

  // ---- Away ------------------------------------------------------------------------------------------

  /** Says whether the host's page is hidden: 'away' to every player, when it changes. */
  setAway(on) {
    on = !!on;
    if (on === this.away) return;
    this.away = on;
    const msg = awayMsg(on);
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
    this.emit('away', { on });
  }

  // ---- The match ------------------------------------------------------------------------------------

  /**
   * Starts the match. People who dropped out of the lobby get a computer player on their seat
   * (kept for them). Open seats become computer players if botsFill is on; otherwise they are
   * removed (and the players re-seated in order). Needs at least two seats. Returns false if it
   * cannot start. (The 'start' message also checks that everyone is ready: startWhy.)
   */
  start() {
    if (this.started) return false;
    const fill = this.botsFill;
    const filled = this.seats.filter((s) => s.kind !== 'open').length;
    if (!fill && filled < C.MIN_SEATS) return false;
    for (const s of this.seats) {
      if (s.kind === 'human' && !s.peer) { s.kind = 'bot'; s.dropAt = -1; }
    }
    if (!fill) {
      this.seats = this.seats.filter((s) => s.kind !== 'open');
      this._reindex();
    } else {
      for (let i = 0; i < this.seats.length; i++) {
        const s = this.seats[i];
        if (s.kind === 'open') this._reseat(i, { kind: 'bot', auto: true, color: this._freeColor(i) });
      }
    }
    if (this.seats.length > C.MAX_SEATS) return false;
    // A random world is picked now, by the host alone; everyone is told in the 'start' message.
    if (this.worldChoice === RANDOM_WORLD) this.rules = makeRules({ ...this.rules, world: pickRandomWorld(this.seed, this.seats.length) });
    this.started = true;
    this._newMatch(this.seed);
    return true;
  }

  /** A fresh match with the same seats (people stay people). Only once started. */
  restart({ seed = (this.seed + 1) >>> 0 } = {}) {
    if (!this.started) return false;
    this.seed = seed >>> 0;
    this._newMatch(this.seed);
    return true;
  }

  /**
   * Ends the match and takes everyone back to the lobby, over the same connections. Computer
   * players that filled empty seats, and seats kept for people who dropped out, open again; the
   * seats come back to the number chosen; ready marks are cleared; anyone watching takes an open
   * seat. Returns false if no match is on.
   */
  toLobby() {
    if (!this.started) return false;
    this.started = false;
    this.state = null;
    this._dropSkip();
    this._holdTick = -1;
    this._queue.length = 0;
    this._owners.length = 0;
    this._matchEndAt = -1;
    this._rend = null; this._seqLimitAt = -1; this._allDoneAt = -1;
    this.seed = (this.seed + 1) >>> 0;
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i];
      if (s.kind === 'bot' && (s.auto || s.token)) this._reseat(i, {});
      else if (s.kind === 'human') s.ready = false;
    }
    while (this.seats.length < this.seatCount) this.seats.push(openSeat(this.seats.length % 2, this._level));
    this._reindex();
    for (const p of this.peers.values()) {
      if (!p.helloed || p.seat >= 0 || p.spectate) continue;
      const i = this.seats.findIndex((s) => s.kind === 'open');
      if (i < 0) break;
      this._seatPeer(p, i);
    }
    this._lobbyChanged();
    return true;
  }

  /** Creates the match, resets the clock to its tick 0 and tells everyone. */
  _newMatch(seed) {
    this.state = createMatch({ seed, seats: this.seats.map((s) => ({ kind: s.kind === 'human' ? 'human' : 'bot', team: s.team, level: s.level })), rules: this.rules });
    // Each match has its number: a snapshot of the one before that arrives late is told apart.
    this.matchNo = (this.matchNo || 0) + 1;
    this._dropSkip();
    this.skipNo = 0;
    this._holdTick = -1;
    this._zero = this.clock();
    this.dropped = 0;
    this._matchEndAt = -1;
    this._queue.length = 0;
    this._owners.length = 0;
    this.hl = createCollector();
    collectorNewRound(this.hl, this.state);
    this._rend = null; this._seqLimitAt = -1; this._allDoneAt = -1;
    for (const p of this.peers.values()) {
      if (!p.helloed) continue;
      p.ack = p.lastSeq;
      p.ackTick = -1;
      p.conn.send(startMsg({ you: p.seat, rules: this.rules, seats: this.seats.length, n: this.matchNo }));
    }
    this._lobbyChanged();
    this._sendSnaps();
  }

  /** Runs the steps that are due by now (at most MAX_STEPS; any more time is dropped), and the lobby's timeouts. */
  update() {
    // The heir hears of new chat lines, and of the match, every HANDOVER.CKPT_MS.
    if ((this.started || this._ckDirty) && this.clock() - this._ckAt >= HANDOVER.CKPT_MS) this._sendCheckpoint();
    if (!this.started) { this._lobbyTimeouts(); return; }
    if (this._skip) { this._skipSome(); return; }
    if (this._holdTick >= 0) {
      // A new host's hold: nothing steps until host time reaches the match's step; snapshots
      // (saying how long is left) keep going so everyone coming back sees where things stand.
      if (this.hostTime() < this._holdTick * TICK_MS) {
        if (this.clock() - this._holdSnapAt >= HANDOVER.HOLD_SNAP_MS) { this._holdSnapAt = this.clock(); this._sendSnaps(); }
        return;
      }
      this._holdTick = -1;
      this._holdEnded();
    }
    const due = Math.floor(this.hostTime() / TICK_MS);
    let n = 0;
    while (this.started && this.state.tick < due && n < MAX_STEPS) { this._tick(); n++; }
    if (!this.started) return;
    if (this.state.tick < due) this.dropped += (due - this.state.tick) * TICK_MS;
    if (this.lobbyAfterMs > 0 && this.state.phase === 'matchEnd') {
      const now = this.clock();
      if (this._matchEndAt < 0) {
        // With the sequence (0.1.00) the lobby's wait starts once everyone has seen the highlights
        // (_checkSeen), or at the sequence's limit.
        if (!this.endSequence) this._matchEndAt = now;
        else if (this._seqLimitAt < 0) this._seqLimitAt = now + (HL.WINNER_S + HL.EXTRA_S) * 1000;
        else if (now >= this._seqLimitAt) this._matchEndAt = now;
      } else if (now - this._matchEndAt >= this.lobbyAfterMs) this.toLobby();
    }
  }

  /** A new host's hold is over: anyone not back yet gets a computer player keeping his seat. */
  _holdEnded() {
    let changed = false;
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i];
      if (s.kind !== 'human' || s.peer || s.owner) continue;
      setSeatKind(this.state, i, 'bot');
      this._reseat(i, { kind: 'bot', name: s.name, color: s.color, token: s.token });
      this._system(`${s.name || defaultName(i)} is not back · computer plays`);
      changed = true;
    }
    if (changed) this._lobbyChanged();
  }

  // ---- The skip to the end of a round (0.0.11; see the top of this file) ---------------------------

  /**
   * Why the round cannot be skipped now ('' when it can): 'started' (no match), 'skipping' (one is
   * under way), 'hold' (a new host's hold), 'mode' (Respawn), 'phase' (not in play), 'people' (a
   * person is still in the round).
   */
  skipWhy() {
    if (!this.started || !this.state) return 'started';
    if (this._skip) return 'skipping';
    if (this._holdTick >= 0) return 'hold';
    if (!modeOf(this.state.rules).skip) return 'mode';
    if (this.state.phase !== 'play') return 'phase';
    return skippable(this.state.rules, this.state.phase, this.state.players) ? '' : 'people';
  }

  /** Starts working the rest of the round out (see the top of this file). False if it may not now. */
  skipRound() {
    if (this.skipWhy()) return false;
    // Commands waiting for the next step are answered (refused): an out person's change nothing.
    for (let i = 0; i < this._queue.length; i++) this._owners[i].ack = Math.max(this._owners[i].ack, this._queue[i].seq);
    this._queue.length = 0;
    this._owners.length = 0;
    this.skipNo++;
    this._skip = { q: this.skipNo, from: this.state.tick, steps: 0, at: this.clock(), updates: 0, longest: 0 };
    const msg = skipMsg(this.skipNo);
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
    this.emit('skip', { q: this.skipNo, on: true });
    return true;
  }

  /** Steps the skip on for at most SKIP.BUDGET_MS (and SKIP.CHUNK_STEPS); ends it when the round is over. */
  _skipSome() {
    const sk = this._skip, st = this.state;
    const t0 = this.workClock();
    let n = 0;
    // (The round's own time limit ends it; the last test is a guard against a round that never would.)
    while (st.phase === 'play' && n < SKIP.CHUNK_STEPS && !(st.phaseEndTick >= 0 && st.tick > st.phaseEndTick + C.TICK_HZ)) {
      step(st, null);
      n++;
      if (n % SKIP.CHECK_EVERY === 0 && this.workClock() - t0 >= SKIP.BUDGET_MS) break;
    }
    sk.steps += n;
    sk.updates++;
    sk.longest = Math.max(sk.longest, this.workClock() - t0);
    this.stats.steps += n;
    if (st.phase !== 'play' || (st.phaseEndTick >= 0 && st.tick > st.phaseEndTick + C.TICK_HZ)) this._skipDone();
  }

  /**
   * The skip is over: the host's clock moves on to the match's step (so no step is due and none is
   * dropped), everyone is told by how much, a snapshot goes at once, the heir gets a checkpoint at
   * the next update, and hellos that waited are answered.
   */
  _skipDone() {
    const sk = this._skip;
    this._skip = null;
    const before = this.hostTime();
    this._zero = this.clock() - this.dropped - this.state.tick * TICK_MS;
    const j = this.hostTime() - before;
    const msg = skipMsg(sk.q, this.state.tick, Math.round(j * 1000) / 1000);
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
    this.lastSkip = { q: sk.q, from: sk.from, to: this.state.tick, steps: sk.steps, updates: sk.updates, longestMs: sk.longest, ms: this.clock() - sk.at, jumpMs: j };
    this._ckAt = -1e12;
    this._sendSnaps();
    this.emit('skip', { q: sk.q, on: false, k: this.state.tick, j });
    // Nothing from the skipped part can be a highlight (0.1.00); the round ended in it.
    collectorSkipped(this.hl, sk.from, this.state.tick);
    if (this.state.phase === 'roundEnd' || this.state.phase === 'matchEnd') this._roundEnded();
    this._flushDeferred();
  }

  /** A skip is abandoned (the match ended or restarted under it): hellos that waited are answered. */
  _dropSkip() {
    if (!this._skip) return;
    this._skip = null;
    this._flushDeferred();
  }

  /** Answers the hellos that waited for a skip to end. */
  _flushDeferred() {
    const list = this._deferred;
    this._deferred = [];
    for (const [peer, raw] of list) if (this.peers.has(peer.conn)) this._onMessage(peer, raw);
  }

  /** In the lobby: seats kept for people who dropped out open after LOBBY.GRACE_MS. */
  _lobbyTimeouts() {
    const now = this.clock();
    let changed = false;
    for (let i = 0; i < this.seats.length; i++) {
      const s = this.seats[i];
      if (s.kind === 'human' && !s.peer && s.dropAt >= 0 && now - s.dropAt >= LOBBY.GRACE_MS) {
        this._reseat(i, {});
        changed = true;
      }
    }
    if (changed) this._lobbyChanged();
  }

  /** One simulation step with the queued commands, then events and (every SNAP_EVERY) snapshots. */
  _tick() {
    const cmds = this._queue, owners = this._owners;
    this._queue = this._spareQueue; this._owners = this._spareOwners;
    const appliedAt = this.state.tick;
    const events = step(this.state, cmds);
    for (let i = 0; i < cmds.length; i++) { owners[i].ack = Math.max(owners[i].ack, cmds[i].seq); owners[i].ackTick = appliedAt; }
    cmds.length = 0; owners.length = 0;
    this._spareQueue = cmds; this._spareOwners = owners;
    this.stats.steps++;
    if (events.length) {
      const msg = evMsg(this.state.tick, events);
      for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
      this._highlights(events);
      if (events.some((e) => e.type === 'phase' && e.phase === 'countdown')) this._seatWaiting();
      this.emit('events', events);
    }
    if (this.state.tick % SNAP_EVERY === 0) this._sendSnaps();
  }

  // ---- The end of a round as a sequence (0.1.00; see the top of this file) ---------------------------

  /** One step's events for the highlights: marks for the moments worth one; the round's end; a new round. */
  _highlights(events) {
    const marks = collect(this.hl, events, this.state);
    for (const c of marks) {
      const msg = markMsg(c);
      for (const p of this.peers.values()) if (p.helloed) p.conn.send(msg);
    }
    for (const e of events) {
      if (e.type !== 'phase') continue;
      if (e.phase === 'roundEnd' || e.phase === 'matchEnd') this._roundEnded();
      else if (e.phase === 'countdown') { collectorNewRound(this.hl, this.state); this._rend = null; this._allDoneAt = -1; }
    }
  }

  /**
   * A round (or a match) is over: the reel is chosen and sent with this round's hits and the reel's
   * length; with the sequence, the pause is held until its limit (the winner, the reel and HL.EXTRA_S).
   */
  _roundEnded() {
    const st = this.state;
    const reel = chooseReel(this.hl);
    const ms = reelPlayMs(reel);
    this._rend = rendMsg(st.round, this.matchNo || 0, reel, roundHits(this.hl, st), ms);
    for (const p of this.peers.values()) { p.seenRound = 0; p.go = false; if (p.helloed) p.conn.send(this._rend); }
    this._allDoneAt = -1;
    const limitS = HL.WINNER_S + ms / 1000 + HL.EXTRA_S;
    if (this.endSequence) {
      if (st.phase === 'roundEnd') setRoundEndTick(st, st.tick + ticksFor(limitS));
      else this._seqLimitAt = this.clock() + limitS * 1000;
    }
    this.emit('rend', this._rend);
  }

  /** A person says he has seen round r's highlights (it counts only for him). */
  _seenBy(peer, m) {
    if (!this.started || !this._rend || m.r !== this._rend.r) return;
    peer.seenRound = m.r;
    peer.go = !!m.go;
    this._checkSeen();
  }

  /**
   * Has every connected person seen the highlights? Then the standings stay up HL.STANDINGS_MIN_S more
   * and the next round starts (never later than the limit already set); one person alone who asks to
   * go on goes on at once. After the last round, the lobby's wait starts.
   */
  _checkSeen() {
    if (!this.endSequence || !this.started || !this._rend || !this.state) return;
    const st = this.state;
    if (st.phase !== 'roundEnd' && st.phase !== 'matchEnd') return;
    let n = 0, done = 0, go = false;
    for (const p of this.peers.values()) {
      if (!p.helloed) continue;
      n++;
      if (p.seenRound === this._rend.r) { done++; go = p.go; }
    }
    if (!n || done < n) return;
    const now = this.clock();
    if (this._allDoneAt < 0) this._allDoneAt = now;
    const goNow = n === 1 && go;
    if (st.phase === 'roundEnd') {
      const want = goNow ? st.tick + 1 : st.tick + ticksFor(HL.STANDINGS_MIN_S);
      if (want < st.phaseEndTick) setRoundEndTick(st, want);
    } else if (this._matchEndAt < 0) this._matchEndAt = now;
  }

  /** At a round's countdown, players who joined mid-match take over computer players' seats. */
  _seatWaiting() {
    let changed = false;
    for (const p of this.peers.values()) {
      if (!p.helloed || p.seat >= 0 || p.spectate) continue;
      // Not a seat kept for someone who dropped out: he may come back.
      const seat = this.seats.findIndex((s) => s.kind === 'bot' && !s.token);
      if (seat < 0) break;
      this._seatPeer(p, seat);
      changed = true;
    }
    if (changed) this._lobbyChanged();
  }

  /** A snapshot to every player, on the fast lane. */
  _sendSnaps() {
    const s = snapshot(this.state);
    const w = this._holdLeft();
    this.stats.snaps++;
    for (const p of this.peers.values()) {
      if (p.helloed) p.conn.sendFast(snapMsg(this.state.tick, p.ack, p.ackTick, this.dropped, s, this.matchNo, w, this.skipNo));
    }
  }

  /** Ends the session: everyone is told the room closed and is disconnected. */
  close() {
    for (const p of [...this.peers.values()]) {
      p.conn.send(bye('closed'));
      p.conn.close();
    }
    this.peers.clear();
  }
}
