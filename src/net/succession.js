// The decisions about who hosts a room when its host goes (0.0.08), as small pure functions so each
// branch is tested on its own (test/succession.test.js); src/main.js only carries them out.
//
// Results of one attempt at an address, as src/main.js reports them: 'welcome' (a real host let us
// in), a refusal's reason ('not-host': an heir who has not taken over; 'not-room': whoever answered
// could not prove he is the room, or no proof came in time, src/net/knock.js; 'full', 'version', 'kicked'),
// a transport's JoinError kind ('no-room': no such peer is registered; 'no-route', 'timeout',
// 'broker-unreachable', 'other'), or 'quiet' (connected, but no welcome came in time). A page holding a
// key for the room knocks first wherever it goes back to: 'welcome' then means the host also proved itself.
import { isAddress } from './transports.js';

/** What the heir does after checking the current host's address himself. */
export const AFTER_PROBE = Object.freeze({ TAKE_OVER: 'take-over', GUEST: 'guest', LOOK: 'look' });

/**
 * The heir lost the host and checked the host's address: he takes over only when no such peer is
 * registered there ('no-room'), or whoever answers there cannot prove he is the room ('not-room':
 * a stranger, or another room, at that address): either way nobody of his is there. A welcome: his own link was what
 * dropped, he stays a guest. Anything else (no route, a timeout, a refusal, no welcome, the broker
 * out of reach): the old host may be alive, so he does not take over and goes on looking for the
 * room as a guest.
 */
export function afterProbe(result) {
  if (result === 'no-room' || result === 'not-room') return AFTER_PROBE.TAKE_OVER;
  if (result === 'welcome') return AFTER_PROBE.GUEST;
  return AFTER_PROBE.LOOK;
}

/**
 * The addresses a guest who lost his host may try, in order: the next address the host announced
 * (where an heir who took over hosts), then the host's own. Only those two, only well-formed, never
 * his own address, never the same twice. (A guest never tries an address his host did not give.)
 */
export function addressesToTry({ hostAddr = '', nextAddr = '', myAddr = '' } = {}) {
  const out = [];
  for (const a of [nextAddr, hostAddr]) if (isAddress(a) && a !== myAddr && !out.includes(a)) out.push(a);
  return out;
}

/** One attempt's result while looking for the room: 'ok' (in), 'fail' (refused for good) or 'retry'. */
export function attemptOutcome(result) {
  if (result === 'welcome') return 'ok';
  if (result === 'full' || result === 'version' || result === 'kicked') return 'fail';
  return 'retry';
}

/**
 * While the heir looks for the room as a guest (his check was not conclusive), may he take over
 * now? Only holding a checkpoint, only while he is still the announced heir, and only when the
 * host's address has just reported that no such peer is registered, or that whoever is there cannot
 * prove he is the room.
 */
export function heirMayTakeOver({ hasCheckpoint = false, isHeir = false, hostResult = '' } = {}) {
  return !!hasCheckpoint && !!isHeir && (hostResult === 'no-room' || hostResult === 'not-room');
}

/**
 * A host left by every guest looks at the next address he announced, and nowhere else: if the heir
 * there answers as a host ('welcome'), the room has moved and he follows ('move'); otherwise he
 * keeps hosting and may look again ('stay').
 */
export function lonelyChoice({ announced = '', looked = '', result = '' } = {}) {
  return isAddress(announced) && looked === announced && result === 'welcome' ? 'move' : 'stay';
}

/**
 * Does the last-room record (the menu's "Rejoin", src/ui/identity.js) survive an exit? Pressing Leave
 * keeps it (a slip of the finger, or a host wanting back into the room his heir now hosts), except
 * for a host whose room had nobody to take it over (it closed with him). Being kicked, the room
 * closing, the room being lost for good, and a Rejoin finding no such room all end it.
 * `reason`: 'leave' | 'kicked' | 'closed' | 'lost' | 'no-room'. `handedOver`: a host's room went to an heir.
 */
export function keepLastRoom({ reason = '', isHost = false, handedOver = false } = {}) {
  if (reason === 'leave') return isHost ? !!handedOver : true;
  return false;
}

/**
 * Rejoin after a reload: the last host address and next address the room announced, then the
 * room's public address; well-formed ones only, each once.
 */
export function rejoinAddresses({ publicAddr, host = '', next = '' } = {}) {
  const out = [];
  for (const a of [host, next, publicAddr]) if (isAddress(a) && !out.includes(a)) out.push(a);
  return out;
}
