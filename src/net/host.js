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
import { C, createMatch, step, setSeatKind, snapshot, makeRules, modeOf, WORLD_INFO, isWorldId, DEFAULT_LEVEL, isLevel } from '../sim/index.js';
import {
  PROTOCOL, PALETTE_SIZE, RANDOM_WORLD, checkFromClient, welcome, refuse, lobbyMsg, startMsg, snapMsg, evMsg, pong, bye, chatMsg, nope,
  awayMsg,
} from './protocol.js';
import { cleanName, cleanChatText, defaultName, ChatRateLimit, CHAT_KEEP } from './chat.js';
import { Emitter } from './emitter.js';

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
   */
  constructor({ clock, seats = 4, seed = 1, rules = null, botsFill = true, lobbyAfterMs = 0, level = DEFAULT_LEVEL }) {
    super();
    this.clock = clock;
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
    this.stats = { steps: 0, snaps: 0, bad: 0, refusedCmds: 0, refused: 0, errors: 0 };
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
      tokens: CMD_BURST, tokenT: now, msgTokens: MSG_BURST, msgT: now, chatRate: new ChatRateLimit(), lastHeard: now };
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

  /** What the lobby shows: who sits where, the settings, and whether the match can start. */
  lobby() {
    const why = this.startWhy();
    let watchers = 0;
    for (const p of this.peers.values()) if (p.helloed && p.seat < 0) watchers++;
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
    // Before the hello only pings are answered (the fast lane may overtake the hello).
    if (!peer.helloed && m.t !== 'hello' && m.t !== 'ping') { this.stats.refused++; return; }
    try {
      switch (m.t) {
        case 'hello': this._hello(peer, m); break;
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
    const ownerOnly = m.t === 'cfg' || m.t === 'seat' || m.t === 'kick' || m.t === 'start' || m.t === 'toLobby' || m.t === 'level' || m.t === 'even';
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
    const kept = peer.token && !m.spectate ? this.seats.findIndex((s) => s.token === peer.token
      && ((!s.peer && (s.kind === 'human' || (s.kind === 'bot' && this.started))) || stale(s))) : -1;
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
    peer.conn.send(welcome({ you: peer.seat, lobby: this.lobby(), rules: this.rules, started: this.started, chat: this.chat, away: this.away, owner: peer.owner }));
    this._lobbyChanged();
    if (this.started) peer.conn.sendFast(snapMsg(this.state.tick, 0, -1, this.dropped, snapshot(this.state), this.matchNo));
    if (!peer.owner || back) this._system(back ? `${this._nameOf(peer)} is back` : peer.seat < 0 ? `${this._nameOf(peer)} joined · watching` : `${this._nameOf(peer)} joined`);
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
    if (!this.started || peer.seat < 0 || m.seat !== peer.seat || peer.tokens < 1) {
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
  }

  /** Tells everyone (each with their own seat) and anyone listening here that the lobby changed. */
  _lobbyChanged() {
    const lobby = this.lobby();
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(lobbyMsg(lobby, p.seat, p.owner));
    this.emit('lobby', lobby);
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
    this._queue.length = 0;
    this._owners.length = 0;
    this._matchEndAt = -1;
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
    this._zero = this.clock();
    this.dropped = 0;
    this._matchEndAt = -1;
    this._queue.length = 0;
    this._owners.length = 0;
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
    if (!this.started) { this._lobbyTimeouts(); return; }
    const due = Math.floor(this.hostTime() / TICK_MS);
    let n = 0;
    while (this.started && this.state.tick < due && n < MAX_STEPS) { this._tick(); n++; }
    if (!this.started) return;
    if (this.state.tick < due) this.dropped += (due - this.state.tick) * TICK_MS;
    if (this.lobbyAfterMs > 0 && this.state.phase === 'matchEnd') {
      if (this._matchEndAt < 0) this._matchEndAt = this.clock();
      else if (this.clock() - this._matchEndAt >= this.lobbyAfterMs) this.toLobby();
    }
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
      if (events.some((e) => e.type === 'phase' && e.phase === 'countdown')) this._seatWaiting();
      this.emit('events', events);
    }
    if (this.state.tick % SNAP_EVERY === 0) this._sendSnaps();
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
    this.stats.snaps++;
    for (const p of this.peers.values()) {
      if (p.helloed) p.conn.sendFast(snapMsg(this.state.tick, p.ack, p.ackTick, this.dropped, s, this.matchNo));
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
