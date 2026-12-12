/*
 * Moonshot toy: simulation only.
 * No DOM, no THREE, no timers, no Math.random. Fixed timestep (C.DT).
 * Inputs go in as plain data each step; the state is plain data (JSON-safe).
 * Loads as window.MoonshotSim in the browser and via module.exports in Node.
 *
 * Contents:
 *   1. Tuning constants and derived orbital numbers
 *   2. Seeded random + small vector helpers
 *   3. Rock integrator (velocity Verlet) and the shared trajectory predictor
 *   4. World state, step(), rules
 *   5. Threat finder (used by radar warnings and bots)
 *   6. Bots (pure input producers; same rules as a human)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MoonshotSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Tuning constants (all in one place)
  // ---------------------------------------------------------------------------
  const C = Object.freeze({
    DT: 1 / 120,              // fixed sim step (s)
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
    LIVES: 3,
    INVULN_TIME: 1.5,
    NUM_PLAYERS: 4,
    ROCKS_PER_PLAYER: 6,      // world holds 6 per player (24 total), conserved
    START_CARRIED: 1,         // each player starts holding one rock
    START_NEAR_ROCKS: 2,      // ground rocks placed near each spawn
    MAX_CARRY: 2,
    PICKUP_RADIUS: 0.9,
    WALK_SPEED: 3,            // along the great circle (units/s)
    ESCAPE_R: 60,             // rocks beyond this radius are removed...
    METEOR_DELAY: 5,          // ...and return this many seconds later as a meteor
    METEOR_START_ALT: 10,     // meteor appears this high above its target point
    METEOR_START_SPEED: 14,   // initial inward speed of a meteor
    ROUND_TIME: 180,
    PREDICT_TIME: 12,         // predicted-path length (s)
    EVENT_LOG: 48,            // how many recent events the state keeps
  });

  const MU = C.G0 * C.R * C.R;                 // gravitational parameter
  const R0 = C.R + C.HAND_HEIGHT;              // launch radius
  const LAND_R = C.R + C.ROCK_RADIUS;          // contact radius for landing
  // Horizontal launch at r0 below circular speed: r0 is the apoapsis and the
  // periapsis is r0 * v^2 / (2*MU/r0 - v^2). It reaches the ground when the
  // periapsis <= LAND_R, i.e. v^2 <= 2*MU*LAND_R / (r0*(r0+LAND_R)).
  const CIRCULAR_SPEED = Math.sqrt(MU / R0);
  const ESCAPE_SPEED = Math.sqrt(2 * MU / R0);
  const LAND_LIMIT_SPEED = Math.sqrt(2 * MU * LAND_R / (R0 * (R0 + LAND_R)));
  // Above circular speed r0 is the periapsis; the apoapsis passes ESCAPE_R (and
  // the rock is removed) when v^2 >= 2*MU*ESCAPE_R / (r0*(r0+ESCAPE_R)).
  const LOST_SPEED = Math.sqrt(2 * MU * C.ESCAPE_R / (R0 * (R0 + C.ESCAPE_R)));

  // ---------------------------------------------------------------------------
  // 2. Seeded random and vector helpers
  // ---------------------------------------------------------------------------
  // mulberry32 on any object carrying an unsigned 32-bit `rng` field.
  function rand(holder) {
    holder.rng = (holder.rng + 0x6D2B79F5) >>> 0;
    let t = holder.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function randGauss(holder) {
    const u = Math.max(1e-9, rand(holder));
    const v = rand(holder);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  function randUnit(holder) {
    const z = 2 * rand(holder) - 1;
    const phi = 2 * Math.PI * rand(holder);
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    return [s * Math.cos(phi), s * Math.sin(phi), z];
  }

  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function len(a) { return Math.sqrt(dot(a, a)); }
  function scale(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) {
    const l = len(a);
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
  }
  function dist(a, b) {
    const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2];
    return Math.sqrt(x * x + y * y + z * z);
  }
  function finite3(a) {
    return Array.isArray(a) && a.length >= 3 &&
      Number.isFinite(a[0]) && Number.isFinite(a[1]) && Number.isFinite(a[2]);
  }
  // Any unit vector perpendicular to unit vector u.
  function anyPerp(u) {
    const ref = Math.abs(u[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    return norm(cross(u, ref));
  }
  // Unit tangent at u (unit) pointing along the great circle toward unit b.
  function tangentToward(u, b) {
    const d = dot(u, b);
    const w = [b[0] - u[0] * d, b[1] - u[1] * d, b[2] - u[2] * d];
    return len(w) > 1e-9 ? norm(w) : anyPerp(u);
  }
  // Project a vector onto the tangent plane at unit u and normalise.
  function tangentOf(u, v) {
    const d = dot(u, v);
    return norm([v[0] - u[0] * d, v[1] - u[1] * d, v[2] - u[2] * d]);
  }
  // Move unit u along unit tangent w by an arc angle s. Returns [u', w'].
  function slide(u, w, s) {
    const c = Math.cos(s), sn = Math.sin(s);
    const u2 = norm([u[0] * c + w[0] * sn, u[1] * c + w[1] * sn, u[2] * c + w[2] * sn]);
    const w2 = norm([w[0] * c - u[0] * sn, w[1] * c - u[1] * sn, w[2] * c - u[2] * sn]);
    return [u2, w2];
  }
  // Great-circle surface distance between two unit vectors (in units on the planet).
  function surfaceDist(a, b) {
    return C.R * Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  }

  // ---------------------------------------------------------------------------
  // 3. Rock integrator and predictor
  // ---------------------------------------------------------------------------
  // One velocity-Verlet step under a = -MU * p / |p|^3 (in place).
  // Symplectic, so orbits keep their energy and do not spiral.
  function rockStep(p, v, dt) {
    let r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
    let k = -MU / (r2 * Math.sqrt(r2));
    const ax = k * p[0], ay = k * p[1], az = k * p[2];
    const h = 0.5 * dt * dt;
    p[0] += v[0] * dt + ax * h;
    p[1] += v[1] * dt + ay * h;
    p[2] += v[2] * dt + az * h;
    r2 = p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
    k = -MU / (r2 * Math.sqrt(r2));
    v[0] += 0.5 * (ax + k * p[0]) * dt;
    v[1] += 0.5 * (ay + k * p[1]) * dt;
    v[2] += 0.5 * (az + k * p[2]) * dt;
  }

  function specificEnergy(p, v) {
    return 0.5 * dot(v, v) - MU / len(p);
  }

  // Classify an orbit analytically: 'land' if its periapsis is below contact
  // radius, 'escape' if unbound or its apoapsis passes ESCAPE_R, else 'orbit'.
  function classifyOrbit(p, v) {
    const E = specificEnergy(p, v);
    const h = len(cross(p, v));
    const e = Math.sqrt(Math.max(0, 1 + 2 * E * h * h / (MU * MU)));
    const rp = (h * h / MU) / (1 + e);
    if (rp <= LAND_R && dot(p, v) < 0) return 'land';
    if (E >= 0) return 'escape';
    const a = -MU / (2 * E);
    if (a * (1 + e) > C.ESCAPE_R) return 'escape';
    if (rp <= LAND_R) return 'land';
    return 'orbit';
  }

  /*
   * Predict a rock's free flight with exactly the integrator the sim uses.
   * p0, v0: start position and velocity ([x,y,z]).
   * opts.duration (s), opts.sampleEvery (steps between stored points),
   * opts.out (Float32Array for xyz points; optional),
   * opts.onStep(p, time) (optional; return true to stop early).
   * Returns { outcome: 'land'|'orbit'|'escape', count, landPoint, landTime, endTime }.
   */
  function predictPath(p0, v0, opts) {
    opts = opts || {};
    const duration = opts.duration != null ? opts.duration : C.PREDICT_TIME;
    const every = opts.sampleEvery || 2;
    const out = opts.out || null;
    const cap = out ? Math.floor(out.length / 3) : 0;
    const p = [p0[0], p0[1], p0[2]];
    const v = [v0[0], v0[1], v0[2]];
    let count = 0;
    function put() {
      if (count < cap) {
        out[count * 3] = p[0]; out[count * 3 + 1] = p[1]; out[count * 3 + 2] = p[2];
        count++;
      }
    }
    put();
    const steps = Math.ceil(duration / C.DT - 1e-9);
    let outcome = null, landPoint = null, landTime = -1, endTime = duration;
    for (let i = 1; i <= steps; i++) {
      rockStep(p, v, C.DT);
      const time = i * C.DT;
      if (opts.onStep && opts.onStep(p, time) === true) { put(); endTime = time; outcome = 'stopped'; break; }
      const r = len(p);
      if (r <= LAND_R) {
        put();
        outcome = 'land';
        landPoint = scale(p, C.R / r);
        landTime = time; endTime = time;
        break;
      }
      if (r > C.ESCAPE_R) { put(); outcome = 'escape'; endTime = time; break; }
      if (i % every === 0) put();
    }
    if (outcome === null || outcome === 'stopped') outcome = classifyOrbit(p, v);
    return { outcome: outcome, count: count, landPoint: landPoint, landTime: landTime, endTime: endTime };
  }

  // Launch position and velocity for a throw from a player standing at unit u.
  function launchState(u, dir, speed) {
    const w = tangentOf(u, dir);
    return { p: scale(u, R0), v: scale(w, speed), dir: w };
  }

  // Duration of a meteor's fall from METEOR_START_ALT (computed once with the integrator).
  const METEOR_FALL_TIME = (function () {
    const p = [0, 0, C.R + C.METEOR_START_ALT], v = [0, 0, -C.METEOR_START_SPEED];
    let t = 0;
    while (p[2] > LAND_R && t < 10) { rockStep(p, v, C.DT); t += C.DT; }
    return t;
  })();

  // ---------------------------------------------------------------------------
  // 4. World state and rules
  // ---------------------------------------------------------------------------
  function createState(opts) {
    opts = opts || {};
    const seed = (opts.seed != null ? opts.seed : 1) >>> 0;
    const numPlayers = opts.numPlayers != null ? opts.numPlayers : C.NUM_PLAYERS;
    const rocksPerPlayer = opts.rocksPerPlayer != null ? opts.rocksPerPlayer : C.ROCKS_PER_PLAYER;
    const startCarried = opts.startCarried != null ? opts.startCarried : C.START_CARRIED;
    const state = {
      seed: seed,
      rng: (seed * 2654435761 + 12345) >>> 0,
      t: 0,
      stepCount: 0,
      roundTime: opts.roundTime != null ? opts.roundTime : C.ROUND_TIME,
      over: false,
      endReason: '',
      winners: [],
      players: [],
      rocks: [],
      events: [],
      eventSeq: 0,
    };

    // Spawn points: tetrahedron corners (maximally apart), randomly rotated.
    const tet = [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]].map(norm);
    const a = randUnit(state);
    const b = tangentOf(a, randUnit(state));
    const c = cross(a, b);
    for (let i = 0; i < numPlayers; i++) {
      const tv = tet[i % 4];
      let u = norm([
        tv[0] * a[0] + tv[1] * b[0] + tv[2] * c[0],
        tv[0] * a[1] + tv[1] * b[1] + tv[2] * c[1],
        tv[0] * a[2] + tv[1] * b[2] + tv[2] * c[2],
      ]);
      if (i >= 4) u = randUnit(state);
      state.players.push({
        seat: i,
        u: u,                         // unit vector to the player's feet
        facing: anyPerp(u),           // unit tangent (direction marker)
        target: null,                 // unit vector walk target or null
        moveDir: null,                // tangent of last movement (null if still)
        aiming: false,
        lives: C.LIVES,
        invuln: 0,
        carried: 0,
        alive: true,
        lastThrowT: -99,
        hits: 0,
        throws: 0,
        outAt: -1,
        place: 0,
      });
    }

    // Rocks: each player starts with START_CARRIED in hand, a couple on the
    // ground nearby, the rest scattered at random. Total = rocksPerPlayer * N.
    let id = 0;
    for (let i = 0; i < numPlayers; i++) {
      const pl = state.players[i];
      for (let k = 0; k < rocksPerPlayer; k++) {
        const rock = { id: id++, mode: 'ground', p: [0, 0, 0], v: [0, 0, 0],
          owner: -1, holder: -1, releaseT: 0, timer: 0, mp: null, meteor: false };
        if (k < startCarried) {
          rock.mode = 'held'; rock.holder = i; pl.carried++;
          rock.p = scale(pl.u, R0);
        } else if (k < startCarried + C.START_NEAR_ROCKS) {
          const w = tangentToward(pl.u, randUnit(state));
          const d = (2 + rand(state) * 3) / C.R;
          rock.p = scale(slide(pl.u, w, d)[0], C.R);
        } else {
          rock.p = scale(randUnit(state), C.R);
        }
        state.rocks.push(rock);
      }
    }
    return state;
  }

  function pushEvent(state, ev) {
    ev.seq = ++state.eventSeq;
    ev.t = state.t;
    state.events.push(ev);
    if (state.events.length > C.EVENT_LOG) state.events.shift();
  }

  // Test / tooling helper: put a rock into flight directly (breaks the
  // per-player rock budget, so only use it in worlds built for tests).
  function spawnFlyingRock(state, p, v, owner) {
    const rock = { id: state.rocks.length, mode: 'flying', p: p.slice(), v: v.slice(),
      owner: owner != null ? owner : -1, holder: -1, releaseT: state.t, timer: 0, mp: null, meteor: false };
    state.rocks.push(rock);
    return rock;
  }

  function bodyCentre(pl) { return scale(pl.u, C.R + C.BODY_CENTRE_HEIGHT); }

  function dropRockAt(rock, p) {
    rock.mode = 'ground';
    rock.p = scale(norm(p), C.R);
    rock.v = [0, 0, 0];
    rock.holder = -1;
    rock.meteor = false;
  }

  function knockOut(state, pl) {
    pl.alive = false;
    pl.target = null; pl.aiming = false; pl.moveDir = null;
    pl.outAt = state.t;
    let alive = 0;
    for (const o of state.players) if (o.alive) alive++;
    pl.place = alive + 1;
    // Drop carried rocks around the body so the supply stays conserved.
    for (const rock of state.rocks) {
      if (rock.mode === 'held' && rock.holder === pl.seat) {
        const w = tangentToward(pl.u, randUnit(state));
        dropRockAt(rock, slide(pl.u, w, (0.4 + 0.6 * rand(state)) / C.R)[0]);
      }
    }
    pl.carried = 0;
    pushEvent(state, { type: 'out', seat: pl.seat });
  }

  /*
   * Per-player input (all fields optional, plain data):
   *   target:  [x,y,z] walk to that surface direction; null clears; undefined keeps
   *   walk:    [x,y,z] continuous walk direction (world vector; projected to tangent)
   *   aiming:  boolean (cannot walk while aiming)
   *   face:    [x,y,z] direction to face (cosmetic, e.g. aim direction)
   *   throwDir:[x,y,z] + throwSpeed: number  -> throw one carried rock
   */
  function applyInput(state, pl, inp) {
    if (!inp) inp = {};
    if (inp.target === null) pl.target = null;
    else if (finite3(inp.target)) {
      const tu = norm(inp.target);
      if (len(tu) > 0.5) pl.target = tu;
    }
    pl.aiming = !!inp.aiming;
    if (finite3(inp.face) && len(inp.face) > 1e-6) {
      const f = tangentOf(pl.u, inp.face);
      if (len(f) > 0.5) pl.facing = f;
    }

    if (finite3(inp.throwDir) && Number.isFinite(inp.throwSpeed)) {
      if (pl.carried > 0 && state.t - pl.lastThrowT >= C.THROW_COOLDOWN) {
        const w = tangentOf(pl.u, inp.throwDir);
        if (len(w) > 0.5) {
          const speed = Math.max(C.MIN_THROW_SPEED, Math.min(C.MAX_THROW_SPEED, inp.throwSpeed));
          const rock = state.rocks.find(function (r) { return r.mode === 'held' && r.holder === pl.seat; });
          if (rock) {
            rock.mode = 'flying';
            rock.holder = -1;
            rock.owner = pl.seat;
            rock.p = scale(pl.u, R0);
            rock.v = scale(w, speed);
            rock.releaseT = state.t;
            rock.meteor = false;
            pl.carried--;
            pl.lastThrowT = state.t;
            pl.throws++;
            pl.facing = w;
            pl.aiming = false;
            pl.target = null;
            pushEvent(state, { type: 'throw', seat: pl.seat, rock: rock.id, speed: speed });
          }
        }
      }
    }

    // Walking (not while aiming).
    pl.moveDir = null;
    if (pl.aiming) return;
    const stepAngle = C.WALK_SPEED * C.DT / C.R;
    if (finite3(inp.walk) && len(inp.walk) > 1e-6) {
      pl.target = null;
      const w = tangentOf(pl.u, inp.walk);
      if (len(w) > 0.5) {
        const s = slide(pl.u, w, stepAngle);
        pl.u = s[0]; pl.facing = s[1]; pl.moveDir = s[1];
      }
    } else if (pl.target) {
      const ang = Math.acos(Math.max(-1, Math.min(1, dot(pl.u, pl.target))));
      if (ang <= stepAngle) {
        pl.u = pl.target.slice();
        pl.target = null;
      } else {
        const w = tangentToward(pl.u, pl.target);
        const s = slide(pl.u, w, stepAngle);
        pl.u = s[0]; pl.facing = s[1]; pl.moveDir = s[1];
      }
    }
    // Keep facing tangent after the move.
    pl.facing = tangentOf(pl.u, pl.facing);
    if (len(pl.facing) < 0.5) pl.facing = anyPerp(pl.u);
  }

  function hitPlayer(state, pl, rock) {
    pl.lives--;
    pl.invuln = C.INVULN_TIME;
    const owner = rock.owner;
    if (owner >= 0 && owner !== pl.seat && state.players[owner]) state.players[owner].hits++;
    pushEvent(state, { type: 'hit', seat: pl.seat, by: owner, rock: rock.id, meteor: rock.meteor,
      at: rock.p.slice() });
    dropRockAt(rock, rock.p);
    if (pl.lives <= 0) { pl.lives = 0; knockOut(state, pl); }
  }

  /*
   * Advance the world one fixed step. `inputs` is an array indexed by seat
   * (missing entries mean "no input"). Mutates and returns `state`.
   */
  function step(state, inputs) {
    const dt = C.DT;
    const players = state.players;

    if (!state.over) {
      for (let i = 0; i < players.length; i++) {
        const pl = players[i];
        if (!pl.alive) continue;
        applyInput(state, pl, inputs ? inputs[i] : null);
        if (pl.invuln > 0) pl.invuln = Math.max(0, pl.invuln - dt);
      }
    }

    for (let k = 0; k < state.rocks.length; k++) {
      const rock = state.rocks[k];
      if (rock.mode === 'flying') {
        rockStep(rock.p, rock.v, dt);
        const p = rock.p;
        if (!finite3(p) || !finite3(rock.v)) { dropRockAt(rock, [0, 0, 1]); continue; }
        // Hits (before landing, so a rock skimming into someone's feet still counts).
        if (!state.over) {
          let hit = false;
          for (let i = 0; i < players.length && !hit; i++) {
            const pl = players[i];
            if (!pl.alive || pl.invuln > 0) continue;
            if (rock.owner === i && state.t - rock.releaseT < C.SELF_IMMUNE_TIME) continue;
            const bc0 = pl.u[0] * (C.R + C.BODY_CENTRE_HEIGHT);
            const bc1 = pl.u[1] * (C.R + C.BODY_CENTRE_HEIGHT);
            const bc2 = pl.u[2] * (C.R + C.BODY_CENTRE_HEIGHT);
            const dx = p[0] - bc0, dy = p[1] - bc1, dz = p[2] - bc2;
            if (dx * dx + dy * dy + dz * dz < C.HIT_RADIUS * C.HIT_RADIUS) {
              hitPlayer(state, pl, rock);
              hit = true;
            }
          }
          if (hit) continue;
        }
        const r = len(p);
        if (r <= LAND_R) {
          dropRockAt(rock, p);
          pushEvent(state, { type: 'land', rock: rock.id, at: rock.p.slice() });
        } else if (r > C.ESCAPE_R) {
          rock.mode = 'incoming';
          rock.timer = C.METEOR_DELAY;
          rock.mp = randUnit(state);       // where the meteor will come down
          rock.v = [0, 0, 0];
          pushEvent(state, { type: 'lost', rock: rock.id, mp: rock.mp.slice() });
        }
      } else if (rock.mode === 'incoming') {
        rock.timer -= dt;
        if (rock.timer <= 0) {
          rock.mode = 'flying';
          rock.meteor = true;
          rock.owner = -1;
          rock.releaseT = state.t;
          rock.p = scale(rock.mp, C.R + C.METEOR_START_ALT);
          rock.v = scale(rock.mp, -C.METEOR_START_SPEED);
          rock.timer = 0;
          pushEvent(state, { type: 'meteor', rock: rock.id });
        }
      } else if (rock.mode === 'held') {
        const h = players[rock.holder];
        if (h) rock.p = scale(h.u, R0);
      }
    }

    // Pickups.
    if (!state.over) {
      for (let i = 0; i < players.length; i++) {
        const pl = players[i];
        if (!pl.alive || pl.carried >= C.MAX_CARRY) continue;
        const foot = scale(pl.u, C.R);
        for (let k = 0; k < state.rocks.length && pl.carried < C.MAX_CARRY; k++) {
          const rock = state.rocks[k];
          if (rock.mode !== 'ground') continue;
          if (dist(foot, rock.p) <= C.PICKUP_RADIUS) {
            rock.mode = 'held';
            rock.holder = i;
            rock.mp = null;
            pl.carried++;
            pushEvent(state, { type: 'pickup', seat: i, rock: rock.id });
          }
        }
      }
    }

    state.t += dt;
    state.stepCount++;
    if (!state.over) checkEnd(state);
    return state;
  }

  function checkEnd(state) {
    const players = state.players;
    if (players.length === 0) {
      if (state.t >= state.roundTime) { state.over = true; state.endReason = 'time'; }
      return;
    }
    const alive = players.filter(function (p) { return p.alive; });
    if (players.length > 1 && alive.length <= 1) {
      state.over = true;
      state.endReason = 'last';
      if (alive.length === 1) state.winners = [alive[0].seat];
      else {
        // Everyone left went out in the same step: they share the win.
        const lastT = Math.max.apply(null, players.map(function (p) { return p.outAt; }));
        state.winners = players.filter(function (p) { return p.outAt === lastT; }).map(function (p) { return p.seat; });
      }
    } else if (state.t >= state.roundTime - 1e-9) {
      state.over = true;
      state.endReason = 'time';
      const best = Math.max.apply(null, alive.map(function (p) { return p.lives; }));
      state.winners = alive.filter(function (p) { return p.lives === best; }).map(function (p) { return p.seat; });
    }
    if (state.over) {
      // Places: winners 1st; others by (alive, lives) then by how late they went out.
      const order = players.slice().sort(function (a, b) {
        const wa = state.winners.indexOf(a.seat) >= 0 ? 1 : 0, wb = state.winners.indexOf(b.seat) >= 0 ? 1 : 0;
        if (wa !== wb) return wb - wa;
        if (a.alive !== b.alive) return a.alive ? -1 : 1;
        if (a.lives !== b.lives) return b.lives - a.lives;
        return b.outAt - a.outAt;
      });
      let place = 1;
      for (let i = 0; i < order.length; i++) {
        if (i > 0) {
          const prev = order[i - 1], cur = order[i];
          const same = (state.winners.indexOf(prev.seat) >= 0 && state.winners.indexOf(cur.seat) >= 0) ||
            (prev.alive === cur.alive && prev.lives === cur.lives && prev.outAt === cur.outAt);
          if (!same) place = i + 1;
        }
        order[i].place = place;
      }
      pushEvent(state, { type: 'end', winners: state.winners.slice(), reason: state.endReason });
    }
  }

  function countRocks(state) {
    const c = { ground: 0, held: 0, flying: 0, incoming: 0, total: state.rocks.length };
    for (const r of state.rocks) c[r.mode]++;
    return c;
  }

  // True if any number in the state is NaN/Infinity (for tests and guards).
  function hasNaN(state) {
    for (const pl of state.players) {
      if (!finite3(pl.u) || !finite3(pl.facing) || !Number.isFinite(pl.invuln)) return true;
    }
    for (const r of state.rocks) if (!finite3(r.p) || !finite3(r.v)) return true;
    return !Number.isFinite(state.t);
  }

  // ---------------------------------------------------------------------------
  // 5. Threats: rocks predicted to pass within `radius` of a player's body
  //    centre within `horizon` seconds, assuming the player stands still.
  // ---------------------------------------------------------------------------
  const _tp = [0, 0, 0], _tv = [0, 0, 0];
  function findThreats(state, seat, horizon, radius, out) {
    out = out || [];
    out.length = 0;
    const pl = state.players[seat];
    if (!pl || !pl.alive) return out;
    const bc = bodyCentre(pl);
    const r2max = radius * radius;
    const steps = Math.ceil(horizon / C.DT);
    for (let k = 0; k < state.rocks.length; k++) {
      const rock = state.rocks[k];
      if (rock.mode === 'flying') {
        // Quick reject: in `horizon` seconds a rock moves at most |v|T + G0 T^2 / 2
        // (gravity never exceeds G0 above the surface), so far rocks cannot reach us.
        const sp = len(rock.v);
        const reach = sp * horizon + 0.5 * C.G0 * horizon * horizon + radius;
        const ddx = rock.p[0] - bc[0], ddy = rock.p[1] - bc[1], ddz = rock.p[2] - bc[2];
        if (ddx * ddx + ddy * ddy + ddz * ddz > reach * reach) continue;
        _tp[0] = rock.p[0]; _tp[1] = rock.p[1]; _tp[2] = rock.p[2];
        _tv[0] = rock.v[0]; _tv[1] = rock.v[1]; _tv[2] = rock.v[2];
        let best = Infinity, bestT = 0, bx = 0, by = 0, bz = 0;
        for (let i = 0; i <= steps; i++) {
          if (i > 0) rockStep(_tp, _tv, C.DT);
          const time = i * C.DT;
          const dx = _tp[0] - bc[0], dy = _tp[1] - bc[1], dz = _tp[2] - bc[2];
          const d2 = dx * dx + dy * dy + dz * dz;
          const immune = rock.owner === seat && (state.t - rock.releaseT + time) < C.SELF_IMMUNE_TIME;
          if (!immune && d2 < best) { best = d2; bestT = time; bx = _tp[0]; by = _tp[1]; bz = _tp[2]; }
          const r2 = _tp[0] * _tp[0] + _tp[1] * _tp[1] + _tp[2] * _tp[2];
          if (r2 <= LAND_R * LAND_R || r2 > C.ESCAPE_R * C.ESCAPE_R) break;
        }
        if (best < r2max) {
          out.push({ rock: k, time: bestT, dist: Math.sqrt(best), at: [bx, by, bz],
            vel: rock.v.slice(), meteor: rock.meteor });
        }
      } else if (rock.mode === 'incoming' && rock.timer + METEOR_FALL_TIME < horizon) {
        const ground = scale(rock.mp, C.R);
        const d = dist(ground, scale(pl.u, C.R));
        if (d < radius + C.HIT_RADIUS) {
          out.push({ rock: k, time: rock.timer + METEOR_FALL_TIME, dist: d, at: ground,
            vel: scale(rock.mp, -C.METEOR_START_SPEED), meteor: true });
        }
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // 6. Bots: produce the same plain input a human would.
  // ---------------------------------------------------------------------------
  const BOT = Object.freeze({
    REACTION_MIN: 0.3,          // s before a bot reacts to a threat it noticed
    REACTION_MAX: 0.5,
    THINK_MIN: 0.35,            // s between decisions
    THINK_MAX: 0.55,
    THREAT_HORIZON: 1.5,        // look-ahead for dodging (s)
    THREAT_RADIUS: 1.0,
    THREAT_CHECK_EVERY: 0.1,
    DODGE_TIME: 0.9,            // s spent sidestepping
    AIM_MIN: 0.55,              // s spent visibly aiming before release
    AIM_MAX: 0.95,
    SEARCH_SPEEDS: 12,          // coarse power values searched
    SEARCH_MIN: C.MIN_THROW_SPEED,
    SEARCH_MAX: 7.7,            // drops and near-circular shots
    REFINE_ITERS: 6,
    ACCEPT_MISS: 1.3,           // throw only if the best predicted pass is this close
    SPEED_NOISE: 0.012,         // relative sd of power error
    ANGLE_NOISE: 0.035,         // sd of aim direction error (rad, about 2 degrees)
    TARGET_LEAD_MAX: 1.5,       // s of target movement the bot extrapolates
    GRAB_SECOND_DIST: 3.5,      // fetch a 2nd rock first if one is this close
    APPROACH_STEP: 4,           // units to walk toward a target that is out of reach
    LEADER_WEIGHT: 3,           // preference for targets with more lives
    EVAL_STOP_MARGIN: 4,        // stop evaluating a candidate throw once it is this much past its best pass
    FIRST_THINK_MIN: 0.6,
    FIRST_THINK_MAX: 1.6,
  });

  function createBot(seat, seed, opts) {
    opts = opts || {};
    const bot = {
      seat: seat,
      rng: ((seed >>> 0) * 2246822519 + (seat + 1) * 3266489917) >>> 0,
      skill: opts.skill != null ? opts.skill : 1,   // multiplies aim noise (1 = default)
      nextThink: 0,
      nextThreatCheck: 0,
      plan: null,             // { dir, speed, target } while aiming
      aimUntil: 0,
      dodgeAt: -1,
      dodgeDir: null,
      dodgeUntil: 0,
      goal: null,             // current walk target (unit vector)
    };
    bot.nextThink = BOT.FIRST_THINK_MIN + rand(bot) * (BOT.FIRST_THINK_MAX - BOT.FIRST_THINK_MIN);
    return bot;
  }

  // Where a player will likely be after `tau` seconds (unit vector), from its
  // current movement only, extrapolated at most TARGET_LEAD_MAX seconds.
  function extrapolate(pl, tau) {
    if (!pl.moveDir) return pl.u;
    let d = C.WALK_SPEED * Math.min(tau, BOT.TARGET_LEAD_MAX);
    if (pl.target) d = Math.min(d, surfaceDist(pl.u, pl.target));
    return slide(pl.u, pl.moveDir, d / C.R)[0];
  }

  // Closest predicted pass of a throw (dir, speed) from `me` to player `tg`.
  function evalThrow(me, tg, dir, speed) {
    const ls = launchState(me.u, dir, speed);
    let best = Infinity;
    const bcR = C.R + C.BODY_CENTRE_HEIGHT;
    let lastTau = -1, tu = tg.u;
    predictPath(ls.p, ls.v, {
      duration: 9,
      sampleEvery: 1000000,
      onStep: function (p, time) {
        if (time - lastTau > 0.05) { tu = extrapolate(tg, time); lastTau = time; }
        const dx = p[0] - tu[0] * bcR, dy = p[1] - tu[1] * bcR, dz = p[2] - tu[2] * bcR;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d < best) best = d;
        // Past the closest approach and clearly receding: the rest of this
        // flight cannot beat it (within the 9 s look-ahead), so stop early.
        return d > best + BOT.EVAL_STOP_MARGIN;
      },
    });
    return best;
  }

  function planThrow(bot, state, me, tg) {
    const dir = tangentToward(me.u, tg.u);
    let bestS = BOT.SEARCH_MIN, bestD = Infinity;
    const n = BOT.SEARCH_SPEEDS;
    let step = 0;
    for (let k = 0; k < n; k++) {
      // sqrt spacing: denser near circular speed, where range is most sensitive
      const f = Math.sqrt(k / (n - 1));
      const s = BOT.SEARCH_MIN + (BOT.SEARCH_MAX - BOT.SEARCH_MIN) * f;
      const d = evalThrow(me, tg, dir, s);
      if (d < bestD) { bestD = d; bestS = s; }
    }
    // Local refinement around the best coarse value.
    step = 0.25;
    for (let it = 0; it < BOT.REFINE_ITERS; it++) {
      const lo = Math.max(C.MIN_THROW_SPEED, bestS - step), hi = Math.min(C.MAX_THROW_SPEED, bestS + step);
      const dl = evalThrow(me, tg, dir, lo), dh = evalThrow(me, tg, dir, hi);
      if (dl < bestD) { bestD = dl; bestS = lo; }
      if (dh < bestD) { bestD = dh; bestS = hi; }
      step *= 0.5;
    }
    return { dir: dir, speed: bestS, miss: bestD, target: tg.seat };
  }

  function nearestPickup(state, me, avoid) {
    let best = null, bestD = Infinity;
    for (const r of state.rocks) {
      if (r.mode !== 'ground') continue;
      const d = surfaceDist(me.u, norm(r.p));
      if (avoid && avoid(r)) continue;
      if (d < bestD) { bestD = d; best = r; }
    }
    return best ? { rock: best, d: bestD } : null;
  }

  // Is this ground point near a pending meteor impact?
  function nearMeteor(state, p) {
    for (const r of state.rocks) {
      if (r.mode === 'incoming' && dist(scale(r.mp, C.R), p) < 2) return true;
    }
    return false;
  }

  function chooseTarget(bot, state, me) {
    let best = null, bestCost = Infinity;
    let minLives = C.LIVES;
    for (const o of state.players) if (o.alive && o.seat !== me.seat) minLives = Math.min(minLives, o.lives);
    for (const o of state.players) {
      if (!o.alive || o.seat === me.seat) continue;
      const cost = surfaceDist(me.u, o.u) - BOT.LEADER_WEIGHT * (o.lives - minLives) + rand(bot) * 3;
      if (cost < bestCost) { bestCost = cost; best = o; }
    }
    return best;
  }

  // Returns this step's input for the bot. Pass `out` to reuse an object.
  function botInput(bot, state, out) {
    const me = state.players[bot.seat];
    const input = out || {};
    input.target = undefined; input.walk = undefined; input.aiming = false;
    input.face = undefined; input.throwDir = undefined; input.throwSpeed = undefined;
    if (!me || !me.alive || state.over) return input;
    const t = state.t;

    // 1. Watch for incoming rocks; react after a human-like delay.
    if (t >= bot.nextThreatCheck) {
      bot.nextThreatCheck = t + BOT.THREAT_CHECK_EVERY;
      if (bot.dodgeAt < 0 && t >= bot.dodgeUntil) {
        const threats = findThreats(state, bot.seat, BOT.THREAT_HORIZON, BOT.THREAT_RADIUS);
        if (threats.length) {
          threats.sort(function (a, b) { return a.time - b.time; });
          const th = threats[0];
          // Sidestep perpendicular to the rock's ground track, away from it.
          const vt = tangentOf(me.u, th.vel);
          let n = len(vt) > 0.5 ? norm(cross(me.u, vt)) : tangentToward(me.u, randUnit(bot));
          const off = tangentOf(me.u, th.at);
          if (dot(off, n) > 0) n = scale(n, -1);
          if (th.meteor) n = len(off) > 0.5 ? scale(off, -1) : n; // meteors: just move away
          bot.dodgeDir = n;
          bot.dodgeAt = t + BOT.REACTION_MIN + rand(bot) * (BOT.REACTION_MAX - BOT.REACTION_MIN);
        }
      }
    }
    if (bot.dodgeAt >= 0 && t >= bot.dodgeAt) {
      bot.dodgeAt = -1;
      bot.dodgeUntil = t + BOT.DODGE_TIME;
      bot.plan = null;
      const dir = tangentOf(me.u, bot.dodgeDir);
      bot.goal = slide(me.u, len(dir) > 0.5 ? dir : anyPerp(me.u), C.WALK_SPEED * BOT.DODGE_TIME / C.R)[0];
      input.target = bot.goal;
      input.aiming = false;
      return input;
    }
    if (t < bot.dodgeUntil) { input.aiming = false; return input; }

    // 2. Aiming: hold still, then release.
    if (bot.plan) {
      const tg = state.players[bot.plan.target];
      if (!tg || !tg.alive || me.carried === 0) { bot.plan = null; return input; }
      input.aiming = true;
      input.face = bot.plan.dir;
      if (t >= bot.aimUntil) {
        input.throwDir = bot.plan.dir;
        input.throwSpeed = bot.plan.speed;
        input.aiming = false;
        bot.plan = null;
        bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);
      }
      return input;
    }

    // 3. Decide.
    if (t < bot.nextThink) return input;
    bot.nextThink = t + BOT.THINK_MIN + rand(bot) * (BOT.THINK_MAX - BOT.THINK_MIN);
    const avoid = function (r) { return nearMeteor(state, r.p); };

    if (me.carried === 0) {
      const pk = nearestPickup(state, me, avoid);
      if (pk) { bot.goal = norm(pk.rock.p); input.target = bot.goal; }
      return input;
    }
    if (me.carried < C.MAX_CARRY) {
      const pk = nearestPickup(state, me, avoid);
      if (pk && pk.d < BOT.GRAB_SECOND_DIST) { bot.goal = norm(pk.rock.p); input.target = bot.goal; return input; }
    }
    if (t - me.lastThrowT < C.THROW_COOLDOWN) return input;
    // A host may set bot.mayPlan = false to spread the (costly) throw search
    // over frames; the bot then simply decides again on the next step.
    if (bot.mayPlan === false) { bot.nextThink = t; return input; }
    const tg = chooseTarget(bot, state, me);
    if (!tg) return input;
    const plan = planThrow(bot, state, me, tg);
    bot.plannedAt = t;
    if (plan.miss <= BOT.ACCEPT_MISS) {
      // Imperfect aim: rotate the direction a little and misjudge the power a little.
      const ang = randGauss(bot) * BOT.ANGLE_NOISE * bot.skill;
      const side = norm(cross(me.u, plan.dir));
      plan.dir = norm(add(scale(plan.dir, Math.cos(ang)), scale(side, Math.sin(ang))));
      plan.speed = plan.speed * (1 + randGauss(bot) * BOT.SPEED_NOISE * bot.skill);
      bot.plan = plan;
      bot.aimUntil = t + BOT.AIM_MIN + rand(bot) * (BOT.AIM_MAX - BOT.AIM_MIN);
      bot.goal = null;
      input.target = null;
      input.aiming = true;
      input.face = plan.dir;
    } else {
      // Out of reach: close in a few units.
      const w = tangentToward(me.u, tg.u);
      bot.goal = slide(me.u, w, BOT.APPROACH_STEP / C.R)[0];
      input.target = bot.goal;
    }
    return input;
  }

  return {
    C: C,
    BOT: BOT,
    MU: MU,
    R0: R0,
    LAND_R: LAND_R,
    CIRCULAR_SPEED: CIRCULAR_SPEED,
    ESCAPE_SPEED: ESCAPE_SPEED,
    LAND_LIMIT_SPEED: LAND_LIMIT_SPEED,
    LOST_SPEED: LOST_SPEED,
    METEOR_FALL_TIME: METEOR_FALL_TIME,
    createState: createState,
    step: step,
    rockStep: rockStep,
    predictPath: predictPath,
    classifyOrbit: classifyOrbit,
    launchState: launchState,
    specificEnergy: specificEnergy,
    findThreats: findThreats,
    spawnFlyingRock: spawnFlyingRock,
    countRocks: countRocks,
    hasNaN: hasNaN,
    createBot: createBot,
    botInput: botInput,
    vec: { dot: dot, len: len, norm: norm, cross: cross, add: add, sub: sub, scale: scale, dist: dist,
      tangentToward: tangentToward, tangentOf: tangentOf, slide: slide, surfaceDist: surfaceDist, anyPerp: anyPerp },
    rand: rand,
  };
});
