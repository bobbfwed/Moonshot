// Who this browser is: the player's name and a random token, kept in localStorage under
// `moonshot.name` and `moonshot.token`. The token is sent in every hello: a player who drops out
// and comes back with it gets his seat back. Every access is wrapped, so a browser that refuses
// storage (private modes) still plays, with a fresh token per visit.
// Also the last room this page was in (`moonshot.lastRoom`: { code, kind, at, host, next, gid, key }:
// its code, the host and next addresses it announced, and this page's link key there), so that after
// a reload the menu can offer "Rejoin" for LAST_ROOM_MS, knocking at those addresses with the key
// before trying the code as a newcomer (0.0.08; src/net/knock.js).
import { cleanName } from '../net/chat.js';
import { isRoomCode } from '../net/roomcode.js';

const ADDR_RE = /^moonshot-v1-[A-Za-z0-9_-]{1,64}$/;
const addrOr = (a) => (typeof a === 'string' && ADDR_RE.test(a) ? a : '');
const hexOr = (v, n) => (typeof v === 'string' && v.length === n && /^[0-9a-f]+$/.test(v) ? v : '');

const NAME_KEY = 'moonshot.name';
const TOKEN_KEY = 'moonshot.token';
const LAST_ROOM_KEY = 'moonshot.lastRoom';
/** How long after leaving a room by accident the menu offers to rejoin it. */
export const LAST_ROOM_MS = 10 * 60 * 1000;

/**
 * The last room, if it was left less than LAST_ROOM_MS ago and not on purpose: { code, kind, host, next }, or
 * null. `now` is the wall clock in ms; `store` a storage (tests pass a stand-in).
 */
export function loadLastRoom(now = Date.now(), store = globalThis.localStorage) {
  try {
    const r = JSON.parse(store.getItem(LAST_ROOM_KEY) || 'null');
    if (!r || !isRoomCode(r.code) || (r.kind !== 'online' && r.kind !== 'local') || !Number.isFinite(r.at)) return null;
    if (now - r.at > LAST_ROOM_MS || now - r.at < -60000) return null;
    const gid = hexOr(r.gid, 16), key = hexOr(r.key, 32);
    return { code: r.code, kind: r.kind, host: addrOr(r.host), next: addrOr(r.next), gid: gid && key ? gid : '', key: gid && key ? key : '' };
  } catch { return null; }
}

/**
 * Remembers the room this page is in now (called while in it, so the time is the last moment there),
 * with the host and next addresses it announced.
 */
export function saveLastRoom(code, kind, { host = '', next = '', gid = '', key = '' } = {}, now = Date.now(), store = globalThis.localStorage) {
  try { store.setItem(LAST_ROOM_KEY, JSON.stringify({ code, kind, at: now, host: addrOr(host), next: addrOr(next), gid: hexOr(gid, 16), key: hexOr(key, 32) })); } catch { /* not remembered, no harm */ }
}

/** Forgets the last room (left on purpose, or it is gone). */
export function clearLastRoom(store = globalThis.localStorage) {
  try { store.removeItem(LAST_ROOM_KEY); } catch { /* nothing to forget */ }
}

/** The name saved last time ('' if none). */
export function loadName() {
  try { return cleanName(localStorage.getItem(NAME_KEY) || ''); } catch { return ''; }
}

/** Saves the name (cleaned). Returns what was saved. */
export function saveName(name) {
  const clean = cleanName(name);
  try { localStorage.setItem(NAME_KEY, clean); } catch { /* not remembered, no harm */ }
  return clean;
}

let token = '';
/** This browser's token, made on first use. */
export function loadToken() {
  if (token) return token;
  try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch { token = ''; }
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) {
    const a = new Uint8Array(12);
    crypto.getRandomValues(a);
    token = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
    try { localStorage.setItem(TOKEN_KEY, token); } catch { /* this visit only */ }
  }
  return token;
}
