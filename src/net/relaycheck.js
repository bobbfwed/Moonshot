// Does our relay (relay.js) answer right now?
// Copied from "No Receipt No Mercy" src/net/relaycheck.js (of 26 December 2026).
//
// While it does, it is the only relay the game uses: the spare ones are far away, and beside it one of them would sometimes
// win and make the whole game slow. While it does not (its free amount is used up, the network blocks it), the spare ones are
// used instead (iceServers in transports.js). A browser never says why a link failed, so the page asks the relay for an address
// beforehand, quietly, while the menu is on the screen. No game data is sent, and nothing is ever logged.

import { RELAY, SPARE_RELAY } from './relay.js';

function relayUrls(r) {
  return [].concat((r && r.urls) || []).map((u) => String(u).trim()).filter(Boolean);
}

/**
 * What is wrong with a relay's settings: null if they are complete, 'empty' if nothing has been
 * filled in, otherwise a sentence for tools/net-check.html. A relay with no user name or password
 * must never reach the browser: it refuses the whole list of helper servers, which would stop
 * online play altogether.
 */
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

/** A relay in the form browsers want, or null if it is not (fully) filled in. */
export function relayServer(r) {
  return relayProblem(r) ? null : { urls: relayUrls(r), username: String(r.username).trim(), credential: String(r.credential).trim() };
}
export const OWN_RELAY_PROBLEM = relayProblem(RELAY);
export const OWN_RELAY = relayServer(RELAY);
export const SPARE = relayServer(SPARE_RELAY);

/** Hosting or joining waits this long at most to learn whether the relay answers. (Normally it takes a fifth of a second.) */
export const RELAY_WAIT_MS = 1_500;
/** A relay that has given no address after this long does not answer. */
export const ANSWER_MS = 7_000;
/** The background asks again when an answer is this old, and when no answer came this long ago. */
export const ANSWER_LASTS_MS = 30 * 60_000;
export const NO_ANSWER_LASTS_MS = 60_000;
/** Whoever hosts or joins wants to know it no older than this. */
export const FRESH_MS = 60_000;
/** After a link through the relay failed although it answers, the spare ones are used for this long. */
export const DOUBT_MS = 10 * 60_000;
/** An open page looks this often (a room can be open for days). */
const LOOK_MS = 10 * 60_000;

export class RelayCheck {
  /**
   * @param {{ask: (() => Promise<boolean>)|null, now: () => number, offline: () => boolean}} deps `ask` says
   *   whether the relay gives this browser an address; null: no relay is set up, and nothing is ever asked
   */
  constructor(deps) {
    this.deps = deps;
    /** The last answer: { yes, at, until }. */
    this.last = null;
    /** A question under way: { done, since }. */
    this.asking = null;
    /** Goes up when an answer under way no longer counts (another network, a link that failed). */
    this.round = 0;
  }

  /** Whether the relay answered when it was last asked. Asks again in the background when that is long ago. */
  answers() {
    this.look();
    return this.last?.yes === true;
  }

  /** Asks in the background if it is time to. Never throws. */
  look() {
    if (!this.deps.ask || this.deps.offline() || (this.last && this.deps.now() < this.last.until)) return;
    void this.ask();
  }

  /** Before hosting or joining: resolves as soon as it is known whether the relay answers, after `waitMs` at the latest. */
  async ready(waitMs = RELAY_WAIT_MS) {
    const now = this.deps.now();
    if (!this.deps.ask || this.deps.offline()) return;
    if (this.last && now < this.last.until && (!this.last.yes || now - this.last.at < FRESH_MS)) return;
    const done = this.ask();
    // (A question that already hangs is not waited for a second time.)
    const left = Math.max(0, waitMs - (now - (this.asking?.since ?? now)));
    let timer;
    await Promise.race([done, new Promise((resolve) => { timer = setTimeout(resolve, left); })]);
    clearTimeout(timer);
  }

  /** Two browsers found no way to each other: perhaps the relay gives addresses but carries nothing. The next try takes the spare ones. */
  linkFailed() {
    if (this.last?.yes) this.note(false, DOUBT_MS);
  }

  /** The device is on another network, where the relay may be blocked, or no longer be. */
  networkChanged() {
    this.round++;
    this.last = null;
    this.asking = null;
    this.look();
  }

  note(yes, lasts) {
    const at = this.deps.now();
    this.round++;
    this.last = { yes, at, until: at + lasts };
    this.asking = null;
  }

  ask() {
    if (this.asking) return this.asking.done;
    const round = this.round;
    const done = this.deps.ask().catch(() => false).then((yes) => {
      if (round === this.round) this.note(yes, yes ? ANSWER_LASTS_MS : NO_ANSWER_LASTS_MS);
    });
    this.asking = { done, since: this.deps.now() };
    return done;
  }
}

/** Asks a relay for an address in this browser: true with the first one, false if none comes. */
export async function relayAnswers(server, waitMs = ANSWER_MS) {
  if (typeof RTCPeerConnection === 'undefined') return false;
  const pc = new RTCPeerConnection({ iceServers: [server], iceTransportPolicy: 'relay' });
  let timer;
  try {
    const answer = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
      // (With the policy 'relay' every address found is one on the relay.)
      pc.onicecandidate = (e) => { if (e.candidate?.candidate) resolve(true); };
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve(false); };
    });
    pc.createDataChannel('relay');
    await pc.setLocalDescription(await pc.createOffer());
    return await answer;
  } finally {
    clearTimeout(timer);
    pc.close();
  }
}

/** Our relay as this page sees it. */
export const relayCheck = new RelayCheck({
  ask: OWN_RELAY ? () => relayAnswers(OWN_RELAY) : null,
  now: () => Date.now(),
  offline: () => globalThis.navigator?.onLine === false,
});

/** Called once by the page: from the menu on it is known whether our relay answers, for as long as the page is open. */
export function keepRelayChecked() {
  relayCheck.look();
  setInterval(() => relayCheck.look(), LOOK_MS);
  window.addEventListener('online', () => relayCheck.networkChanged());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') relayCheck.look(); });
}
