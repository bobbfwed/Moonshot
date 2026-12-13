// Room codes: five capital letters, without I and O (easily mistaken for 1 and 0). A room's code
// is what a host shares; an invite link is the game's address with ?join=CODE.
// Ported from "Factory Spaghetti" src/net/roomCode.ts (types dropped, otherwise the same).
// Also the room token (roomToken): what a browser's hello carries instead of its permanent token.
import { sha256Hex } from './sha256.js';

export const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 5;

const CODE_RE = new RegExp(`^[${CODE_LETTERS}]{${CODE_LENGTH}}$`);

/** A new random room code, from the platform's cryptographic random source. */
export function makeRoomCode() {
  const n = CODE_LETTERS.length;
  const limit = 256 - (256 % n); // reject bytes that would make some letters likelier
  let code = '';
  const buf = new Uint8Array(16);
  while (code.length < CODE_LENGTH) {
    globalThis.crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b >= limit) continue;
      code += CODE_LETTERS[b % n];
      if (code.length === CODE_LENGTH) break;
    }
  }
  return code;
}

export function isRoomCode(text) {
  return typeof text === 'string' && CODE_RE.test(text);
}

/**
 * The room code a person typed or pasted, or null if it is not one. Case, spaces and dashes
 * are ignored, and a pasted invite link (`...?join=ABCDE`) gives its code.
 */
export function normalizeCode(text) {
  if (typeof text !== 'string') return null;
  const fromLink = /[?&#]join=([^&#\s]*)/i.exec(text);
  const raw = fromLink ? decodeSafe(fromLink[1] || '') : text;
  const code = raw.toUpperCase().replace(/[\s-]+/g, '');
  return isRoomCode(code) ? code : null;
}

/** An invite link: `base` with `?join=CODE` (any `#...` part and other options are dropped). */
export function inviteLink(base, code) {
  const url = new URL(base);
  url.hash = '';
  url.search = '';
  url.searchParams.set('join', code);
  return url.toString();
}

/** The room code in a page address's query (`location.search`), or null. */
export function codeFromLocation(search) {
  const value = new URLSearchParams(search).get('join');
  return value === null ? null : normalizeCode(value);
}

function decodeSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

/**
 * The token this browser shows one room (0.0.08): SHA-256 of its permanent token and the room
 * code, as hex. A host (rightful or not) only ever learns this, which is no good in any other room;
 * seats kept for a returning player and the removed players' list work on it. The permanent token
 * is never sent anywhere.
 */
export function roomToken(token, code) {
  return sha256Hex(`${token}:${String(code).toUpperCase()}`);
}
