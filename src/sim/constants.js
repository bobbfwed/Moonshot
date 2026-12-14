// Tuning numbers for the simulation, all in one place. Units: distances in world units, time in
// seconds. The size and gravity of the world, and every speed that follows from them, belong to
// the world (src/sim/worlds.js): C.R and C.G0 below are the standard world's, kept for the few
// places that still need a fixed scale (the keyboard's walk-ahead distance, the drag-to-power
// curve, which is laid out for the standard world and scaled to the others).
// The simulation runs in fixed steps of DT; everything else (rendering, networking) adapts to it.

/** Physics and handling. Changing these changes how the game plays for everyone. */
export const C = Object.freeze({
  TICK_HZ: 120,             // simulation steps per second
  DT: 1 / 120,              // one step (s)
  R: 10,                    // the standard world's radius (units)
  G0: 6,                    // ...and its surface gravity (units/s^2); a = G0 * R^2 / r^2
  PLAYER_HEIGHT: 1.4,
  HAND_HEIGHT: 1.2,         // throws leave the hand this high above the ground the thrower stands on
  BODY_CENTRE_HEIGHT: 0.7,  // hit sphere centre above the ground
  HIT_RADIUS: 0.75,         // rock-to-body-centre distance that counts as a hit
  ROCK_RADIUS: 0.35,        // a rock lands when its centre is this close to the ground
  SELF_IMMUNE_TIME: 0.4,    // a rock never hits its thrower this soon after release
  MIN_THROW_SPEED: 1.5,     // the widest range a throw command may carry (u/s); the world's own
  MAX_THROW_SPEED: 16,      // range (THROW_MIN_RING..THROW_MAX_RING) is applied on top
  THROW_MIN_RING: 2.5 / Math.sqrt(600 / 11.2),  // slowest throw, as a share of the world's ring speed (2.5 u/s on the standard world)
  THROW_MAX_RING: 12 / Math.sqrt(600 / 11.2),   // fastest throw (12 u/s on the standard world)
  THROW_COOLDOWN: 0.25,     // s between two throws by one player
  THROW_QUEUE_TIME: 0.5,    // a throw that arrives during the cooldown waits this long for it
  INVULN_TIME: 1.5,
  START_NEAR_ROCKS: 2,      // ground rocks placed near each spawn
  MAX_CARRY: 2,
  PICKUP_RADIUS: 0.9,
  DIG_TIME: 0.6,            // s spent in reach of a half-buried rock (on dust) to pick it up
  WALK_SPEED: 3,            // on level ground (units/s)
  SLOPE_UP: 0.9,            // uphill: speed x (1 - SLOPE_UP * rise per unit), but at least...
  SLOPE_FLOOR: 0.4,         // ...this share of the walking speed
  SLOPE_DOWN: 0.3,          // downhill: speed x (1 + SLOPE_DOWN * fall per unit), at most...
  SLOPE_CEIL: 1.15,         // ...this share
  DUST_SPEED: 0.55,         // walking speed on dust, as a share
  ICE_ACCEL: 2.2,           // on ice a walker changes velocity at most this fast (units/s^2)
  ICE_ARRIVE: 0.35,         // on ice a walk ends this close to its target (and slides on)
  WAYPOINT_REACH: 0.3,      // a path's turning point counts as reached this close (units)
  ARRIVE_NEAR: 0.05,        // off ice, a walk ends (on the target) once this close
  TARGET_CLEAR: 0.15,       // a walk target on cover or lava moves to free ground this far from its edge
  REPLAN_EVERY: 8,          // steps between re-plans of a path round obstacles (the host's snapshot interval)
  ESCAPE_R: 60,             // rocks beyond this radius are removed...
  METEOR_DELAY: 5,          // ...and return this many seconds later as a meteor
  METEOR_START_ALT: 10,     // meteor appears this high above the world's radius
  METEOR_START_SPEED: 14,   // initial inward speed of a meteor
  PREDICT_TIME: 12,         // predicted-path length (s)
  MOON_MU_SHARE: 0.04,      // a moon pulls with this share of its planet's gravitational parameter
  MIN_SEATS: 2,
  MAX_SEATS: 8,             // seats a room, its messages and the screen offer
  SIM_MAX_SEATS: 8,         // seats the simulation itself accepts (the same)
  BOT_PLANS_PER_TICK: 1,    // bot throw searches (the costly part of a bot) allowed per step
  RESPAWN_DELAY: 3,         // Respawn mode: s a hit player is gone before he comes back...
  RESPAWN_INVULN: 2,        // ...and s he cannot be hit after coming back
  RESPAWN_FAR: 5,           // ...at a spot at least this far (units) from every other player, when there is one
  RESPAWN_ROCK_CLEAR: 4,    // ...and preferably this far from where any flying rock is over the ground
  // Jump (0.0.07): a real ballistic hop under the planet's gravity (the moon does not pull players).
  JUMP_APEX: 1.75,          // a standing hop's feet rise this high above the ground, on every world
  JUMP_CHARGE_TIME: 0.7,    // s of holding the button for a full charge
  JUMP_CHARGE_SPEED: 4,     // forward speed (u/s) a full charge adds to the walking velocity
  JUMP_MAX_RING: 0.85,      // a jump's whole speed stays below this share of the world's ring speed
  JUMP_COOLDOWN: 0.35,      // s after landing before the next jump
  JUMP_LAND_CLEAR: 0.25,    // a jumper landing on cover slides to free ground this far from its edge
  // Catch (0.0.07): a short window in which a rock that would hit you goes into your hand instead.
  CATCH_WINDOW: 0.25,       // s the window stays open
  CATCH_ROOT: 0.8,          // s rooted (no walking, jumping or throwing) after a window that caught nothing
  CATCH_LOCKOUT: 1.2,       // s from a press before the next one, after a miss...
  CATCH_AGAIN: 0.4,         // ...and after a catch
  CATCH_PAST: 0.15,         // the host accepts a window that started this long ago (a slow link's press)
  CATCH_FUTURE: 0.05,       // a start this far ahead (a client's clock estimate) is taken as now; further is refused
  // Heavy rocks' knock-back: a short hop away from the impact; no acting until landing plus a moment.
  KNOCK_FWD: 3,             // u/s along the rock's way
  KNOCK_UP: 2.5,            // u/s upward
  KNOCK_STUN: 0.3,          // s after landing before the player can act again
  SPECIAL_SPAWN_CLEAR: 5,   // at a round's start no special rock lies this close to a spawn (units)
  // Ring shots (0.0.09): a hit by a rock whose sweep about the world's centre since it was thrown
  // (summed step by step along its flight; a splitter's part carries on its splitter's sweep) is at
  // least RING_SHOT_MIN and at most RING_SHOT_MAX: three quarters of the way round, within its first
  // pass. A rock that has circled further is an ordinary hit (the owner's decision: rocks left circling
  // for laps hit by luck, and counted that way they gave 38% of Respawn's points).
  RING_SHOT_MIN: 1.5 * Math.PI,   // 270 degrees
  RING_SHOT_MAX: 2.5 * Math.PI,   // 450 degrees
  // Close calls (0.1.00, for the highlights at a round's end): a thrown rock whose closest pass to a
  // player's body centre is within this, without hitting him (a hit is within HIT_RADIUS).
  NEAR_MISS: 1.3,
});

/** Teams: -1 for free-for-all, else 0 (team A, the ring) or 1 (team B, the diamond). */
export const TEAM_NONE = -1;
export const TEAM_COUNT = 2;

/**
 * The rules of a match. A host may change any of these (within RULE_LIMITS) when it creates a
 * match; everything else is fixed. `world` is a world id (src/sim/worlds.js) and `worldSeed`
 * varies its details.
 */
export const DEFAULT_RULES = Object.freeze({
  roundWins: 3,      // round wins that take the match
  roundTime: 180,    // s of play before a round ends on time
  lives: 3,          // hits a player can take in a round
  countdown: 3,      // s before each round's play starts
  roundEndPause: 4,  // s between a round's end and the next countdown
  rocksPerSeat: 6,   // rocks in the world for each seat (conserved)
  startCarried: 1,   // rocks each player holds at the start of a round
  world: 'standard', // the world played on
  worldSeed: 1,      // varies the world's details
  mode: 'lms',       // the game mode (src/sim/modes.js): 'lms' Last One Standing, 'respawn'
  teams: false,      // two teams (each seat's team comes with the seats) or free-for-all
  matchTime: 300,    // Respawn: s in the match's one period
  scoreTarget: 15,   // Respawn: the score that wins at once; 0 for none
  specialRocks: true, // some rocks are heavy, splitters or mines (src/sim/rocks.js); off: all plain
});

/** Allowed range of each numeric rule, [lowest, highest]. Out-of-range values are clamped. */
export const RULE_LIMITS = Object.freeze({
  roundWins: [1, 9],
  roundTime: [1, 1e9],
  lives: [1, 9],
  countdown: [0, 10],
  roundEndPause: [0, 10],
  rocksPerSeat: [1, 12],
  startCarried: [0, 2],
  worldSeed: [0, 4294967295],
  matchTime: [1, 1e9],
  scoreTarget: [0, 999],
});

// The standard world's numbers (radius 10, gravity 6), for code that has no world at hand. Real
// play reads them from the world (worlds.js: world.mu, world.r0, world.ring, ...).
/** Gravitational parameter: acceleration is MU / r^2. */
export const MU = C.G0 * C.R * C.R;
/** Launch radius from level ground: where a thrown rock leaves the hand. */
export const R0 = C.R + C.HAND_HEIGHT;
/** Contact radius over level ground: a rock's centre at or below this has landed. */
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

/** True if a rock's sweep (radians since the throw) makes a hit a ring shot: within [C.RING_SHOT_MIN, C.RING_SHOT_MAX]. */
export const isRingSweep = (sweep) => sweep >= C.RING_SHOT_MIN - 1e-9 && sweep <= C.RING_SHOT_MAX + 1e-9;

/** Seconds to whole steps. */
export const ticksFor = (secs) => Math.round(secs / C.DT);
