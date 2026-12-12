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
// A host is handed one connection per player who joins (host.accept(conn)); a player gets one
// connection to the host (new ClientSession(conn, ...)). A player joining is a new connection,
// a player leaving is its onclose, and a failure to connect is the transport's own error (a
// rejected promise) before any connection exists.
//
// Transports:
//   memoryPair()        two linked connections in one page, delivering at once (tests)
//   memoryLink(...)     a pretend network in one page with delay, jitter and loss, driven by an
//                       injected clock and scheduler (solo play, and tests in pretend time)
// (Still to come, ported from the same source: hostLocal()/joinLocal() for browser tabs on one
// computer, hostOnline()/joinOnline() over the internet.)
//
// A message too big for one go is cut into parts here and put back together on the other side,
// so a session never has to think about sizes. The fast lane never cuts: a message too big for
// it goes over the reliable lane instead, since a lost part would lose the whole.
//
// Ported from "No Receipt No Mercy" src/net/transports.js: utf8Length, splitMessage,
// createJoiner, makeConn and memoryPair are kept as close to the original as possible so fixes
// can be carried across; the fast lane (sendFast) and memoryLink are new here.

/** The biggest single message, in bytes of JSON, sent in one piece; anything bigger is cut up. */
export const MAX_MESSAGE = 48 * 1024;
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
 *   left out, sendFast() uses the reliable lane
 */
function makeConn(sendFn, closeFn, max = MAX_MESSAGE, fastFn = null) {
  let handler = null;
  const pending = [];
  const joiner = createJoiner();
  let nextId = 1;
  const conn = {
    open: true,
    onclose: null,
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
