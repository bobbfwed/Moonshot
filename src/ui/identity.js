// Who this browser is: the player's name and a random token, kept in localStorage under
// `moonshot.name` and `moonshot.token`. The token is sent in every hello: a player who drops out
// and comes back with it gets his seat back. Every access is wrapped, so a browser that refuses
// storage (private modes) still plays, with a fresh token per visit.
import { cleanName } from '../net/chat.js';

const NAME_KEY = 'moonshot.name';
const TOKEN_KEY = 'moonshot.token';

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
