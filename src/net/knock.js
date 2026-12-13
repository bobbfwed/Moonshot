// The knock (0.0.08): a host proves it is the room before a returning player tells it anything.
// When a host first welcomes a player it gives him a public id (gid) and a secret key (128 bits,
// hex) over his own reliable link; the host keeps every gid -> key it gave (and they travel in the
// checkpoint, so the heir, and only the heir, can prove himself later). A page holding a key for the
// room, coming back (a reconnection, the heir's check, Rejoin, a host left alone going to the address
// he announced), first sends knock { gid, nonce, addr }: nothing else, no hello, no token, no name.
// The host answers only if `addr` (the address the page dialled) is one it holds itself right now
// and it knows the gid: proof { mac: SHA-256(key | nonce | addr) }; otherwise not-room. Binding the
// address stops a page in the middle from passing the knock on to the real host and relaying the
// answer. Only a right proof is followed by the hello. Pure functions; the sessions use them.
//
//   randomHex(bytes)                                  hex from the platform's cryptographic random source
//   macOf(key, nonce, addr)                           the proof for a knock
//   answerKnock({ knock, keys, addresses })           -> proof message, or not-room
//   proofIsRight({ key, nonce, addr, mac })           the client's check
//   GID_RE, KEY_RE, NONCE_RE, MAC_RE                  the shapes the messages are checked against
import { sha256Hex } from './sha256.js';

/** A gid: 16 hex characters (public, names a player's key). */
export const GID_RE = /^[0-9a-f]{16}$/;
/** A key: 32 hex characters (128 bits, secret). */
export const KEY_RE = /^[0-9a-f]{32}$/;
/** A nonce: 32 hex characters, fresh for each knock. */
export const NONCE_RE = /^[0-9a-f]{32}$/;
/** A proof: a SHA-256, 64 hex characters. */
export const MAC_RE = /^[0-9a-f]{64}$/;

/** `bytes` random bytes as hex, from the platform's cryptographic random source. */
export function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The proof for a knock: SHA-256 of key, nonce and the address dialled. */
export const macOf = (key, nonce, addr) => sha256Hex(`${key}|${nonce}|${addr}`);

/**
 * A host's answer to a knock: a proof if the knock dialled an address this host holds now and it
 * knows the gid; else not-room. `keys`: Map gid -> { key }; `addresses`: the addresses it holds.
 */
export function answerKnock({ knock, keys, addresses }) {
  const entry = knock && keys ? keys.get(knock.gid) : null;
  if (!entry || !addresses || !addresses.includes(knock.addr)) return { t: 'not-room' };
  return { t: 'proof', mac: macOf(entry.key, knock.nonce, knock.addr) };
}

/** The client's check of a proof: right only for its own key, the nonce it sent and the address it dialled. */
export function proofIsRight({ key, nonce, addr, mac }) {
  return typeof mac === 'string' && MAC_RE.test(mac) && KEY_RE.test(key || '') && mac === macOf(key, nonce, addr);
}
