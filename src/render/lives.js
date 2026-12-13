// What a player's lives look like on his pawn and on his name label (0.0.11, the owner's request:
// "an indicator as to how many lives a player has left by looking at them, like the indicator that
// shows how many rocks they have"). One arc per life at the feet (src/render/render.js): lit for a
// life left, dark for one lost; a life just lost blinks white for LIFE_FLASH s, then goes dark. In a
// mode without lives (Respawn) nothing is shown. Pure (no three.js, no page), so the tests check that
// what is shown follows the state.
import { modeOf } from '../sim/index.js';

/** How long a lost life's arc blinks before it goes dark (s), and how fast (blinks a second). */
export const LIFE_FLASH = 0.8;
const BLINK_HZ = 6;

/** Arcs to draw for these rules: the match's lives in a mode with lives, else 0 (nothing shown). */
export const lifeArcCount = (rules) => (modeOf(rules).lives ? Math.max(1, Math.min(9, Math.round(rules.lives) || 0)) : 0);

/** Lives left as shown for a player (0 once out of the round), within 0..total. */
export const livesLeft = (pl, total) => (pl && pl.alive ? Math.max(0, Math.min(total, pl.lives | 0)) : 0);

/** A pawn's lives as last shown: { shown, lost, until } (see lifeUpdate). */
export const lifeTrack = () => ({ shown: -1, lost: 0, until: -1 });

/**
 * Takes the lives left now (at time `now`, s): a life lost starts its blink (the arcs from the new
 * count up to the old one blink); more lives than before (a new round) shows them lit at once.
 */
export function lifeUpdate(tr, left, now) {
  if (tr.shown >= 0 && left < tr.shown) { tr.lost = tr.shown; tr.until = now + LIFE_FLASH; } else if (left > tr.shown) tr.until = -1;
  tr.shown = left;
}

/** How arc k looks now: 1 lit, 2 white (a lost life blinking), 0 dark. */
export function arcLook(tr, k, now) {
  if (k < tr.shown) return 1;
  if (now < tr.until && k < tr.lost) return Math.floor((tr.until - now) * BLINK_HZ * 2) % 2 === 0 ? 2 : 1;
  return 0;
}

/** True while any arc of this pawn is still blinking. */
export const lifeBlinking = (tr, now) => now < tr.until;
