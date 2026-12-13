// The game modes, as data: what each one counts and how a match of it is shaped. The rules code
// (src/sim/sim.js) keeps one small table of functions per mode keyed by these ids, so a new mode
// is a new entry here and there, not a scattering of ifs.
//   lms      Last One Standing: rounds; three lives each; a player out of lives watches until the
//            next round; the first to rules.roundWins round wins takes the match.
//   respawn  Respawn: one period of rules.matchTime s (or first to rules.scoreTarget points); a
//            hit player is gone for C.RESPAWN_DELAY s and comes back elsewhere; points for hits.
// Teams (rules.teams) work in both: in Last One Standing the last team with anyone standing takes
// the round; in Respawn a team's score is its members' scores added up.

/** Points a hit gives the rock's thrower in a scored mode, by who was hit. */
export const POINTS = Object.freeze({
  other: 1,    // another player (on the other team, in team play)
  self: -1,    // yourself
  mate: -1,    // a team-mate
  none: 0,     // a meteor, or a rock nobody threw
});

/**
 * Each mode: a name for menus, whether it has rounds, whether lives count, whether a hit player
 * comes back, and whether hits score points.
 */
export const MODES = Object.freeze({
  lms: Object.freeze({ id: 'lms', name: 'Last One Standing', short: 'LAST STANDING', rounds: true, lives: true, respawn: false, scored: false }),
  respawn: Object.freeze({ id: 'respawn', name: 'Respawn', short: 'RESPAWN', rounds: false, lives: false, respawn: true, scored: true }),
});

/** Mode ids in menu order. */
export const MODE_IDS = Object.freeze(Object.keys(MODES));

/** True if `id` names a mode. */
export const isModeId = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(MODES, id);

/** The mode of a set of rules (Last One Standing if it names none). */
export const modeOf = (rules) => MODES[rules && isModeId(rules.mode) ? rules.mode : 'lms'];

/**
 * The points a hit gives its thrower: `owner` threw the rock (-1: nobody, or a meteor), `victim`
 * was hit, `teamOf(seat)` gives a seat's team (-1 in free-for-all).
 */
export function hitPoints(owner, victim, meteor, teamOf) {
  if (meteor || owner < 0) return POINTS.none;
  if (owner === victim) return POINTS.self;
  const a = teamOf(owner), b = teamOf(victim);
  return a >= 0 && a === b ? POINTS.mate : POINTS.other;
}
