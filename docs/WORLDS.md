# Moonshot: worlds

A world is the ball everyone stands on: its size and gravity, its ground (hills, ridges, craters,
trenches), the cover on it (boulders and walls), its hazard ground (lava, ice, dust) and, on one
world, a moon. Every world is made from just two things, an **id** (which preset) and a **seed**
(which variation of it), the same way in every browser, so a host only has to send those two.
The code is in `src/sim/worlds.js` (the presets and `createWorld`) and `src/sim/terrain.js` (the
ground itself, the walking grid and paths).

## 1. The presets

| id | Name | Radius | Gravity | Ring speed | Ground | Suits |
|---|---|---|---|---|---|---|
| `standard` | Standard | 10 | 6 | 7.32 | 8-10 gentle hills, 1-2 shallow craters, 4-6 boulders | 2-4 |
| `pebble` | Pebble | 7 | 5 | 5.47 | 3-4 deep craters, a few low hills, 1-2 boulders | 2-3 |
| `giant` | Giant | 16 | 5 | 8.63 | 3 mountain ranges, each 3 ridges with 2 passes; hills; 3-5 boulders | 4-8 |
| `rift` | Rift | 10 | 6 | 7.32 | 2-3 long deep trenches, 3-4 walls, low hills | 2-4 |
| `cinder` | Cinder | 12 | 5.5 | 7.75 | 2-3 lava seas (about a quarter of the ground) in shallow basins, 3 ridges, 2-3 boulders | 2-6 |
| `frost` | Frost | 12 | 5.5 | 7.75 | 3 ice plains (about 40% of the ground), 3-4 dust patches, 6-8 boulders, low hills | 2-6 |
| `twin` | Twin | 10 | 6 | 7.32 | light hills, 2 boulders, and a moon | 2-4 |

`WORLD_INFO` (exported from `src/sim/index.js`) lists each preset's id, name, a one-line
description and the players it suits, in menu order, for a lobby. A hidden test world, `flat`, is
the old smooth sphere (radius 10, gravity 6, nothing on it).

A match picks its world with two rules: `world` (an id; default `standard`) and `worldSeed` (any
whole number; default 1). In solo play the page options `?world=<id>` and `?wseed=<n>` set them
(the world seed defaults to `?seed`).

## 2. What a world is

`createWorld(id, seed)` returns a plain object. The description (what a generator makes):

| Field | Meaning |
|---|---|
| `id`, `seed`, `name` | which preset, which variation, its display name |
| `radius` | the radius of level ground (units) |
| `g0` | gravity on level ground (units/s²); it falls off with the square of the distance |
| `players` | `[fewest, most]` players the world suits |
| `palette` | colours for drawing: `ground`, `low`, `high`, `cover`, `lava`, `ice`, `dust`, `atmo` (the rim glow), `moon` |
| `features` | the ground's shape: a list of peaks, ridges, craters and trenches (section 3) |
| `cover` | boulders and walls (section 4) |
| `zones` | lava, ice and dust patches (section 5) |
| `moon` | `null`, or the moon (section 6) |

What follows from the description (worked out by `createWorld`):

| Field | Meaning |
|---|---|
| `mu` | `g0 × radius²`, the strength of gravity |
| `r0` | `radius + 1.2`: where a throw from level ground leaves the hand |
| `ring` | ring speed, `√(mu / r0)`: a throw at this speed from level ground circles the world at hand height |
| `escape` | `√(2 mu / r0)` |
| `landLimit` | the fastest throw from level ground that still comes down somewhere else |
| `lost` | the slowest throw that flies past radius 60 and is lost (it returns later as a meteor) |
| `minThrow`, `maxThrow` | the throw range: about 0.34 and 1.64 times ring speed (2.5 and 12 on the standard world) |
| `period` | one lap at ring speed (s) |
| `maxH` | the highest any ground can be |
| `meteorFall` | how long a meteor takes to fall |
| `terrain` | compiled features and the cell lists (section 7) |
| `nav` | the walking grid (section 8) |
| `ringShare` | the share of great circles a ring shot can follow all the way round |

Every speed in the game comes from these: the power gauge's marks, the throw range, the
computer players' searches. Nothing assumes radius 10 or gravity 6.

## 3. Heights

The ground's height (units above `radius`) at a direction `u` is the sum of the features near it,
clamped to between -2.5 and +5. Each feature only reaches a short way, so a height looks at one or
two of them. All distances are in units measured along the ground.

| Feature | Fields | Shape |
|---|---|---|
| peak | `at`, `radius`, `height` | `height × (1 - x²)²` where `x` is the distance from the centre over the radius |
| ridge | `from`, `to`, `width`, `height` | the same profile across a great-circle arc from `from` to `to`, `width` from its centre line to its foot, with rounded ends |
| crater | `at`, `radius`, `depth`, `rim` | a bowl with a flat floor (45% of the radius) sinking to `-depth`, and a raised rim of height `rim` around its edge |
| trench | `from`, `to`, `width`, `depth` | along an arc: a flat floor at `-depth` (40% of the width), smooth sides |

Why heights matter:

- A ring shot thrown from level ground flies 1.2 above `radius`, so ground higher than about 0.85
  on its path stops it (a rock lands when its centre is within 0.35 of the ground). Ridges and
  peaks of 2 to 4 are walls; a ring has to go through a pass.
- A player standing 1.5 or more below level ground is under a ring shot: craters and trenches 1.5
  to 2 deep are shelters.
- A throw leaves the hand 1.2 above the ground the thrower stands on, level with the world's
  centre (not with the slope), so throws from high ground fly further, and throws from a pit fly
  into its rim.
- Walkers are slowed uphill (to 40% at worst) and speed up a little downhill (at most 15%).
  Slopes never stop anyone.

## 4. Cover

Boulders and walls are solid. They are steep features in the height sum (so a rock flying into
one stops there, and the aim preview shows it), and nobody can walk on them.

| Cover | Fields | Shape |
|---|---|---|
| boulder | `at`, `radius` (0.7-1.1), `height` (1.4-2.2) | a steep-sided disc |
| wall | `from`, `to`, `thickness` (0.5), `height` (2.2) | a thin arc |

A rock that comes down on top of cover falls to its foot (the nearest free ground), so it can be
picked up. They are drawn with their own meshes.

## 5. Hazard ground

A zone is a blob: `type` (`lava`, `ice` or `dust`), `at`, `radius`, and a `wobble` (0 to about
0.2) with `waves` that make its edge irregular. Where zones overlap, lava wins over dust, and dust
over ice.

- **Lava** cannot be walked on. A rock that lands in it is lost and comes back as a meteor 5
  seconds later, like a rock thrown too fast (the number of rocks never changes).
- **Ice**: walkers keep their momentum. Their velocity changes at most 2.2 units/s², so they turn
  slowly, slide past their target, and slide on after a stop (about 2 units from full speed).
- **Dust**: walking is at 55% speed. A rock lying on dust is half buried: picking it up takes 0.6
  s of standing within reach (a small ring fills to show it).

## 6. The moon

`moon: { radius, orbit, phase, e1, e2 }` (the twin world: radius 2, orbit 24). It circles the
planet in the plane of the unit vectors `e1` and `e2`; its position is a pure function of sim
time, with the period from Kepler's law (`2π √(orbit³ / mu)`, about 30 s on Twin). It pulls rocks
with 4% of the planet's strength, so long shots bend when they pass it. A rock that hits it is
lost and comes back as a meteor. Walkers ignore it.

## 7. One flight test for everything

The simulation, the aim preview, the computer players' searches, the threat warning and every
browser carrying rocks forward between snapshots use one integrator (`rockStep`, with the moon's
pull when there is one) and one contact test (`rockContact`): ground (cover included), lava, the
moon, or the escape radius. The ground is only looked at when a rock is low enough to touch it. A
grid of cells over the sphere (6 × 16 × 16) lists which features can reach each cell and the
highest the ground can be there, so most checks look at nothing at all.

## 8. Walking and paths

A walk command to a point goes by a path: straight there if that is clear; otherwise over a
coarse grid of the world (a subdivided icosahedron, 642 points, about 1.4 to 2.2 units apart),
whose edges are weighted by distance, climbing, dust and ice, with cover and lava (and 0.4 units
around them) left out. The route is then shortened by skipping corners that can be walked past in
a straight line. A target on cover or lava moves to the nearest free point. A path round
something is planned again every 8 steps from the position rounded as a snapshot rounds it, so a
player's own browser, which predicts his walking with the same code, plans the same path. People
and computer players use the same paths.

## 9. Making a world: checks and spawns

`createWorld` runs the preset's generator with a random-number generator seeded from the id and
seed, then checks the result, trying again with a derived seed (at most 10 times) until:

- nearly all free ground (92%) is one connected walkable region, so everyone can reach everyone;
- at least `ringMin` of 48 spread great circles can carry a ring shot all the way round;
- on Cinder, lava covers 19-32% of the ground; on Frost, ice covers 30-50%.

Spawns use the usual patterns (opposite for 2, a triangle for 3, a tetrahedron for 4, spread
evenly for 5-8), turned at random until every spawn is on free ground at least 1.2 from cover and
lava, between 0.6 below and 0.9 above level ground, off hazard ground, and with a ring line open
in at least one direction. Starting rocks and meteors only come down on free ground in the main
region.

## 10. Adding a preset

Add an entry to `WORLD_DEFS` in `src/sim/worlds.js`:

```js
dunes: {
  name: 'Dunes', blurb: 'one line for the lobby', radius: 11, g0: 5.5, players: [2, 4], ringMin: 0.3,
  palette: { ground: 0x3A3428, low: 0x2C2820, high: 0x5A5040, cover: 0x6E6450, lava: 0xFF6A2A, ice: 0x9FC4DC, dust: 0x9A9078, atmo: 0xFFC27A },
  generate(g, w) {
    // g: the seeded random-number generator (use rand(g), randUnit(g) or the helpers in worlds.js).
    // w: the world being made: push onto w.features, w.cover and w.zones; set w.moon if wanted.
    w.zones.push({ type: 'dust', at: randUnit(g), radius: 5, wobble: 0.2 });
    w.features.push({ type: 'ridge', from: randUnit(g), to: randUnit(g), width: 2, height: 1.5 });
  },
},
```

Keep `ringMin` low enough that the generator usually passes the first time (world creation should
stay well under 60 ms), and run `npm test`: `test/worlds.test.js` checks every preset for seeds 1
to 20 (heights, spawns, paths between spawns, ring shots, and all-bot matches that must end with
nobody stuck). `registerWorld(id, def)` adds a hidden world at run time (the tests use it).

## 11. Tuning numbers

| What | Value | Where |
|---|---|---|
| Height range | -2.5 to +5 | `TERRAIN.H_MIN`, `H_MAX` |
| Crater floor / rim width | 45% / 40% of the radius | `TERRAIN.CRATER_FLOOR`, `CRATER_RIM_W` |
| Trench floor | 40% of the width | `TERRAIN.TRENCH_FLOOR` |
| Paths keep clear of cover and lava by | 0.4 | `TERRAIN.NAV_MARGIN` |
| Path cost: per unit climbed / dust / ice | +1.5 / ×1.82 / ×1.25 | `TERRAIN.SLOPE_COST`, `DUST_COST`, `ICE_COST` |
| Throw range | 0.34 to 1.64 × ring speed | `C.THROW_MIN_RING`, `THROW_MAX_RING` |
| Walking speed | 3 units/s | `C.WALK_SPEED` |
| Uphill / downhill | × (1 - 0.9 × rise per unit), at least 0.4 / × (1 + 0.3 × fall per unit), at most 1.15 | `C.SLOPE_UP`, `SLOPE_FLOOR`, `SLOPE_DOWN`, `SLOPE_CEIL` |
| Dust walking speed | 55% | `C.DUST_SPEED` |
| Digging out a rock on dust | 0.6 s | `C.DIG_TIME` |
| Ice: most change of velocity | 2.2 units/s² | `C.ICE_ACCEL` |
| Moon's pull | 4% of the planet's | `C.MOON_MU_SHARE` |
| Paths planned again every | 8 steps | `C.REPLAN_EVERY` |
| Spawn clearance / height band | 1.2 / -0.6 to +0.9 | `SPAWN` in `src/sim/sim.js` |

Measured with all-bot matches (4 players, 20 matches per world, first to 3 round wins):

| World | Average round | Hits per minute | Throws at ring speed or faster | Rocks lost per minute | Rounds ended by the clock |
|---|---|---|---|---|---|
| (old smooth sphere) | 73 s | 8.6 | 34% | 0 | 0% |
| standard | 81 s | 7.7 | 30% | 0 | 1% |
| pebble | 50 s | 12.7 | 25% | 0 | 0% |
| giant | 93 s | 6.6 | 38% | 0 | 7% |
| rift | 67 s | 9.3 | 33% | 0 | 0% |
| cinder | 72 s | 8.8 | 38% | 2.3 | 2% |
| frost | 76 s | 8.3 | 36% | 0 | 0% |
| twin | 98 s | 6.4 | 32% | 0.02 | 4% |
