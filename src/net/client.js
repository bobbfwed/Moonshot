// The client session: one player's side of a match. It sends commands to the host and keeps the
// view state the screen draws, built from the host's snapshots:
//   - Rocks follow exact gravity, so the newest snapshot's rocks are carried forward to the
//     estimated host time now (advanceRocks) and drawn there. When a newer snapshot disagrees,
//     the difference is blended out over about 100 ms instead of snapping.
//   - Other players are drawn about 100 ms in the past, interpolated between the two snapshots
//     around that moment (or walked on toward their target if no snapshot is that new yet).
//   - Your own player is predicted: commands move it at once on your screen, replayed on top of
//     the host's latest word at the times the host will apply them. Small differences are pulled
//     out gently; more than 0.5 units snaps.
//   - Your own throw leaves your hand at once as a provisional rock. When the host's rock with the
//     same command number appears, the provisional one is dropped and the host's rock is drawn
//     from where the provisional one was, blending onto its true path.
// The host's clock is estimated from ping/pong (the samples with the shortest round trips win).
// Nothing here touches the page, the clock or timers: time comes from the `clock` passed in.
//
//   const client = new ClientSession(conn, { clock, name, spectate, token })
//   client.update()                       call every frame, before drawing client.view
//   client.walk(target) / client.stop() / client.aim(dir) / client.cancelAim()
//   client.throwRock(dir, power)          returns the command number, or 0 if it cannot throw
//   client.view                           what to draw (see createView in src/sim/snapshot.js,
//                                         plus mySeat, time, phaseLeft, roundLeft, rules, ...)
//   client.seat, client.rtt, client.status ('joining'|'lobby'|'playing'|'refused'|'closed')
//   client.lobby                          the lobby (seats, cfg, can, why, ...; see protocol.js)
//   client.owner                          true for the host's own player (the room's owner)
//   client.chatLines                      the last chat lines, oldest first
//   client.hostAway                       the host's page is hidden
//   client.drainFx()                      the host's events since the last call
//   client.setReady(on) / setColor(c) / chat(text)            lobby and chat
//   client.setTeam(i, v)                  a seat's team (the owner any; a guest his own, not ready)
//   client.setCfg({...}) / setSeat(i, kind) / setLevel(i, v) / evenTeams() / kick(i) / start() /
//   toLobby()                             the owner only
//   client.on('welcome' | 'refused' | 'lobby' | 'start' | 'ended' | 'fx' | 'chat' | 'nope' |
//             'away' | 'closed', fn)
//     'ended'   the match is over and everyone is back in the lobby
//     'closed'  {why: 'host' (the room closed) | 'kicked' | 'lost' (the connection dropped)}
import {
  C, R0, createView, applySnapshot, advanceRock, advanceRocks, walkToward, tangentInto, P_FIELDS, PF, SEQ_MOD, S_FIELDS,
  PHASE_CODES, makeRules, worldOfRules, handRadius, makeWalker, walkerFrom, walkBetween, setWalkTarget, stopWalk, modeOf,
} from '../sim/index.js';
import { checkFromHost, hello, cmdMsg, ping, bye } from './protocol.js';
import { cleanChatText, CHAT_KEEP } from './chat.js';
import { Emitter } from './emitter.js';

/** Tuning for lag handling (times in seconds unless named ms). */
export const NET = Object.freeze({
  INTERP: 0.1,            // other players are drawn this far in the past
  EXTRAP_MAX: 0.5,        // ...and walked on at most this far past the newest snapshot
  ROCK_BLEND: 0.035,      // a rock's correction fades with this time constant (gone in ~100 ms)
  HANDOFF_BLEND: 0.09,    // a provisional rock's hand-over to the host's fades with this one
  PLAYER_BLEND: 0.035,    // another player's correction
  LOCAL_BLEND: 0.12,      // your own player's correction (gentle)
  HARD_SNAP: 0.5,         // your own player snaps when off by more than this (units)
  MAX_BLEND: 3,           // larger corrections than this (units) snap
  PING_FAST_MS: 100,      // ping this often at first...
  PING_FAST_COUNT: 12,
  PING_MS: 400,           // ...then this often
  OFFSET_SAMPLES: 32,     // ping results kept
  OFFSET_BEST: 4,         // the clock estimate averages this many of the shortest round trips
  OFFSET_SNAP_MS: 150,    // the clock estimate jumps (rather than slews) when this far off
  SNAP_KEEP: 24,          // snapshots kept for interpolation
  PROV_SLOTS: 4,          // provisional rocks at once
  PROV_TIMEOUT: 2,        // a provisional rock the host never confirms goes after this long (+ rtt)
  AIM_SEND_MS: 100,       // aim direction updates to the host at most this often
  MAX_PENDING: 64,
});

const tmpA = [0, 0, 0], tmpB = [0, 0, 0];

/** Copies a 3-vector into another. */
const copy3 = (dst, src) => { dst[0] = src[0]; dst[1] = src[1]; dst[2] = src[2]; return dst; };
/** Normalised copy of a 3-vector (for commands). */
const unit = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };

export class ClientSession extends Emitter {
  /**
   * @param {Object} conn a connection to the host, from a transport
   * @param {Object} o
   * @param {() => number} o.clock  the current time in ms
   * @param {string} [o.name]
   * @param {boolean} [o.spectate]  only watch, never take a seat
   * @param {string} [o.token]      this browser's identity: coming back with it gets your seat back
   */
  constructor(conn, { clock, name = '', spectate = false, token = '' } = {}) {
    super();
    this.conn = conn;
    this.clock = clock;
    this.status = 'joining';
    this.why = '';
    this.seat = -1;
    this.rules = makeRules(null);
    this.lobby = null;
    this.owner = false;
    this.hostAway = false;
    this.chatLines = [];
    this.fx = [];
    /** Round trip to the host in ms (smoothed), and the clock offset in ms (host = local + offset). */
    this.rtt = 0;
    this.offset = 0;
    this.view = createView();
    Object.assign(this.view, { mySeat: -1, time: 0, phaseLeft: 0, roundLeft: 0, rules: this.rules, ready: false, handoffs: [], rtt: 0 });
    this._inbox = [];
    this._seq = 0;
    this._pending = [];       // commands the host has not applied yet: { seq, type, target, dir, hSend }
    this._aimDir = null;      // your current aim, while you aim
    this._aimSentAt = -1e9;
    this._aimDirty = false;
    this._pingN = 0;
    this._nextPing = 0;
    this._last = null;
    this._resetMatch();
    conn.onmessage = (m) => this._onMessage(m);
    // Handled in turn with the messages already in, so a 'bye' that came just before the link
    // closed is read first (and says why).
    conn.onclose = () => this._inbox.push({ t: '~closed' });
    conn.send(hello({ name, spectate, token }));
  }

  /** Forgets everything about the current match (a new one is starting). */
  _resetMatch() {
    this._snaps = [];          // { tick, t, s } oldest first
    this._base = createView(); // the newest snapshot, as the host said it
    this._model = createView(); // rocks carried forward from it
    this._modelT = 0;
    this._have = false;
    this._samples = [];        // clock samples { rtt, off } (off is normalised by the host's dropped time)
    this._offEst = null;
    this._z = 0;
    this._delta = -1;          // estimated delay (s) from sending a command to the host applying it
    this._lastH = -Infinity;
    this._prov = [];
    this._rockErr = [];
    this._rockTau = [];
    this._pErr = [];           // per seat [x, y, z] correction on the unit sphere
    this._pending.length = 0;
    this._baseAck = 0;
    this.view.ready = false;
  }

  // ---- Messages --------------------------------------------------------------------------

  /** Messages are checked on arrival; pongs are used at once (their timing matters), the rest wait for update(). */
  _onMessage(raw) {
    const m = checkFromHost(raw);
    if (!m) return;
    if (m.t === 'pong') { this._pong(m); return; }
    this._inbox.push(m);
  }

  /** A ping's answer: one clock sample. */
  _pong(m) {
    const now = this.clock();
    const rtt = Math.max(0, now - m.c);
    this.rtt = this.rtt ? this.rtt * 0.8 + rtt * 0.2 : rtt;
    this._z = Math.max(this._z, m.z);
    this._samples.push({ rtt, off: m.h + rtt / 2 - now + m.z });
    if (this._samples.length > NET.OFFSET_SAMPLES) this._samples.shift();
    const best = this._samples.slice().sort((a, b) => a.rtt - b.rtt).slice(0, NET.OFFSET_BEST);
    this._offEst = best.reduce((a, s) => a + s.off, 0) / best.length;
  }

  /** Handles one queued message from the host. */
  _handle(m) {
    switch (m.t) {
      case 'welcome':
        if (!m.ok) {
          this.status = 'refused'; this.why = m.why;
          this.emit('refused', { why: m.why });
          return;
        }
        this._setSeat(m.you);
        this.lobby = m.lobby;
        this.owner = m.owner;
        this.hostAway = m.away;
        this.chatLines = [];
        for (const l of m.chat) this._addLine(l);
        this._setRules(m.rules);
        this.status = m.started ? 'playing' : 'lobby';
        this.emit('welcome', m);
        break;
      case 'lobby': {
        const { t, you, owner, ...lobby } = m;
        this.lobby = lobby;
        this.owner = owner;
        this._setSeat(you);
        if (!lobby.started && this.status === 'playing') {
          // The match is over (or the host ended it): back in the lobby.
          this.status = 'lobby';
          this._resetMatch();
          this.emit('ended', {});
        }
        this.emit('lobby', this.lobby);
        break;
      }
      case 'chat': {
        const line = this._addLine(m.line);
        if (line) this.emit('chat', line);
        break;
      }
      case 'nope': this.emit('nope', { why: m.why }); break;
      case 'away':
        this.hostAway = m.on;
        this.emit('away', { on: m.on });
        break;
      case '~closed':
        if (this.status === 'closed' || this.status === 'refused') break;
        this.status = 'closed';
        this.emit('closed', { why: 'lost' });
        break;
      case 'start':
        this._resetMatch();
        this._setSeat(m.you);
        this._setRules(m.rules);
        this.status = 'playing';
        this.emit('start', m);
        break;
      case 'snap': this._snap(m); break;
      case 'ev':
        for (const e of m.e) this.fx.push(e);
        if (m.e.length) this.emit('fx', m.e);
        break;
      case 'bye':
        if (this.status === 'closed') break;
        this.status = 'closed';
        this.emit('closed', { why: m.why === 'kicked' ? 'kicked' : 'host' });
        break;
      default: break;
    }
  }

  /** Keeps a chat line (its text cleaned again here: it comes from another browser). */
  _addLine(l) {
    const text = cleanChatText(l.text);
    if (!text || this.chatLines.some((x) => x.id === l.id)) return null;
    const line = { ...l, text };
    this.chatLines.push(line);
    if (this.chatLines.length > CHAT_KEEP) this.chatLines.splice(0, this.chatLines.length - CHAT_KEEP);
    return line;
  }

  _setRules(r) { this.rules = r; this.view.rules = r; }

  // ---- Lobby and chat -------------------------------------------------------------------------

  /** Sends a lobby or chat request (only while connected and welcomed). */
  _req(m) {
    if (!this.conn.open || (this.status !== 'lobby' && this.status !== 'playing')) return false;
    this.conn.send(m);
    return true;
  }

  /** Your ready mark. */
  setReady(on) { return this._req({ t: 'ready', on: !!on }); }
  /** Your colour (0..7). The host refuses a colour another seat uses ('nope'). */
  setColor(c) { return this._req({ t: 'color', c }); }
  /** A chat line: 'sent', 'empty' (nothing left after cleaning) or 'closed'. */
  chat(text) {
    const clean = cleanChatText(text);
    if (!clean) return 'empty';
    return this._req({ t: 'chat', text: clean }) ? 'sent' : 'closed';
  }
  /** The owner only: settings { seats, roundWins, roundTime, botsFill } (any of them). */
  setCfg(cfg) { return this._req({ t: 'cfg', ...cfg }); }
  /** The owner only: a computer player on seat i ('bot'), or none ('open'). */
  setSeat(i, kind) { return this._req({ t: 'seat', i, kind }); }
  /** The owner only: removes the person on seat i. */
  kick(i) { return this._req({ t: 'kick', i }); }
  /** Seat i's team (0 or 1): the owner any seat; a guest only his own, while not ready. */
  setTeam(i, v) { return this._req({ t: 'team', i, v }); }
  /** The owner only: how strong seat i's computer player is ('easy' | 'normal' | 'hard'). */
  setLevel(i, v) { return this._req({ t: 'level', i, v }); }
  /** The owner only: balances the teams. */
  evenTeams() { return this._req({ t: 'even' }); }
  /** The owner only: starts the match (when allowed). */
  start() { return this._req({ t: 'start' }); }
  /** The owner only: ends the match, everyone back to the lobby. */
  toLobby() { return this._req({ t: 'toLobby' }); }

  /** Our seat changed (joined, or took over a bot at a new round). */
  _setSeat(s) {
    if (s === this.seat) return;
    this.seat = s;
    this.view.mySeat = s;
    this._pending.length = 0;
    this._prov.length = 0;
    this._aimDir = null;
  }

  // ---- Time --------------------------------------------------------------------------------

  /** Estimated host time in seconds at local time `now` (ms). */
  hostTime(now = this.clock()) {
    return (now + this.offset) / 1000;
  }

  /** Moves the clock offset toward its estimate (slewing, or jumping when far off). */
  _trackOffset(dtMs) {
    if (this._offEst === null) return;
    const target = this._offEst - this._z;
    const d = target - this.offset;
    if (!this._offSet || Math.abs(d) > NET.OFFSET_SNAP_MS) { this.offset = target; this._offSet = true; }
    else this.offset += d * Math.min(1, dtMs / 500);
  }

  // ---- Commands -----------------------------------------------------------------------------

  /** Sends a command and remembers it for prediction. Returns its number, or 0. */
  _command(c) {
    if (this.seat < 0 || this.status !== 'playing' || !this.conn.open) return 0;
    const seq = ++this._seq;
    this.conn.send(cmdMsg(seq, this.seat, c));
    c.seq = seq;
    c.hSend = this.hostTime();
    this._pending.push(c);
    if (this._pending.length > NET.MAX_PENDING) this._pending.shift();
    return seq;
  }

  /** Walk to a point on the surface (unit vector). */
  walk(target) {
    this._aimDir = null;
    return this._command({ type: 'walk', target: unit(target) });
  }

  /** Stop walking and aiming. */
  stop() {
    this._aimDir = null;
    return this._command({ type: 'stop' });
  }

  /** Aim this way (a horizontal direction). Others see you aim; sent at most every AIM_SEND_MS. */
  aim(dir) {
    const first = this._aimDir === null;
    this._aimDir = unit(dir);
    this._aimDirty = true;
    const now = this.clock();
    if (first || now - this._aimSentAt >= NET.AIM_SEND_MS) this._sendAim(now);
  }

  _sendAim(now) {
    this._aimSentAt = now;
    this._aimDirty = false;
    this._command({ type: 'aim', dir: this._aimDir.slice() });
  }

  /** Stop aiming without throwing. */
  cancelAim() {
    if (this._aimDir === null) return;
    this.stop();
  }

  /**
   * Throws a rock: sends the command and launches a provisional rock at once. Returns the
   * command number, or 0 if you hold no rock (as far as this client knows) or cannot act.
   */
  throwRock(dir, power) {
    const me = this.view.players[this.seat];
    if (!me || !me.alive || me.carried <= 0 || this.view.phase !== 'play') return 0;
    const p = Math.max(C.MIN_THROW_SPEED, Math.min(C.MAX_THROW_SPEED, power));
    const d = unit(dir);
    this._aimDir = null;
    const seq = this._command({ type: 'throw', dir: d, power: p });
    if (!seq) return 0;
    // The provisional rock, from where you stand on your screen.
    const u = me.u;
    const dn = d[0] * u[0] + d[1] * u[1] + d[2] * u[2];
    const w = unit([d[0] - u[0] * dn, d[1] - u[1] * dn, d[2] - u[2] * dn]);
    const used = new Set(this._prov.map((q) => q.slot));
    let slot = 0;
    while (used.has(slot) && slot < NET.PROV_SLOTS) slot++;
    if (slot >= NET.PROV_SLOTS) { this._prov.shift(); slot = this._prov.length ? this._prov[0].slot : 0; }
    const hr = handRadius(worldOfRules(this.rules), u);
    this._prov.push({ seq, slot, mode: 'flying', born: this.view.time, p: [u[0] * hr, u[1] * hr, u[2] * hr], v: [w[0] * p, w[1] * p, w[2] * p], meteor: false });
    return seq;
  }

  /** Leaves the match. */
  close() {
    if (this.conn.open) { this.conn.send(bye()); this.conn.close(); }
    this.status = 'closed';
  }

  /**
   * The host's events since the last call. The list returned is reused by the call after next,
   * so use it at once (this keeps the frame loop from making a new array every frame).
   */
  drainFx() {
    const out = this.fx;
    const spare = this._fxSpare || [];
    spare.length = 0;
    this.fx = spare;
    this._fxSpare = out;
    return out;
  }

  // ---- Snapshots ----------------------------------------------------------------------------

  /** A snapshot arrives: kept for interpolation; if it is the newest, it becomes the new base. */
  _snap(m) {
    const t = m.k * C.DT;
    const list = this._snaps;
    let i = list.length;
    while (i > 0 && list[i - 1].tick > m.k) i--;
    if (i > 0 && list[i - 1].tick === m.k) return;
    list.splice(i, 0, { tick: m.k, t, s: m.s });
    if (list.length > NET.SNAP_KEEP) list.shift();
    this._fresh = true; // the interpolation buffer changed
    if (this._have && m.k <= this._base.tick) return;
    this._z = Math.max(this._z, m.z);
    applySnapshot(this._base, m.s);
    this._baseSnap = m.s;
    this._newBase = true;
    // Commands the host has applied (or refused) are no longer predicted. The one it applied last
    // tells how long commands take to reach it.
    if (m.a > this._baseAck) {
      for (const c of this._pending) {
        if (c.seq === m.a && m.at >= 0) {
          const d = m.at * C.DT - c.hSend;
          if (d > -0.05 && d < 1.5) this._delta = this._delta < 0 ? d : this._delta * 0.75 + d * 0.25;
        }
      }
      this._baseAck = m.a;
    }
    while (this._pending.length && this._pending[0].seq <= m.a) this._pending.shift();
    if (!this._have) {
      // Until a pong arrives, assume the snapshot is fresh.
      if (this._offEst === null) { this.offset = t * 1000 - this.clock(); this._offSet = false; }
      this._have = true;
    }
  }

  // ---- Every frame --------------------------------------------------------------------------

  /**
   * Processes what has arrived and brings the view up to now. Call every frame.
   * The view is first brought to the present with what was known before (so it moves on
   * smoothly), then, if a snapshot came in, rebuilt from it: the difference between the two is
   * kept as a correction that fades over the next frames instead of showing as a jump.
   */
  update() {
    const now = this.clock();
    const dtMs = this._last === null ? 0 : Math.max(0, Math.min(250, now - this._last));
    this._last = now;
    const dt = dtMs / 1000;
    this.view.handoffs.length = 0;
    this._fresh = false;
    this._newBase = false;
    if (this.status !== 'closed' && this.status !== 'refused' && this.conn.open && now >= this._nextPing) {
      this.conn.sendFast(ping(now));
      this._pingN++;
      this._nextPing = now + (this._pingN < NET.PING_FAST_COUNT ? NET.PING_FAST_MS : NET.PING_MS);
    }
    this._trackOffset(dtMs);
    this.view.rtt = this.rtt;
    const had = this._have;
    let H = this.hostTime(now);
    if (had) {
      if (H < this._lastH) H = this._lastH;
      this._frame(H, dt, false);
    }
    while (this._inbox.length) this._handle(this._inbox.shift());
    if (!this._have) return;
    if (!had) H = this.hostTime(now);
    if (H < this._lastH) H = this._lastH;
    this._lastH = H;
    if (this._fresh || !had) {
      if (this._newBase || !had) this._rebuildModel(H);
      this._frame(H, 0, had);
    }
    if (this._aimDir && this._aimDirty && now - this._aimSentAt >= NET.AIM_SEND_MS) this._sendAim(now);
  }

  /** The rock model: the newest snapshot's rocks carried forward to host time H. */
  _rebuildModel(H) {
    const model = this._model;
    applySnapshot(model, this._baseSnap);
    advanceRocks(model, H - this._base.t, worldOfRules(this.rules));
    this._modelT = Math.max(H, this._base.t);
  }

  /** Brings the whole view to host time H. `rebase`: new data just arrived (see update()). */
  _frame(H, dt, rebase) {
    this.view.time = H;
    if (!rebase) { advanceRocks(this._model, H - this._modelT, worldOfRules(this.rules)); this._modelT = H; }
    this._updateMatch(H);
    this._updatePlayers(H, dt, rebase);
    this._updateRocks(H, dt, rebase);
  }

  /** Phase, timers and scores from the newest snapshot. */
  _updateMatch(H) {
    const b = this._base, v = this.view;
    v.tick = b.tick; v.t = H; v.phase = b.phase; v.phaseEndTick = b.phaseEndTick; v.round = b.round;
    v.playStartTick = b.playStartTick; v.endReason = b.endReason; v.ready = true; v.sudden = b.sudden;
    v.winners.length = 0; for (const s of b.winners) v.winners.push(s);
    v.matchWinners.length = 0; for (const s of b.matchWinners) v.matchWinners.push(s);
    v.phaseLeft = b.phaseEndTick >= 0 ? Math.max(0, b.phaseEndTick * C.DT - H) : 0;
    const period = modeOf(this.rules).rounds ? this.rules.roundTime : this.rules.matchTime;
    v.roundLeft = b.phase === 'play' ? v.phaseLeft : b.phase === 'countdown' ? period : 0;
  }

  /** Players: the others interpolated in the past, yourself predicted, corrections fading. */
  _updatePlayers(H, dt, rebase) {
    const b = this._base, v = this.view;
    const known = v.players.length;
    while (v.players.length < b.players.length) {
      v.players.push({ seat: v.players.length, kind: 'human', u: [0, 0, 1], facing: [1, 0, 0], target: null, moveDir: null,
        aiming: false, aimPower: 0, lives: 0, carried: 0, wins: 0, hits: 0, place: 0, invuln: 0, alive: true,
        team: -1, score: 0, respawnT: 0, _target: [0, 0, 1], _moveDir: [1, 0, 0], _raw: [0, 0, 1] });
    }
    while (this._pErr.length < b.players.length) this._pErr.push([0, 0, 0]);
    v.players.length = b.players.length;
    const k = Math.exp(-dt / NET.PLAYER_BLEND), kLocal = Math.exp(-dt / NET.LOCAL_BLEND);
    for (let i = 0; i < b.players.length; i++) {
      const src = b.players[i], pl = v.players[i], err = this._pErr[i];
      pl.kind = src.kind; pl.lives = src.lives; pl.carried = src.carried; pl.wins = src.wins; pl.hits = src.hits;
      pl.place = src.place; pl.alive = src.alive; pl.aiming = src.aiming; pl.aimPower = src.aimPower;
      pl.invuln = Math.max(0, src.invuln - Math.max(0, H - b.t));
      pl.team = src.team; pl.score = src.score;
      pl.respawnT = src.respawnT > 0 ? Math.max(0, src.respawnT - Math.max(0, H - b.t)) : 0;
      const local = i === this.seat && src.alive;
      if (local) this._predictLocal(pl, src, H);
      else this._interpolate(pl, i, H - NET.INTERP);
      const raw = pl._raw;
      if (rebase && i < known) {
        // pl.u is where the player is drawn this frame with the old data.
        err[0] = pl.u[0] - raw[0]; err[1] = pl.u[1] - raw[1]; err[2] = pl.u[2] - raw[2];
        const off = Math.hypot(err[0], err[1], err[2]) * worldOfRules(this.rules).radius;
        if (off > (local ? NET.HARD_SNAP : NET.MAX_BLEND)) { err[0] = 0; err[1] = 0; err[2] = 0; }
      } else if (rebase) {
        err[0] = 0; err[1] = 0; err[2] = 0;
      } else {
        const f = local ? kLocal : k;
        err[0] *= f; err[1] *= f; err[2] *= f;
      }
      const x = raw[0] + err[0], y = raw[1] + err[1], z = raw[2] + err[2];
      const l = Math.hypot(x, y, z) || 1;
      pl.u[0] = x / l; pl.u[1] = y / l; pl.u[2] = z / l;
      // Keep facing tangent to where the player is drawn.
      const fd = pl.facing[0] * pl.u[0] + pl.facing[1] * pl.u[1] + pl.facing[2] * pl.u[2];
      const fx = pl.facing[0] - pl.u[0] * fd, fy = pl.facing[1] - pl.u[1] * fd, fz = pl.facing[2] - pl.u[2] * fd;
      const fl = Math.hypot(fx, fy, fz);
      if (fl > 1e-6) { pl.facing[0] = fx / fl; pl.facing[1] = fy / fl; pl.facing[2] = fz / fl; }
    }
  }

  /** Another player (or you, while out): between the two snapshots around time `t`. */
  _interpolate(pl, seat, t) {
    const list = this._snaps;
    let j = list.length - 1;
    while (j > 0 && list[j].t > t) j--;
    const s0 = list[j], s1 = list[j + 1];
    const e0 = s0.s[S_FIELDS.PLAYERS][seat];
    const raw = pl._raw;
    if (!e0) { copy3(raw, pl.u); return; }
    const U = P_FIELDS.U, F = P_FIELDS.F;
    pl._extrap = !(s1 && s1.s[S_FIELDS.PLAYERS][seat] && t >= s0.t);
    if (!pl._extrap) {
      const e1 = s1.s[S_FIELDS.PLAYERS][seat];
      const a = Math.max(0, Math.min(1, (t - s0.t) / (s1.t - s0.t)));
      for (let k = 0; k < 3; k++) {
        raw[k] = e0[U + k] + (e1[U + k] - e0[U + k]) * a;
        pl.facing[k] = e0[F + k] + (e1[F + k] - e0[F + k]) * a;
      }
      const l = Math.hypot(raw[0], raw[1], raw[2]) || 1;
      raw[0] /= l; raw[1] /= l; raw[2] /= l;
      this._setTarget(pl, e1);
    } else {
      raw[0] = e0[U]; raw[1] = e0[U + 1]; raw[2] = e0[U + 2];
      pl.facing[0] = e0[F]; pl.facing[1] = e0[F + 1]; pl.facing[2] = e0[F + 2];
      this._setTarget(pl, e0);
      // Past the newest snapshot: keep walking toward the target, as the host will.
      const ahead = Math.min(NET.EXTRAP_MAX, t - s0.t);
      if (ahead > 0 && pl.target && PHASE_CODES[s0.s[2]] === 'play' && (e0[0] & PF.ALIVE) && !(e0[0] & PF.AIMING)) {
        if (walkToward(raw, pl.target, C.WALK_SPEED * ahead / worldOfRules(this.rules).radius)) pl.target = null;
      }
    }
    pl.moveDir = pl.target && !pl.aiming && pl.alive && this._base.phase === 'play' && tangentInto(raw, pl.target, pl._moveDir) ? pl._moveDir : null;
    if (pl.moveDir) copy3(pl.facing, pl.moveDir);
  }

  /** Copies a snapshot entry's walk target onto a view player. */
  _setTarget(pl, e) {
    if (e[0] & PF.TARGET) {
      const T = P_FIELDS.T;
      pl._target[0] = e[T]; pl._target[1] = e[T + 1]; pl._target[2] = e[T + 2];
      pl.target = pl._target;
    } else pl.target = null;
  }

  /** Estimated delay (s) from sending a command to the host applying it. */
  commandDelay() {
    return this._delta >= 0 ? this._delta : this.rtt / 2000 + C.DT;
  }

  /**
   * Your own player: the host's latest position, with every command it has not applied yet
   * replayed at the time it will apply it, carried forward to the moment a command sent now
   * would take effect.
   */
  _predictLocal(pl, src, H) {
    const b = this._base;
    const delta = this.commandDelay();
    const raw = pl._raw;
    // Walked step by step with the host's own walking code (src/sim/walk.js), from the newest
    // snapshot; the snapshot before it gives the velocity (it matters on ice).
    const W = worldOfRules(this.rules);
    const wk = this._walker || (this._walker = makeWalker());
    const prev = this._snaps.length > 1 ? this._snaps[this._snaps.length - 2] : null;
    const pe = prev && prev.s[S_FIELDS.PLAYERS][this.seat];
    if (pe) { tmpB[0] = pe[P_FIELDS.U]; tmpB[1] = pe[P_FIELDS.U + 1]; tmpB[2] = pe[P_FIELDS.U + 2]; }
    walkerFrom(W, wk, src.u, src.target, src.aiming, pe ? tmpB : null, pe ? b.t - prev.t : 0);
    copy3(wk.facing, src.facing);
    // When may the player move? In play until the time limit, or after the countdown.
    const from = b.phase === 'play' ? -Infinity : b.phase === 'countdown' ? b.phaseEndTick * C.DT : Infinity;
    const until = b.phase === 'play' ? b.phaseEndTick * C.DT : b.phase === 'countdown' ? Infinity : -Infinity;
    let t = b.t;
    for (let i = 0; i <= this._pending.length; i++) {
      const c = this._pending[i];
      const t1 = c ? Math.max(c.hSend + delta, b.t) : H + delta;
      // Walk from t to t1, inside the time the player may move.
      const a = Math.max(t, from), z = Math.min(t1, until);
      if (z > a) walkBetween(W, wk, a, z);
      t = Math.max(t, t1);
      if (!c || t1 < from || t1 > until) continue; // the host will ignore a command out of play
      if (c.type === 'walk') setWalkTarget(W, wk, c.target);
      else if (c.type === 'stop' || c.type === 'throw') { stopWalk(wk); wk.aiming = false; }
      else if (c.type === 'aim') { stopWalk(wk); wk.aiming = true; }
    }
    copy3(raw, wk.u);
    if (wk.target) { copy3(pl._target, wk.target); pl.target = pl._target; } else pl.target = null;
    pl.aiming = wk.aiming || this._aimDir !== null;
    pl.moveDir = wk.moveDir && !pl.aiming ? copy3(pl._moveDir, wk.moveDir) : null;
    copy3(pl.facing, wk.facing);
    if (pl.moveDir) copy3(pl.facing, pl.moveDir);
    else if (this._aimDir) copy3(pl.facing, this._aimDir);
    // Rocks you have thrown that the host has not seen yet are not in your hand any more, and
    // neither is one it has seen but holds back for the throw cooldown (the snapshot says so).
    let throwing = src.queued ? 1 : 0;
    for (const c of this._pending) if (c.type === 'throw') throwing++;
    pl.carried = Math.max(0, src.carried - throwing);
  }

  /** Rocks: the model plus fading corrections, then your provisional rocks in the spare slots. */
  _updateRocks(H, dt, rebase) {
    const model = this._model, v = this.view;
    const n = model.rocks.length, total = n + NET.PROV_SLOTS;
    const known = v.rocks.length === total;
    while (v.rocks.length < total) {
      v.rocks.push({ id: v.rocks.length, mode: 'none', p: [0, 0, 0], v: [0, 0, 0], owner: -1, holder: -1, seq: 0, meteor: false,
        mp: null, timer: 0, releaseT: -99, prov: false, _mp: [0, 0, 1] });
    }
    v.rocks.length = total;
    while (this._rockErr.length < n) { this._rockErr.push([0, 0, 0]); this._rockTau.push(NET.ROCK_BLEND); }
    // Provisional rocks fly on (before a rebase, so a hand-over starts from where one is drawn).
    if (!rebase) for (const q of this._prov) advanceRock(q, dt, worldOfRules(this.rules), H - dt);
    for (let k = 0; k < n; k++) {
      const src = model.rocks[k], rk = v.rocks[k], err = this._rockErr[k];
      if (src.mode === 'flying') {
        if (rebase) {
          // Same flight as drawn a moment ago: keep drawing it there and fade the difference.
          let set = known && rk.mode === 'flying' && !rk.prov && rk.owner === src.owner && rk.seq === src.seq && rk.meteor === src.meteor;
          if (set) { err[0] = rk.p[0] - src.p[0]; err[1] = rk.p[1] - src.p[1]; err[2] = rk.p[2] - src.p[2]; this._rockTau[k] = Math.max(this._rockTau[k], NET.ROCK_BLEND); }
          // Your provisional rock has become this one: start it from where the provisional is.
          if (!set && !src.meteor && this.seat >= 0 && src.owner === this.seat) {
            const qi = this._prov.findIndex((q) => q.seq % SEQ_MOD === src.seq);
            if (qi >= 0) {
              const q = this._prov[qi];
              err[0] = q.p[0] - src.p[0]; err[1] = q.p[1] - src.p[1]; err[2] = q.p[2] - src.p[2];
              this._rockTau[k] = NET.HANDOFF_BLEND;
              v.handoffs.push(n + q.slot, k);
              this._prov.splice(qi, 1);
              set = true;
            }
          }
          if (!set || Math.hypot(err[0], err[1], err[2]) > NET.MAX_BLEND) { err[0] = 0; err[1] = 0; err[2] = 0; this._rockTau[k] = NET.ROCK_BLEND; }
        } else {
          const f = Math.exp(-dt / this._rockTau[k]);
          err[0] *= f; err[1] *= f; err[2] *= f;
          if (Math.abs(err[0]) + Math.abs(err[1]) + Math.abs(err[2]) < 1e-4) this._rockTau[k] = NET.ROCK_BLEND;
        }
        rk.p[0] = src.p[0] + err[0]; rk.p[1] = src.p[1] + err[1]; rk.p[2] = src.p[2] + err[2];
      } else {
        err[0] = 0; err[1] = 0; err[2] = 0;
        if (src.mode === 'held') {
          const h = v.players[src.holder];
          if (h) { rk.p[0] = h.u[0] * R0; rk.p[1] = h.u[1] * R0; rk.p[2] = h.u[2] * R0; }
        } else copy3(rk.p, src.p);
      }
      rk.mode = src.mode; rk.owner = src.owner; rk.holder = src.holder; rk.seq = src.seq; rk.meteor = src.meteor;
      rk.timer = src.timer; rk.releaseT = src.releaseT; rk.prov = false;
      if (src.mp) { copy3(rk._mp, src.mp); rk.mp = rk._mp; } else rk.mp = null;
      copy3(rk.v, src.v);
    }
    // Provisional rocks the host has answered without a matching rock in the air (refused, or
    // already down) go, and so do any it never answers. The newest one stays while the host holds
    // that throw back for the cooldown (it is thrown a moment later).
    const mine = this.seat >= 0 ? this._base.players[this.seat] : null;
    let held = -1;
    if (mine && mine.queued) for (const q of this._prov) if (q.seq <= this._baseAck && q.seq > held) held = q.seq;
    for (let i = this._prov.length - 1; i >= 0; i--) {
      const q = this._prov[i];
      if ((q.seq <= this._baseAck && q.seq !== held) || H - q.born > NET.PROV_TIMEOUT + this.rtt / 1000) this._prov.splice(i, 1);
    }
    for (let s = 0; s < NET.PROV_SLOTS; s++) v.rocks[n + s].mode = 'none';
    for (const q of this._prov) {
      const rk = v.rocks[n + q.slot];
      rk.mode = q.mode === 'gone' ? 'none' : q.mode;
      copy3(rk.p, q.p); copy3(rk.v, q.v);
      rk.owner = this.seat; rk.seq = q.seq; rk.meteor = false; rk.prov = true; rk.releaseT = q.born; rk.mp = null; rk.holder = -1;
    }
  }
}
