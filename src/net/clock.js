// A clock and a queue of things to do at given times, with no real timers inside. Tests move it
// forward in pretend time; the game moves it to its own clock once a frame. The memory link
// (src/net/transports.js) delivers messages through it, and the sessions read the time from it,
// so a host and several players can run together in pretend time with pretend lag.

/**
 * @param {number} [startMs=0] the clock's first reading
 * @returns {{now: () => number, at: (ms: number, fn: Function) => void, runUntil: (ms: number) => void, size: () => number}}
 */
export function createScheduler(startMs = 0) {
  let time = startMs;
  let order = 0;
  const heap = []; // { t, n, fn }, earliest first (ties in the order they were added)
  const less = (a, b) => (a.t < b.t || (a.t === b.t && a.n < b.n));
  const push = (e) => {
    heap.push(e);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(heap[i], heap[p])) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && less(heap[l], heap[m])) m = l;
        if (r < heap.length && less(heap[r], heap[m])) m = r;
        if (m === i) break;
        [heap[i], heap[m]] = [heap[m], heap[i]];
        i = m;
      }
    }
    return top;
  };
  return {
    /** The current time in ms. While a queued job runs, it reads that job's time. */
    now: () => time,
    /** Queues fn to run at time ms (or at the next runUntil, if that time has passed). */
    at(ms, fn) { push({ t: ms, n: order++, fn }); },
    /** Runs every job due up to ms, in time order, then sets the clock to ms. */
    runUntil(ms) {
      while (heap.length && heap[0].t <= ms) {
        const e = pop();
        if (e.t > time) time = e.t;
        e.fn();
      }
      if (ms > time) time = ms;
    },
    /** Jobs waiting. */
    size: () => heap.length,
  };
}
