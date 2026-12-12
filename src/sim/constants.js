// Tuning numbers for the simulation, all in one place, and the orbital speeds that follow from
// them. Units: distances in planet units (the planet's radius is 10), time in seconds.
// The simulation runs in fixed steps of DT; everything else (rendering, networking) adapts to it.

/** Physics and handling. Changing these changes how the game plays for everyone. */
export const C = Object.freeze({
  TICK_HZ: 120,             // simulation steps per second
  DT: 1 / 120,              // one step (s)
  R: 10,                    // planet radius (units)
  G0: 6,                    // surface gravity (units/s^2); a = G0 * R^2 / r^2
  PLAYER_HEIGHT: 1.4,
  HAND_HEIGHT: 1.2,         // throws leave the hand at r0 = R + 1.2
  BODY_CENTRE_HEIGHT: 0.7,  // hit sphere centre above the surface
  HIT_RADIUS: 0.75,         // rock-to-body-centre distance that counts as a hit
  ROCK_RADIUS: 0.35,        // a rock lands when r <= R + ROCK_RADIUS
  SELF_IMMUNE_TIME: 0.4,    // a rock never hits its thrower this soon after release
  MIN_THROW_SPEED: 2.5,
  MAX_THROW_SPEED: 12,
  THROW_COOLDOWN: 0.25,     // s between two throws by one player
  THROW_QUEUE_TIME: 0.5,    // a throw that arrives during the cooldown waits this long for it
  INVULN_TIME: 1.5,
  START_NEAR_ROCKS: 2,      // ground rocks placed near each spawn
  MAX_CARRY: 2,
  PICKUP_RADIUS: 0.9,
  WALK_SPEED: 3,            // along the great circle (units/s)
  ESCAPE_R: 60,             // rocks beyond this radius are removed...
  METEOR_DELAY: 5,          // ...and return this many seconds later as a meteor
  METEOR_START_ALT: 10,     // meteor appears this high above its target point
  METEOR_START_SPEED: 14,   // initial inward speed of a meteor
  PREDICT_TIME: 12,         // predicted-path length (s)
  MIN_SEATS: 2,
  MAX_SEATS: 4,
  BOT_PLANS_PER_TICK: 1,    // bot throw searches (the costly part of a bot) allowed per step
});

/**
 * The rules of a match. A host may change any of these (within RULE_LIMITS) when it creates a
 * match; everything else is fixed.
 */
export const DEFAULT_RULES = Object.freeze({
  roundWins: 3,      // round wins that take the match
  roundTime: 180,    // s of play before a round ends on time
  lives: 3,          // hits a player can take in a round
  countdown: 3,      // s before each round's play starts
  roundEndPause: 4,  // s between a round's end and the next countdown
  rocksPerSeat: 6,   // rocks in the world for each seat (conserved)
  startCarried: 1,   // rocks each player holds at the start of a round
});

/** Allowed range of each rule, [lowest, highest]. Out-of-range values are clamped. */
export const RULE_LIMITS = Object.freeze({
  roundWins: [1, 9],
  roundTime: [1, 1e9],
  lives: [1, 9],
  countdown: [0, 10],
  roundEndPause: [0, 10],
  rocksPerSeat: [1, 12],
  startCarried: [0, 2],
});

/** Gravitational parameter: acceleration is MU / r^2. */
export const MU = C.G0 * C.R * C.R;
/** Launch radius: where a thrown rock leaves the hand. */
export const R0 = C.R + C.HAND_HEIGHT;
/** Contact radius: a rock's centre at or below this has landed. */
export const LAND_R = C.R + C.ROCK_RADIUS;
// Horizontal launch at r0 below circular speed: r0 is the apoapsis and the periapsis is
// r0 * v^2 / (2*MU/r0 - v^2). It reaches the ground when the periapsis <= LAND_R, that is when
// v^2 <= 2*MU*LAND_R / (r0*(r0+LAND_R)).
export const CIRCULAR_SPEED = Math.sqrt(MU / R0);
export const ESCAPE_SPEED = Math.sqrt(2 * MU / R0);
export const LAND_LIMIT_SPEED = Math.sqrt(2 * MU * LAND_R / (R0 * (R0 + LAND_R)));
// Above circular speed r0 is the periapsis; the apoapsis passes ESCAPE_R (and the rock is
// removed) when v^2 >= 2*MU*ESCAPE_R / (r0*(r0+ESCAPE_R)).
export const LOST_SPEED = Math.sqrt(2 * MU * C.ESCAPE_R / (R0 * (R0 + C.ESCAPE_R)));

/** Seconds to whole steps. */
export const ticksFor = (secs) => Math.round(secs / C.DT);
