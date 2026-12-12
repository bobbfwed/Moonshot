// A minimal event emitter for the sessions. Ported from "No Receipt No Mercy"
// src/net/session.js (class Emitter), unchanged.

export class Emitter {
  constructor() { this._handlers = {}; }
  /** Listens for `type`; returns a function that stops listening. */
  on(type, fn) {
    (this._handlers[type] ||= []).push(fn);
    return () => { this._handlers[type] = this._handlers[type].filter((f) => f !== fn); };
  }
  /** Calls every listener for `type` with `msg`. */
  emit(type, msg = {}) {
    for (const fn of this._handlers[type] || []) fn(msg);
  }
}
