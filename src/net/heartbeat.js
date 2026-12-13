// Liveness for links that do not notice a vanished peer by themselves. A WebRTC data channel
// whose other browser was killed (crash, closed laptop, lost wifi) can stay "open" for minutes:
// measured with PeerJS and Chromium for Factory Spaghetti, no close event arrived within 150
// seconds. So each end sends a tiny beat on the reliable lane when it has sent nothing there for
// a while, and a link that has heard nothing (on either lane) for `deadAfterMs` is closed.
// Both ends must be wrapped. Beats are never handed to the session.
// Ported from "Factory Spaghetti" src/net/heartbeat.ts; here it also passes the fast lane through.
//
//   const conn = heartbeat(raw, { intervalMs, deadAfterMs, scheduler })
// `scheduler` is { now(), setTimeout(fn, ms), clearTimeout(id) }; left out, the real clock and
// timers. Tests pass a pretend one.

/** The `t` of a beat. Reserved: no session message may use it. */
export const BEAT = '~beat';
export const BEAT_MS = 2000;
export const DEAD_AFTER_MS = 10000;

const realScheduler = {
  now: () => (globalThis.performance ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

/**
 * Wraps a connection (src/net/transports.js) so a silent peer is noticed: the link closes after
 * `deadAfterMs` of silence. The wrapper is a connection itself (send, sendFast, close, onmessage,
 * onclose, open, fast).
 */
export function heartbeat(raw, { intervalMs = BEAT_MS, deadAfterMs = DEAD_AFTER_MS, scheduler = realScheduler } = {}) {
  let handler = null;
  const queue = [];
  let lastHeard = scheduler.now();
  let lastSent = lastHeard;
  let timer = null;

  const stop = () => {
    if (timer !== null) { scheduler.clearTimeout(timer); timer = null; }
  };
  const arm = () => { timer = scheduler.setTimeout(check, intervalMs); };
  function check() {
    timer = null;
    if (!raw.open) return;
    const now = scheduler.now();
    if (now - lastHeard >= deadAfterMs) { raw.close(); conn._lost(); return; }
    if (now - lastSent >= intervalMs) { lastSent = now; raw.send({ t: BEAT }); }
    arm();
  }

  const conn = {
    onclose: null,
    get open() { return raw.open; },
    /** True while the fast lane is open (only some transports have one). */
    get fast() { return !!raw.fast; },
    get sent() { return raw.sent; },
    get onmessage() { return handler; },
    set onmessage(fn) {
      handler = fn;
      while (handler && queue.length) handler(queue.shift());
    },
    send(msg) {
      if (!raw.open) return;
      lastSent = scheduler.now();
      raw.send(msg);
    },
    sendFast(msg) {
      if (!raw.open) return;
      raw.sendFast(msg);
    },
    close() {
      conn._gone = true;
      stop();
      raw.close();
    },
    /** What the transport knows about its lanes (for checks), if anything. */
    lanes() { return raw.lanes ? raw.lanes() : null; },
    /** This page's own address, the other side's, and its port (0.0.08; see src/net/transports.js). */
    get addr() { return raw.addr || ''; },
    get remote() { return raw.remote || ''; },
    get openPort() { return raw.openPort ? () => raw.openPort() : undefined; },
    /** Told when this page's own address was lost (src/net/transports.js, joinOnline). */
    set onAddrLost(fn) { raw.onAddrLost = fn; },
    get onAddrLost() { return raw.onAddrLost || null; },
    /** Ends the link as if it had died (for checks): the other side is told, and so is this one's onclose. */
    drop() { raw.close(); conn._lost(); },
    // Closing the raw link from here does not call its onclose (close() never does), so the
    // session is told directly; once only.
    _lost() {
      if (conn._gone) return;
      conn._gone = true;
      stop();
      if (conn.onclose) conn.onclose();
    },
    _gone: false,
  };
  raw.onmessage = (m) => {
    lastHeard = scheduler.now();
    if (m && typeof m === 'object' && m.t === BEAT) return;
    if (handler) handler(m); else queue.push(m);
  };
  raw.onclose = () => conn._lost();
  if (raw.open) arm();
  return conn;
}
