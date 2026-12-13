// Transports carry messages between the host's browser and the other players' browsers.
// Every transport produces the same kind of connection object:
//   conn.send(obj)       send a JSON-safe object to the other side: reliable and in order
//   conn.sendFast(obj)   the same over the fast lane: it may be late, out of order or lost, and
//                        is used for messages that a newer one soon replaces (snapshots, pings).
//                        A transport with no fast lane sends it like send().
//   conn.close()
//   conn.onmessage = fn  called with each object received (from either lane)
//   conn.onclose = fn    called once when the link is lost
//   conn.open            false once closed
//   conn.fast            true while a fast lane is open (sendFast uses it)
// A host is handed one connection per player who joins (host.accept(conn)); a player gets one
// connection to the host (new ClientSession(conn, ...)). A player joining is a new connection,
// a player leaving is its onclose, and a failure to connect is the transport's own error (a
// rejected promise with a JoinError) before any connection exists.
//
// Transports:
//   memoryPair()                  two linked connections in one page, delivering at once (tests)
//   memoryLink(...)               a pretend network in one page with delay, jitter and loss,
//                                 driven by an injected clock and scheduler (solo play, tests)
//   hostLocal() / joinLocal()     browser tabs on one computer, via BroadcastChannel (checks)
//   hostOnline() / joinOnline()   over the internet, browser to browser (WebRTC via PeerJS)
// The last two wrap every connection in a heartbeat (src/net/heartbeat.js), so a peer that
// vanishes without a word is noticed within ten seconds.
//
// A message too big for one go is cut into parts here and put back together on the other side,
// so a session never has to think about sizes. The fast lane never cuts: a message too big for
// it goes over the reliable lane instead, since a lost part would lose the whole.
//
// The fast lane online: PeerJS gives one reliable, ordered data channel per connection. A joiner
// opens a second PeerJS connection to the host, labelled as the fast lane of the first (both carry
// the same random pair id in their metadata), and its data channel is made unordered with no
// retransmissions. Until it is open, and if it never opens or breaks, sendFast() goes over the
// reliable lane, so nothing depends on it.
//
// Ported from "No Receipt No Mercy" src/net/transports.js: utf8Length, splitMessage,
// createJoiner, makeConn, memoryPair, hostLocal/joinLocal, hostOnline/joinOnline, the ICE servers
// and relay handling are kept as close to the original as possible so fixes can be carried
// across. From "Factory Spaghetti" src/net/peer.ts: the join error kinds and texts, the closing
// with flush, the host's broker reconnection and its timeout. The fast lane (sendFast) and
// memoryLink are new here.
import { RELAY } from './relay.js';
import { heartbeat } from './heartbeat.js';

/** The biggest single message, in bytes of JSON, sent in one piece; anything bigger is cut up. */
export const MAX_MESSAGE = 48 * 1024;
/**
 * The same for the internet link. PeerJS refuses (and reports as an error, which drops the
 * player) any message of 16,300 bytes or more on its JSON channel, so stay well under that.
 */
export const PEER_MAX_MESSAGE = 15 * 1024;
/** The type of the envelope a part travels in. Sessions never see it. */
const PART = '~part';

/** Bytes a string takes as UTF-8, which is what goes down the wire. */
export function utf8Length(str) {
  let n = str.length;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) n += 1;
    else if (c >= 0xd800 && c <= 0xdbff) { i++; n += 2; } // a pair of halves: 4 bytes for 2 chars
    else n += 2;
  }
  return n;
}

/**
 * Cuts a message into parts that each fit in `max` bytes of JSON.
 * @param {string} text the message as JSON
 * @param {number} id tells this message's parts from another's
 * @returns {Array<{t: string, id: number, i: number, n: number, d: string}>}
 */
export function splitMessage(text, id, max = MAX_MESSAGE) {
  const room = max - 80; // the envelope around each piece
  const pieces = [];
  let pos = 0;
  while (pos < text.length) {
    let len = Math.min(room, text.length - pos);
    // Quotes and backslashes grow when the piece is written as a JSON string, and so do
    // letters outside plain ASCII; shrink the piece until it really fits.
    while (len > 16 && utf8Length(JSON.stringify(text.slice(pos, pos + len))) > room) len = Math.floor(len * 0.8);
    pieces.push(text.slice(pos, pos + len));
    pos += len;
  }
  return pieces.map((d, i) => ({ t: PART, id, i, n: pieces.length, d }));
}

/**
 * Puts parts back together. `take(msg)` returns the message itself if it is not a part, the
 * whole message once its last part has arrived, and undefined while parts are still missing.
 */
export function createJoiner() {
  const open = new Map(); // id -> { n, got, parts }
  return {
    take(msg) {
      if (!msg || msg.t !== PART) return msg;
      const { id, i, n, d } = msg;
      if (!(n > 0) || !(i >= 0 && i < n) || typeof d !== 'string') return undefined;
      let job = open.get(id);
      if (!job) {
        job = { n, got: 0, parts: new Array(n) };
        open.set(id, job);
        // A message whose other parts never come (a link that dropped half way) is forgotten.
        if (open.size > 8) open.delete(open.keys().next().value);
      }
      if (job.parts[i] === undefined) { job.parts[i] = d; job.got++; }
      if (job.got < job.n) return undefined;
      open.delete(id);
      try { return JSON.parse(job.parts.join('')); } catch { return undefined; }
    },
  };
}

/**
 * A connection that queues incoming messages until someone is listening, and cuts big messages
 * into parts.
 * @param {(obj: Object, text: string) => void} sendFn sends one message; `text` is its JSON
 * @param {number} [max] the biggest message, in bytes of JSON, to send in one piece
 * @param {(obj: Object, text: string) => void} [fastFn] sends one message over the fast lane;
 *   left out, sendFast() uses the reliable lane. A transport may set or clear it later
 *   (conn._setFast), as a fast lane opens or breaks.
 */
function makeConn(sendFn, closeFn, max = MAX_MESSAGE, fastFn = null) {
  let handler = null;
  const pending = [];
  const joiner = createJoiner();
  let nextId = 1;
  let laneInfo = null;
  const conn = {
    open: true,
    onclose: null,
    /** True while a fast lane is there for sendFast(). */
    get fast() { return !!fastFn; },
    /** Messages sent and received on the fast lane (for checks). */
    fastSent: 0,
    fastReceived: 0,
    /** Sets (or, with null, clears) the fast lane; `info` describes it for checks. */
    _setFast(fn, info = null) { fastFn = fn; laneInfo = fn ? info : null; },
    /** What is known about the lanes (for checks). */
    lanes() { return { fast: !!fastFn, fastSent: conn.fastSent, fastReceived: conn.fastReceived, ...(laneInfo || {}) }; },
    /** Bytes of JSON sent so far (for measuring). */
    sent: 0,
    send(obj) {
      if (!conn.open) return;
      const text = JSON.stringify(obj);
      if (text === undefined) return;
      // Most messages are small and plain ASCII, so the length is the size; check properly only
      // when it might matter.
      if (text.length * 3 <= max || utf8Length(text) <= max) {
        conn.sent += text.length;
        sendFn(obj, text);
        return;
      }
      for (const part of splitMessage(text, nextId++, max)) {
        const t = JSON.stringify(part);
        conn.sent += t.length;
        sendFn(part, t);
      }
    },
    /** Sends over the fast lane where there is one (see the top of this file). */
    sendFast(obj) {
      if (!conn.open) return;
      if (!fastFn) { conn.send(obj); return; }
      const text = JSON.stringify(obj);
      if (text === undefined) return;
      if (text.length * 3 > max && utf8Length(text) > max) { conn.send(obj); return; }
      conn.sent += text.length;
      conn.fastSent++;
      fastFn(obj, text);
    },
    close() {
      if (!conn.open) return;
      conn.open = false;
      closeFn();
    },
    get onmessage() { return handler; },
    set onmessage(fn) {
      handler = fn;
      while (fn && pending.length) fn(pending.shift());
    },
    /** Called by the transport when a message (or part of one) arrives. */
    _receive(raw) {
      // A connection closed at this end hears nothing more (its session has been replaced).
      if (!conn.open) return;
      const obj = joiner.take(raw);
      if (obj === undefined) return;
      if (handler) handler(obj); else pending.push(obj);
    },
    /** Called by the transport when the link is lost. */
    _closed() {
      if (!conn.open) return;
      conn.open = false;
      if (conn.onclose) conn.onclose();
    },
  };
  return conn;
}

/**
 * Two connections joined back to back. Messages are copied as JSON, like a real network.
 * @param {number} [max] the biggest message sent in one piece (tests use a small one)
 */
export function memoryPair(max = MAX_MESSAGE) {
  const a = makeConn((o, text) => b._receive(JSON.parse(text)), () => b._closed(), max);
  const b = makeConn((o, text) => a._receive(JSON.parse(text)), () => a._closed(), max);
  return [a, b];
}

/**
 * A pretend network in one page: pairs of connections whose messages arrive after a one-way
 * delay with jitter, and whose fast lane also loses some and may reorder them. Nothing in it
 * reads a clock or sets a timer: time and scheduling come from outside, so tests run in pretend
 * time and the game runs it on its own clock (see src/net/clock.js).
 * @param {Object} o
 * @param {() => number} o.now          the current time in ms
 * @param {(atMs: number, fn: () => void) => void} o.at   runs fn at (or as soon as possible after) atMs
 * @param {number} [o.delay=0]   one-way delay in ms
 * @param {number} [o.jitter=0]  each message's delay varies by up to this many ms either way
 * @param {number} [o.loss=0]    chance (0..1) that a fast-lane message is lost
 * @param {number} [o.seed=1]    for the jitter and loss
 * @returns {{pair: (max?: number) => Object[], delay: number, jitter: number, loss: number, lost: number}}
 *   The settings may be changed at any time; `lost` counts lost messages.
 */
export function memoryLink({ now, at, delay = 0, jitter = 0, loss = 0, seed = 1 }) {
  let rng = (seed >>> 0) || 1;
  // mulberry32, kept here so the transport needs nothing from the game.
  const random = () => {
    rng = (rng + 0x6D2B79F5) >>> 0;
    let t = rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const link = { delay, jitter, loss, lost: 0, pair: null };
  /** How late one message is, in ms. */
  const late = () => Math.max(0, link.delay + link.jitter * (2 * random() - 1));
  /** One direction of a pair, delivering into `to()`. Reliable messages never overtake each other. */
  const lane = (to) => {
    let last = -Infinity;
    return {
      reliable(text) {
        const when = Math.max(last, now() + late());
        last = when;
        at(when, () => to()._receive(JSON.parse(text)));
      },
      fast(text) {
        if (random() < link.loss) { link.lost++; return; }
        at(now() + late(), () => to()._receive(JSON.parse(text)));
      },
      close() {
        const when = Math.max(last, now() + link.delay);
        last = when;
        at(when, () => to()._closed());
      },
    };
  };
  link.pair = (max = MAX_MESSAGE) => {
    let a = null, b = null;
    const ab = lane(() => b), ba = lane(() => a);
    a = makeConn((o, text) => ab.reliable(text), () => ab.close(), max, (o, text) => ab.fast(text));
    b = makeConn((o, text) => ba.reliable(text), () => ba.close(), max, (o, text) => ba.fast(text));
    return [a, b];
  };
  return link;
}

// ---- Why a connection could not be made ----------------------------------------------------------

/**
 * Join error kinds, and what the player is told. The first group comes from the transports; the
 * rest from the host's answer or the session (main.js shows them the same way).
 */
export const JOIN_ERROR_TEXT = Object.freeze({
  'no-room': 'No game with that code is open.',
  'no-route': 'Found the room, but a network in between blocks the link. Try another network, such as mobile data.',
  'broker-unreachable': 'Could not reach the matchmaking service. Check the internet connection.',
  timeout: 'The connection timed out.',
  'code-taken': 'That room code is already in use.',
  full: 'That room is full.',
  version: 'That room runs another version of the game. Reload this page and try again.',
  kicked: 'The host removed you from the room.',
  'host-closed': 'The host closed the room.',
  lost: 'The connection to the host was lost.',
  other: 'Could not connect.',
});

/** A failed connection, with its kind (a key of JOIN_ERROR_TEXT). */
export class JoinError extends Error {
  constructor(kind, detail = '') {
    const text = JOIN_ERROR_TEXT[kind] || JOIN_ERROR_TEXT.other;
    super(kind === 'other' && detail ? `${text} (${detail})` : text);
    this.name = 'JoinError';
    this.kind = JOIN_ERROR_TEXT[kind] ? kind : 'other';
  }
}

// ---- Same computer: BroadcastChannel ---------------------------------------------------------

const channelName = (code) => `moonshot-v1-${String(code).toUpperCase()}`;

/**
 * Hosts a game other tabs of this browser can join.
 * @param {string} code room code
 * @param {(conn: Object) => void} onConnection called for each tab that joins
 * @param {Object} [o] { heartbeat: options for src/net/heartbeat.js, or false for none }
 * @returns {{close: () => void}}
 */
export function hostLocal(code, onConnection, { heartbeat: hb = {} } = {}) {
  const ch = new BroadcastChannel(channelName(code));
  const conns = new Map();
  ch.onmessage = ({ data }) => {
    if (!data || data.to !== 'host' || typeof data.from !== 'string') return;
    let conn = conns.get(data.from);
    if (data.kind === 'open' && !conn) {
      conn = makeConn(
        (o) => ch.postMessage({ to: data.from, kind: 'data', body: o }),
        () => { ch.postMessage({ to: data.from, kind: 'close' }); conns.delete(data.from); },
      );
      conns.set(data.from, conn);
      ch.postMessage({ to: data.from, kind: 'accepted' });
      onConnection(hb ? heartbeat(conn, hb) : conn);
    } else if (data.kind === 'data' && conn) {
      conn._receive(data.body);
    } else if (data.kind === 'close' && conn) {
      conns.delete(data.from);
      conn._closed();
    }
  };
  return {
    close() {
      for (const id of conns.keys()) ch.postMessage({ to: id, kind: 'close' });
      conns.clear();
      ch.close();
    },
  };
}

/**
 * Joins a game hosted in another tab of this browser.
 * @returns {Promise<Object>} the connection, once the host has answered (rejects with JoinError)
 */
export function joinLocal(code, { timeoutMs = 3000, heartbeat: hb = {} } = {}) {
  return new Promise((resolve, reject) => {
    const ch = new BroadcastChannel(channelName(code));
    const id = `tab-${Math.random().toString(36).slice(2, 10)}`;
    const conn = makeConn(
      (o) => ch.postMessage({ to: 'host', from: id, kind: 'data', body: o }),
      () => { ch.postMessage({ to: 'host', from: id, kind: 'close' }); ch.close(); },
    );
    const timer = setTimeout(() => { ch.close(); reject(new JoinError('no-room')); }, timeoutMs);
    ch.onmessage = ({ data }) => {
      if (!data || data.to !== id) return;
      if (data.kind === 'accepted') { clearTimeout(timer); resolve(hb ? heartbeat(conn, hb) : conn); }
      else if (data.kind === 'data') conn._receive(data.body);
      else if (data.kind === 'close') { conn._closed(); ch.close(); }
    };
    ch.postMessage({ to: 'host', from: id, kind: 'open' });
  });
}

// ---- Over the internet: WebRTC through PeerJS --------------------------------------------------

export const PEER_ID_PREFIX = 'moonshot-v1-';
/** The fast lane's data channel label starts with this (see patchFastChannels). */
export const FAST_LABEL = 'moonshot-fast-';
export const JOIN_TIMEOUT_MS = 20000;
/** How long a host waits for the broker to accept its room code. */
export const HOST_TIMEOUT_MS = 15000;
/** How long the host keeps a fast lane whose main connection has not arrived. */
const FAST_WAIT_MS = 15000;
/** After a flushing close, the channel is ended for certain this long later. */
const FLUSH_CLOSE_MS = 3000;

export const hostPeerId = (code) => `${PEER_ID_PREFIX}${String(code).toUpperCase()}`;

/** A random id: a joiner's PeerJS id, and the pair id that ties a fast lane to its connection. */
function randomHex(bytes = 8) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Helper servers two browsers use to find a way to each other.
 * STUN servers tell a browser its public address; that is enough for most home routers.
 * TURN servers relay the traffic when it is not (strict routers, some mobile and office
 * networks). tools/net-check.html reports which of these answer from a given computer.
 */
export const ICE_SERVERS = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: 'stun:stun.cloudflare.com:3478' },
  // The relays the PeerJS project runs for its users. Free, and not always up: the owner's own
  // relay (src/net/relay.js) is put ahead of these below when it is filled in. These stay as a
  // spare.
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
];

/**
 * What is wrong with the owner's relay settings in src/net/relay.js: null if they are complete,
 * 'empty' if nothing has been filled in, otherwise a sentence for tools/net-check.html. A relay
 * with no user name or password must never reach the browser: it refuses the whole list of
 * helper servers, which would stop online play altogether.
 */
export const OWN_RELAY_PROBLEM = relayProblem(RELAY);
/** The owner's own relay, in the form browsers want, or null if it is not (fully) filled in. */
export const OWN_RELAY = OWN_RELAY_PROBLEM ? null : {
  urls: relayUrls(RELAY),
  username: String(RELAY.username).trim(),
  credential: String(RELAY.credential).trim(),
};
if (OWN_RELAY) ICE_SERVERS.unshift(OWN_RELAY);

function relayUrls(r) {
  return [].concat((r && r.urls) || []).map((u) => String(u).trim()).filter(Boolean);
}

export function relayProblem(r) {
  const urls = relayUrls(r);
  if (!urls.length && !String((r && r.username) || '').trim() && !String((r && r.credential) || '').trim()) return 'empty';
  if (!urls.length) return 'There is a user name or password but no addresses (urls).';
  const odd = urls.find((u) => !/^turns?:/i.test(u));
  if (odd) return `"${odd}" is not a relay address: each one starts with turn: or turns:`;
  if (!String(r.username || '').trim()) return 'The user name is missing.';
  if (!String(r.credential || '').trim()) return 'The password (credential) is missing.';
  return null;
}
const PEER_OPTIONS = { debug: 0, config: { iceServers: ICE_SERVERS } };

/**
 * Test only (the page option &relay=only): every online connection made after this goes through
 * a relay or not at all, so a check on one computer proves the relay carries a whole game.
 * Without it, two browsers on one computer reach each other directly and the relay is never used.
 */
export function forceRelayOnly() {
  PEER_OPTIONS.config.iceTransportPolicy = 'relay';
}

function peerLibrary() {
  const Peer = globalThis.Peer;
  if (!Peer) throw new JoinError('other', 'the network library (vendor/peerjs.min.js) did not load');
  return Peer;
}

/**
 * PeerJS 1.5 turns `reliable: false` into an unordered channel that still retransmits. The fast
 * lane wants no retransmission at all (a late snapshot is worth nothing), so a data channel whose
 * label marks it as the fast lane is opened with maxRetransmits 0. Done once per page; every other
 * channel is left exactly as PeerJS asks for it.
 */
function patchFastChannels() {
  const PC = globalThis.RTCPeerConnection;
  if (!PC || !PC.prototype || PC.prototype.__moonshotFast) return;
  const create = PC.prototype.createDataChannel;
  PC.prototype.createDataChannel = function createDataChannel(label, opts) {
    if (typeof label === 'string' && label.startsWith(FAST_LABEL)) opts = { ...(opts || {}), ordered: false, maxRetransmits: 0 };
    return create.call(this, label, opts);
  };
  PC.prototype.__moonshotFast = true;
}

const BROKER_ERRORS = new Set(['network', 'server-error', 'socket-error', 'socket-closed', 'ssl-unavailable', 'disconnected']);

/** The JoinError kind for a PeerJS error type while registering a room code. */
export function hostErrorKind(type) {
  if (type === 'unavailable-id') return 'code-taken';
  if (BROKER_ERRORS.has(type)) return 'broker-unreachable';
  return 'other';
}

/** The JoinError kind for a PeerJS error type while joining. */
export function joinErrorKind(type) {
  if (type === 'peer-unavailable') return 'no-room';
  if (BROKER_ERRORS.has(type)) return 'broker-unreachable';
  if (type === 'webrtc' || type === 'negotiation-failed' || type === 'connection-closed') return 'no-route';
  return 'other';
}

/** The kind of a join that timed out: before or after the broker put us through to the room. */
export const joinTimeoutKind = (askedForRoom) => (askedForRoom ? 'no-route' : 'broker-unreachable');

const errType = (e) => String((e && e.type) || 'other');

/**
 * For checks and for finding out why a connection failed: the last host's and joiner's PeerJS
 * objects, and what the last failed join saw (each WebRTC connection's ICE state).
 */
export const netDebug = { host: null, join: null, lastFailure: null };

/** The ICE and connection state of each of a PeerJS peer's data connections. */
function iceStates(peer) {
  const out = [];
  try {
    const conns = (peer && peer.connections) || {};
    for (const id of Object.keys(conns)) {
      for (const dc of conns[id] || []) {
        const pc = dc.peerConnection;
        out.push({ label: String(dc.label || '').slice(0, 40), open: !!dc.open, ice: pc ? pc.iceConnectionState : null, state: pc ? pc.connectionState : null, gathering: pc ? pc.iceGatheringState : null });
      }
    }
  } catch { /* a library without this; nothing to report */ }
  return out;
}

/** What the checks print: the broker link and every connection's ICE state, host and joiner. */
export function iceReport() {
  const out = {};
  for (const role of ['host', 'join']) {
    const p = netDebug[role];
    if (!p) continue;
    out[role] = { broker: p.destroyed ? 'destroyed' : p.disconnected ? 'disconnected' : p.open ? 'open' : 'connecting', conns: iceStates(p) };
  }
  if (netDebug.lastFailure) out.lastFailure = netDebug.lastFailure;
  return out;
}

/** Closes a PeerJS data connection, letting what was already sent arrive first (see FLUSH_CLOSE_MS). */
function closeData(dc) {
  try { dc.close({ flush: true }); } catch { /* already closing */ }
  setTimeout(() => { try { dc.close(); } catch { /* already closed */ } }, FLUSH_CLOSE_MS);
}

/** A PeerJS data connection (the reliable lane) as a connection. `onGone` runs once when it ends. */
function wrapPeerConn(dc, onGone = null) {
  let gone = false;
  const done = () => { if (!gone) { gone = true; if (onGone) onGone(); } };
  const conn = makeConn((o) => {
    try { dc.send(o); } catch { done(); conn._closed(); }
  }, () => { closeData(dc); done(); }, PEER_MAX_MESSAGE);
  dc.on('data', (o) => conn._receive(o));
  dc.on('close', () => { done(); conn._closed(); });
  dc.on('error', () => {
    // An error on an open data channel (too big, negotiation) leaves it unusable.
    try { dc.close(); } catch { /* ignore */ }
    done();
    conn._closed();
  });
  return conn;
}

/**
 * Makes `fdc` (a PeerJS data connection) the fast lane of `conn` once it is open: sendFast() uses
 * it from then on and what arrives on it is received like anything else. If it fails or closes,
 * sendFast() goes back to the reliable lane; the connection itself carries on.
 */
export function attachFast(conn, fdc) {
  let live = false;
  const info = {
    get ordered() { const c = fdc.dataChannel; return c ? c.ordered : null; },
    get maxRetransmits() { const c = fdc.dataChannel; return c ? c.maxRetransmits : null; },
  };
  const up = () => {
    if (live || !conn.open) return;
    live = true;
    conn._setFast((o) => {
      try { fdc.send(o); } catch { down(); }
    }, info);
  };
  const down = () => {
    if (!live) return;
    live = false;
    conn._setFast(null);
  };
  if (fdc.open) up();
  fdc.on('open', up);
  fdc.on('data', (o) => { if (conn.open) { conn.fastReceived++; conn._receive(o); } });
  fdc.on('close', down);
  fdc.on('error', () => { down(); try { fdc.close(); } catch { /* ignore */ } });
  return () => { down(); try { fdc.close(); } catch { /* ignore */ } };
}

/**
 * Hosts a game friends can join from anywhere with the room code.
 * @param {string} code room code, e.g. from makeRoomCode()
 * @param {(conn: Object) => void} onConnection called for each friend who joins
 * @param {Object} [o]
 * @param {Function} [o.Peer]        the PeerJS class (tests pass a stand-in); default the page's
 * @param {number} [o.timeoutMs]
 * @param {Object|false} [o.heartbeat] options for src/net/heartbeat.js, or false for none
 * @returns {Promise<{close: () => void}>} resolves once the room is registered (rejects with JoinError)
 */
export function hostOnline(code, onConnection, { Peer = null, timeoutMs = HOST_TIMEOUT_MS, heartbeat: hb = {} } = {}) {
  return new Promise((resolve, reject) => {
    let PeerClass;
    try { PeerClass = Peer || peerLibrary(); } catch (e) { reject(e); return; }
    const peer = new PeerClass(hostPeerId(code), PEER_OPTIONS);
    netDebug.host = peer;
    let ready = false, closed = false;
    const conns = new Set();
    const mains = new Map(); // pair id -> connection, for fast lanes still to come
    const fasts = new Map(); // pair id -> fast lane that came before its connection
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };
    const fail = (kind, detail) => {
      if (ready || closed) return;
      closed = true;
      clearTimeout(timer);
      try { peer.destroy(); } catch { /* ignore */ }
      reject(new JoinError(kind, detail));
    };
    const timer = setTimeout(() => fail('broker-unreachable', 'timeout'), timeoutMs);
    let backoff = 1000;
    peer.on('open', () => {
      if (closed) return;
      clearTimeout(timer);
      backoff = 1000;
      if (ready) return; // a reconnection to the broker after a drop
      ready = true;
      resolve({
        close() {
          if (closed) return;
          closed = true;
          for (const c of [...conns]) c.close();
          for (const f of fasts.values()) { try { f.close(); } catch { /* ignore */ } }
          for (const t of timers) clearTimeout(t);
          timers.clear();
          setTimeout(() => { try { peer.destroy(); } catch { /* ignore */ } }, 0);
        },
      });
    });
    peer.on('connection', (dc) => {
      if (closed) { try { dc.close(); } catch { /* ignore */ } return; }
      const meta = dc.metadata && typeof dc.metadata === 'object' ? dc.metadata : {};
      const pair = typeof meta.pair === 'string' && meta.pair.length <= 64 ? meta.pair : '';
      if (meta.lane === 'fast') {
        // A fast lane: tie it to its connection, now or when that arrives.
        const main = pair ? mains.get(pair) : null;
        if (main && !main._fastTaken) { main._fastTaken = true; main._dropFast = attachFast(main, dc); return; }
        if (!pair || fasts.has(pair) || main) { try { dc.close(); } catch { /* ignore */ } return; }
        fasts.set(pair, dc);
        later(() => { if (fasts.get(pair) === dc) { fasts.delete(pair); try { dc.close(); } catch { /* ignore */ } } }, FAST_WAIT_MS);
        return;
      }
      dc.on('open', () => {
        if (closed) { try { dc.close(); } catch { /* ignore */ } return; }
        let raw = null;
        raw = wrapPeerConn(dc, () => {
          conns.delete(raw);
          if (pair && mains.get(pair) === raw) mains.delete(pair);
          if (raw._dropFast) raw._dropFast();
        });
        conns.add(raw);
        if (pair) {
          mains.set(pair, raw);
          const f = fasts.get(pair);
          if (f) { fasts.delete(pair); raw._fastTaken = true; raw._dropFast = attachFast(raw, f); }
        }
        onConnection(hb ? heartbeat(raw, hb) : raw);
      });
    });
    // Losing the broker does not end the game: players already connected keep their links.
    // Reconnect so new and returning players can find the room again.
    peer.on('disconnected', () => {
      if (closed || peer.destroyed || !ready) return;
      const retry = () => {
        if (closed || peer.destroyed || !peer.disconnected) return;
        try { peer.reconnect(); } catch { /* try again below */ }
        backoff = Math.min(backoff * 2, 30000);
        later(retry, backoff);
      };
      later(retry, 500);
    });
    peer.on('error', (e) => fail(hostErrorKind(errType(e)), errType(e)));
  });
}

/**
 * Joins a friend's game.
 * @param {string} code
 * @param {Object} [o]
 * @param {Function} [o.Peer]        the PeerJS class (tests pass a stand-in); default the page's
 * @param {number} [o.timeoutMs]
 * @param {boolean} [o.fastLane=true] open the fast lane once connected
 * @param {Object|false} [o.heartbeat] options for src/net/heartbeat.js, or false for none
 * @returns {Promise<Object>} the connection to the host (rejects with JoinError)
 */
export function joinOnline(code, { Peer = null, timeoutMs = JOIN_TIMEOUT_MS, fastLane = true, heartbeat: hb = {} } = {}) {
  return new Promise((resolve, reject) => {
    let PeerClass;
    try { PeerClass = Peer || peerLibrary(); } catch (e) { reject(e); return; }
    if (fastLane) patchFastChannels();
    const peer = new PeerClass(`${PEER_ID_PREFIX}j-${randomHex()}`, PEER_OPTIONS);
    netDebug.join = peer;
    const pair = randomHex();
    let done = false;
    let asked = false; // true once the broker has been asked to put us through to the host
    const fail = (kind, detail) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      netDebug.lastFailure = { kind, detail: String(detail || ''), asked, conns: iceStates(peer) };
      try { peer.destroy(); } catch { /* ignore */ }
      reject(new JoinError(kind, detail));
    };
    let mainDc = null;
    // Timed out after asking for the room: if the host never answered our offer, the room is not
    // there (the broker does not always say so); if it answered, the two could not connect.
    const answered = () => { const pc = mainDc && mainDc.peerConnection; return !!(pc && pc.remoteDescription); };
    const timer = setTimeout(() => fail(asked && !answered() ? 'no-room' : joinTimeoutKind(asked), 'timeout'), timeoutMs);
    peer.on('open', () => {
      if (done || asked) return;
      asked = true;
      const dc = peer.connect(hostPeerId(code), { reliable: true, serialization: 'json', metadata: { lane: 'main', pair } });
      mainDc = dc;
      dc.on('open', () => {
        if (done) { try { dc.close(); } catch { /* ignore */ } return; }
        done = true;
        clearTimeout(timer);
        let dropFast = null;
        // Once connected the broker is no longer needed; closing the link ends the peer too.
        const raw = wrapPeerConn(dc, () => {
          if (dropFast) dropFast();
          setTimeout(() => { try { peer.destroy(); } catch { /* ignore */ } }, 0);
        });
        if (fastLane) {
          try {
            const fdc = peer.connect(hostPeerId(code), {
              reliable: false, serialization: 'json', label: `${FAST_LABEL}${pair}`, metadata: { lane: 'fast', pair },
            });
            if (fdc) dropFast = attachFast(raw, fdc);
          } catch { /* no fast lane: the reliable one carries everything */ }
        }
        resolve(hb ? heartbeat(raw, hb) : raw);
      });
      dc.on('error', (e) => fail(joinErrorKind(errType(e)), errType(e)));
    });
    peer.on('error', (e) => {
      if (done) return; // after connecting, broker trouble does not matter
      fail(joinErrorKind(errType(e)), errType(e));
    });
  });
}
