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
  ring: 2,     // another player, by a ring shot (0.0.09: a rock that went most of the way round the world)
  self: -1,    // yourself
  mate: -1,    // a team-mate
  none: 0,     // a meteor, or a rock nobody threw
});

/**
 * Each mode: a name for menus, whether it has rounds, whether lives count, whether a hit player
 * comes back, whether hits score points, and (0.0.11) whether the host may skip to the end of a
 * round once only computer players are still in it (a person out of a Last One Standing round only
 * watches; in Respawn everyone comes back, so there is never anything to skip).
 */
export const MODES = Object.freeze({
  lms: Object.freeze({ id: 'lms', name: 'Last One Standing', short: 'LAST STANDING', rounds: true, lives: true, respawn: false, scored: false, skip: true }),
  respawn: Object.freeze({ id: 'respawn', name: 'Respawn', short: 'RESPAWN', rounds: false, lives: false, respawn: true, scored: true, skip: false }),
});

/** Mode ids in menu order. */
export const MODE_IDS = Object.freeze(Object.keys(MODES));

/** True if `id` names a mode. */
export const isModeId = (id) => typeof id === 'string' && Object.prototype.hasOwnProperty.call(MODES, id);

/** The mode of a set of rules (Last One Standing if it names none). */
export const modeOf = (rules) => MODES[rules && isModeId(rules.mode) ? rules.mode : 'lms'];

/**
 * The points a hit gives its thrower: `owner` threw the rock (-1: nobody, or a meteor), `victim`
 * was hit, `teamOf(seat)` gives a seat's team (-1 in free-for-all), `ring`: it was a ring shot
 * (worth POINTS.ring on an opponent; a ring shot on yourself or a team-mate costs what any does).
 */
export function hitPoints(owner, victim, meteor, teamOf, ring = false) {
  if (meteor || owner < 0) return POINTS.none;
  if (owner === victim) return POINTS.self;
  const a = teamOf(owner), b = teamOf(victim);
  if (a >= 0 && a === b) return POINTS.mate;
  return ring ? POINTS.ring : POINTS.other;
}

/**
 * True if the round may be skipped to its end now (0.0.11): a mode that allows it, the round in
 * play, and no person still in it (every seat a person plays is out; a seat a computer plays for
 * someone who dropped out counts as a computer's). Works on the host's players and on a client's
 * view alike (both have `kind` and `alive`).
 */
export function skippable(rules, phase, players) {
  if (!modeOf(rules).skip || phase !== 'play' || !players || !players.length) return false;
  for (let i = 0; i < players.length; i++) if (players[i].kind === 'human' && players[i].alive) return false;
  return true;
}

/** True if a hit by `owner` on `victim` is on an opponent (not himself, not a team-mate; never a meteor's). */
export function onOpponent(owner, victim, teamOf) {
  if (owner < 0 || owner === victim) return false;
  const a = teamOf(owner);
  return !(a >= 0 && a === teamOf(victim));
}
