// The host session: owns the one real simulation, the seats and a minimal lobby. Players connect
// through any transport (src/net/transports.js); the host checks every message
// (src/net/protocol.js), applies valid commands at its next step, steps the simulation at a
// fixed rate from the clock it is given, and sends snapshots about 15 times a second on the fast
// lane and the simulation's events on the reliable one.
//
// The host has no seat of its own: the person at the host's screen plays through a
// ClientSession joined over a memory link, exactly like everyone else.
//
//   const host = new HostSession({ clock, seats: 4, seed, rules, botsFill: true })
//   host.accept(conn)          a player's connection (the player sends 'hello' next)
//   host.start()               the match begins: open seats become bots (if botsFill)
//   host.update()              run any steps that are due (call often: every frame)
//   host.restart({ seed })     a fresh match with the same seats
//   host.lobby()               { seats: [{ kind: 'open'|'human'|'bot', name }], botsFill, started }
//   host.on('lobby', fn)       seats or settings changed
//   host.close()
//
// Seats: before the start, each player who says hello takes the first open seat. A player who
// leaves mid-match is replaced by a bot at once. A player who joins mid-match watches until the
// next round's countdown, then takes over a bot's seat (if any; a hello with spectate: true only
// ever watches).
//
// Time: the host's time is the match's simulation time, step * DT, in ms when sent: tick 0 is
// the moment start() was called. If the host falls more than MAX_STEPS behind (a frozen tab), it
// drops the missed time instead of racing through it, and counts the dropped ms in `dropped`,
// which every snapshot and pong carries so players can keep their clocks right.
import { C, createMatch, step, setSeatKind, snapshot, makeRules } from '../sim/index.js';
import { PROTOCOL, checkFromClient, welcome, refuse, lobbyMsg, startMsg, snapMsg, evMsg, pong, bye } from './protocol.js';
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

export class HostSession extends Emitter {
  /**
   * @param {Object} o
   * @param {() => number} o.clock   the current time in ms (the game's clock, or a test's)
   * @param {number} [o.seats=4]     2 to 4
   * @param {number} [o.seed=1]
   * @param {Object} [o.rules]       overrides of DEFAULT_RULES (src/sim/constants.js)
   * @param {boolean} [o.botsFill=true] bots take the seats nobody has when the match starts
   */
  constructor({ clock, seats = 4, seed = 1, rules = null, botsFill = true }) {
    super();
    this.clock = clock;
    this.seed = seed >>> 0;
    this.rules = makeRules(rules);
    this.botsFill = !!botsFill;
    /** Seats: { kind: 'open' | 'human' | 'bot', peer } */
    this.seats = Array.from({ length: Math.max(C.MIN_SEATS, Math.min(C.MAX_SEATS, seats | 0)) }, () => ({ kind: 'open', peer: null }));
    /** @type {Map<Object, Object>} connection -> peer { conn, seat, name, spectate, helloed, ack, ackTick, lastSeq, tokens, tokenT } */
    this.peers = new Map();
    this.state = null;
    this.started = false;
    this._zero = clock();
    /** Ms of host time dropped after falling far behind (see the top of this file). */
    this.dropped = 0;
    this._queue = [];   // commands for the next step
    this._owners = [];  // the peer each queued command came from
    this._spareQueue = [];
    this._spareOwners = [];
    this.stats = { steps: 0, snaps: 0, bad: 0, refusedCmds: 0 };
  }

  /** The host's time in ms: the match's simulation time (see the top of this file). */
  hostTime() {
    return this.clock() - this._zero - this.dropped;
  }

  /** Takes over a new connection from a transport. The player must send 'hello' next. */
  accept(conn) {
    const peer = { conn, seat: -1, name: '', spectate: false, helloed: false, ack: 0, ackTick: -1, lastSeq: 0,
      tokens: CMD_BURST, tokenT: this.clock() };
    this.peers.set(conn, peer);
    conn.onmessage = (m) => this._onMessage(peer, m);
    conn.onclose = () => this._onClose(peer);
  }

  /** What the lobby shows: who sits where, and the settings. */
  lobby() {
    return {
      seats: this.seats.map((s) => ({ kind: s.kind, name: s.peer ? s.peer.name : '' })),
      botsFill: this.botsFill,
      started: this.started,
    };
  }

  /** Before the start: whether bots fill the empty seats. */
  setBotsFill(on) {
    if (this.started) return;
    this.botsFill = !!on;
    this._lobbyChanged();
  }

  /** One message from a player, checked first. Bad messages are counted and dropped. */
  _onMessage(peer, raw) {
    if (!this.peers.has(peer.conn)) return;
    const m = checkFromClient(raw);
    if (!m) { this.stats.bad++; return; }
    switch (m.t) {
      case 'hello': this._hello(peer, m); break;
      case 'cmd': this._command(peer, m); break;
      case 'ping': peer.conn.sendFast(pong(m.c, this.hostTime(), this.dropped)); break;
      case 'bye': this._drop(peer); break;
      default: break;
    }
  }

  /** A player says hello: version check, a seat (or a place to watch from), the welcome. */
  _hello(peer, m) {
    if (peer.helloed) return;
    if (m.v !== PROTOCOL) { this._turnAway(peer, 'version'); return; }
    if (this.peers.size > MAX_PEERS) { this._turnAway(peer, 'full'); return; }
    peer.name = m.name;
    peer.spectate = m.spectate;
    if (!m.spectate && !this.started) {
      const seat = this.seats.findIndex((s) => s.kind === 'open');
      if (seat < 0) { this._turnAway(peer, 'full'); return; }
      this.seats[seat] = { kind: 'human', peer };
      peer.seat = seat;
    }
    peer.helloed = true;
    peer.conn.send(welcome({ you: peer.seat, lobby: this.lobby(), rules: this.rules, started: this.started }));
    this._lobbyChanged();
    if (this.started) peer.conn.sendFast(snapMsg(this.state.tick, 0, -1, this.dropped, snapshot(this.state)));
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
    this._queue.push(cmd);
    this._owners.push(peer);
  }

  /** A player says bye. */
  _drop(peer) {
    if (!this.peers.has(peer.conn)) return;
    peer.conn.close();
    this._onClose(peer);
  }

  /** A player's connection is gone: a bot takes the seat at once (mid-match), or it opens up. */
  _onClose(peer) {
    if (!this.peers.delete(peer.conn)) return;
    const seat = peer.seat;
    if (seat >= 0 && this.seats[seat] && this.seats[seat].peer === peer) {
      if (this.started) {
        setSeatKind(this.state, seat, 'bot');
        this.seats[seat] = { kind: 'bot', peer: null };
      } else {
        this.seats[seat] = { kind: 'open', peer: null };
      }
    }
    this._lobbyChanged();
  }

  /** Tells everyone (each with their own seat) and anyone listening here that the lobby changed. */
  _lobbyChanged() {
    const lobby = this.lobby();
    for (const p of this.peers.values()) if (p.helloed) p.conn.send(lobbyMsg(lobby, p.seat));
    this.emit('lobby', lobby);
  }

  /**
   * Starts the match. Open seats become bots if botsFill is on; otherwise they are removed (and
   * the players re-seated in order). Needs at least two seats. Returns false if it cannot start.
   */
  start() {
    if (this.started) return false;
    if (!this.botsFill) {
      const kept = this.seats.filter((s) => s.kind !== 'open');
      if (kept.length < C.MIN_SEATS) return false;
      this.seats = kept;
      this.seats.forEach((s, i) => { if (s.peer) s.peer.seat = i; });
    } else {
      for (const s of this.seats) if (s.kind === 'open') s.kind = 'bot';
    }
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

  /** Creates the match, resets the clock to its tick 0 and tells everyone. */
  _newMatch(seed) {
    this.state = createMatch({ seed, seats: this.seats.map((s) => ({ kind: s.kind === 'human' ? 'human' : 'bot' })), rules: this.rules });
    this._zero = this.clock();
    this.dropped = 0;
    this._queue.length = 0;
    this._owners.length = 0;
    for (const p of this.peers.values()) {
      if (!p.helloed) continue;
      p.ack = p.lastSeq;
      p.ackTick = -1;
      p.conn.send(startMsg({ you: p.seat, rules: this.rules, seats: this.seats.length }));
    }
    this._lobbyChanged();
    this._sendSnaps();
  }

  /** Runs the steps that are due by now (at most MAX_STEPS; any more time is dropped). */
  update() {
    if (!this.started) return;
    const due = Math.floor(this.hostTime() / TICK_MS);
    let n = 0;
    while (this.state.tick < due && n < MAX_STEPS) { this._tick(); n++; }
    if (this.state.tick < due) this.dropped += (due - this.state.tick) * TICK_MS;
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

  /** At a round's countdown, players who joined mid-match take over bot seats. */
  _seatWaiting() {
    let changed = false;
    for (const p of this.peers.values()) {
      if (!p.helloed || p.seat >= 0 || p.spectate) continue;
      const seat = this.seats.findIndex((s) => s.kind === 'bot');
      if (seat < 0) break;
      setSeatKind(this.state, seat, 'human');
      this.seats[seat] = { kind: 'human', peer: p };
      p.seat = seat;
      p.ack = p.lastSeq;
      changed = true;
    }
    if (changed) this._lobbyChanged();
  }

  /** A snapshot to every player, on the fast lane. */
  _sendSnaps() {
    const s = snapshot(this.state);
    this.stats.snaps++;
    for (const p of this.peers.values()) {
      if (p.helloed) p.conn.sendFast(snapMsg(this.state.tick, p.ack, p.ackTick, this.dropped, s));
    }
  }

  /** Ends the session: everyone is told and disconnected. */
  close() {
    for (const p of [...this.peers.values()]) {
      p.conn.send(bye());
      p.conn.close();
    }
    this.peers.clear();
  }
}
