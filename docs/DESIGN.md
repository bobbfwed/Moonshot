# Moonshot: design and architecture

This is the working design for the real game. It records decisions; change it when a decision changes.

## 1. What the game is

Two to four players walk on a tiny planet and throw rocks at each other under real inverse-square gravity. A slow throw drops nearby; a throw at about ring speed circles the planet at head height and keeps coming back; a faster one returns to where it was thrown; too fast and the rock is lost and comes back later as a meteor. Rocks are a conserved, limited supply that must be picked up. Three hits and you are out of the round. Empty seats can be filled by bots.

Goals for the feel: understandable by watching, little reading, hard to master, technical rather than cute. Dark, precise, instrument-like look (see the tokens at the top of `src/style.css`). Works with one finger on a phone held sideways and with a mouse on PC.

Hosting: static files on github.io. No game server. No build step: plain JavaScript ES modules (`import`/`export`), with three.js loaded as a classic script (global `THREE`). Modules do not load from a double-clicked file, so local play goes through `tools/serve.mjs` (or `play.bat`).

## 2. Rules (v1)

- Planet radius `R = 10`, gravity `g0 = 6` at the surface, inverse-square. Launch height 1.2. Ring speed about 7.32 units/s, escape about 10.35.
- 6 rocks per seat in the world. Carry at most 2. Walk within 0.9 of a rock to pick it up. Walk speed 3 units/s. No walking while aiming.
- A hit costs 1 of 3 lives and gives 1.5 s of invulnerability. A rock cannot hit its thrower for 0.4 s after release.
- A rock beyond `r = 60` is removed and returns 5 s later as a meteor on a random spot, with a warning marker.
- Round: 3 s countdown, then play until one player is left or 180 s pass (most lives wins; ties share the round: every tied leader gets a round win). 4 s pause, then the next round. During the countdown and the pause nobody can move or throw; rocks already in the air keep flying but hit nobody.
- Match: first to 3 round wins. If a round leaves more than one player at the top with 3 or more wins, another round is played; the match ends when one player alone has the most wins and at least 3. Seats, colours and round wins persist across rounds; positions, lives and rocks reset.
- Spawns: 4 players on the corners of a tetrahedron; 2 and 3 players evenly spaced around a great circle; randomly rotated each round.
- Eliminated players stay out until the next round and spectate (the camera follows a living player; tapping a player chip switches).
- A player who disconnects is replaced by a bot at once. If the host disconnects, the match ends for everyone (no host migration in v1).
- Rules that a host may change (within limits): round wins, round time, lives, countdown, round-end pause, rocks per seat, rocks held at the start (`DEFAULT_RULES` and `RULE_LIMITS` in `src/sim/constants.js`).

## 3. Architecture

Host-authoritative. One player's browser (the host) runs the only real simulation. Everyone else sends commands and draws what the host reports. Solo play uses exactly the same path with an in-memory link, so there is one code path to keep correct.

```
 input ──> ClientSession ──commands──> connection ──> HostSession ──> sim (authoritative)
 render <── view state <──snapshots/events── connection <── HostSession
```

The host has no seat of its own: the person at the host's screen plays through a `ClientSession` joined over a memory link, like everyone else.

### 3.1 Files

The layout mirrors the owner's other games ("No Receipt No Mercy", "towers-and-tunnels").

| Path | Role | May use |
|---|---|---|
| `src/sim/constants.js` | All tuning numbers, rule defaults and limits, derived orbital speeds. | nothing |
| `src/sim/vec.js` | Seeded random numbers and 3-vector helpers. | nothing |
| `src/sim/physics.js` | The rock integrator, path predictor, orbit classifier, threat finder. | nothing |
| `src/sim/bots.js` | Bot decision code, called by the sim for bot seats. | sim only |
| `src/sim/sim.js` | Match, rounds, commands, `step()`. Deterministic, fixed step, seeded random. | nothing (no DOM, timers, `Math.random`, `Date`) |
| `src/sim/snapshot.js` | Snapshot encode, `applySnapshot`, `advanceRocks`. | sim only |
| `src/sim/index.js` | Re-exports the above; import from here. | |
| `src/net/protocol.js` | Message constructors, protocol version, checks for every arriving message and snapshot. | sim |
| `src/net/transports.js` | Connections (ported `makeConn`/`memoryPair`) plus the fast lane and `memoryLink`. Next round: `hostLocal`/`joinLocal` (BroadcastChannel) and `hostOnline`/`joinOnline` (PeerJS). | browser APIs, PeerJS |
| `src/net/clock.js` | A clock and job queue with no real timers (pretend time in tests, the game clock in the page). | nothing |
| `src/net/emitter.js` | Small event emitter for the sessions (ported). | nothing |
| `src/net/host.js` | `HostSession`: owns the sim, seats and lobby; checks and applies commands; sends snapshots and events. | sim, protocol |
| `src/net/client.js` | `ClientSession`: sends commands; keeps the view state; interpolation, extrapolation, prediction. | sim (read-only helpers), protocol |
| `src/render/render.js` | three.js scene, camera, effects. Reads the view only. | THREE |
| `src/ui/hud.js`, `src/ui/radar.js` | HUD panels and the radar (HTML/CSS, canvas 2D). | DOM |
| `src/ui/input.js` | Pointer and keyboard input to commands. | DOM |
| `src/ui/dom.js` | `h()` and friends (ported). | DOM |
| `src/main.js` | Wires everything; page options; frame loop; `window.__moonshot`. | all |
| `src/version.js` | `VERSION`, `RELEASE`, `versionText()` (shown in the help panel). | nothing |
| `test/*.test.js` | Node tests (`npm test`, which runs `node --test`). | sim, protocol, sessions, transports |
| `tools/serve.mjs`, `tools/realshot.mjs`, `play.bat` | Local server, headless Edge screenshots, double-click start (ported). | Node |

Nothing under `src/sim` or `src/net` reads the wall clock or sets timers: time and scheduling are passed in (`clock` functions, `createScheduler`), so tests run a host and several clients in pretend time with pretend lag.

### 3.2 Sim interface

- `createMatch({ seed, seats, rules })` returns a state object. `seats` is an array of 2-4 entries, each `{ kind: 'human' | 'bot' }` (physics tests may pass fewer). `rules` overrides `DEFAULT_RULES` (clamped to `RULE_LIMITS`).
- `step(state, commands)` advances one fixed tick (`C.DT` = 1/120 s) and returns the list of events from that tick.
- Commands (plain data, applied in order, only during play, only for living players in human seats):
  - `{ seat, type: 'walk', target: [x, y, z] }` (unit vector on the sphere)
  - `{ seat, type: 'stop' }` (stops walking and aiming)
  - `{ seat, type: 'aim', dir: [x, y, z] }` (stand still and face that way; others see the aim). Added in this round: the toy showed aiming to everyone, and with discrete commands it needs its own command. It is cleared by walk, stop and throw.
  - `{ seat, type: 'throw', dir: [x, y, z], power, seq }` (`dir` is a unit vector in the thrower's horizontal plane; `power` is the speed in u/s, 2.5 to 12; `seq` is the sender's command number, copied onto the rock so the thrower's client can match it). A throw that arrives during the 0.25 s cooldown waits up to 0.5 s for it, so a release is never lost.
- Events (plain data, each with `type` and `tick`): `thrown` {seat, rock, seq, speed}, `landed` {rock, at}, `hit` {seat, by, rock, meteor, at, lives}, `pickup` {seat, rock}, `eliminated` {seat, place}, `meteorWarn` {rock, at, delay}, `meteorLand` {rock, at}, `phase` {phase: countdown / play / roundEnd / matchEnd, round, winners, reason, matchWinners}.
- `setSeatKind(state, seat, kind)` swaps a seat between human and bot mid-match.
- `snapshot(state)` returns a compact array (format in 3.3.1). `applySnapshot(view, snap)` writes it into a client view (`createView()`), reusing its objects.
- `advanceRocks(view, dt)` carries a view's rocks forward with the host's integrator: flying rocks follow gravity (in steps of at most `C.DT`), a lost rock's meteor timer runs down and its meteor starts on time, held rocks stay at the hand. Hits are left to the host.
- `predictPath(...)` is used by aiming and by bots. `findThreats(stateOrView, seat, ...)` by bots and the radar.
- Bot throw searches are limited to one per tick inside the sim (it was per frame in the toy), so the simulation stays deterministic.
- `hashState(state)` for determinism checks.

### 3.3 Messages

All messages are JSON objects with a `t` field. The protocol version (`PROTOCOL` in `src/net/protocol.js`) is checked on hello. Every arriving message is checked (`checkFromClient`, `checkFromHost`) and reduced to a clean copy of the fields it should have; anything malformed or out of range is dropped, never thrown on.

| Direction | `t` | Lane | Fields | Purpose |
|---|---|---|---|---|
| client to host | `hello` | reliable | `v`, `name`, `spectate` | protocol version; `spectate: true` only ever watches |
| host to client | `welcome` | reliable | `v`, `ok`, `you`, `lobby`, `rules`, `started` or `ok: false`, `why` | your seat (-1 watching), lobby, rules, or a refusal (`full`, `version`) |
| host to all | `lobby` | reliable | `you`, `seats` [{kind: open/human/bot, name}], `botsFill`, `started` | seats or settings changed (personalised `you`) |
| host to all | `start` | reliable | `you`, `rules`, `seats` | a match begins (also a restart); clients reset their view and clock |
| client to host | `cmd` | reliable | `seq`, `seat`, `type`, `target` / `dir`, `power` | one command; the host checks `seat` is the sender's own, drops repeats and limits the rate |
| host to all | `snap` | fast | `k` tick, `a` last command number applied from you, `at` the tick it took effect, `z` dropped host time (ms), `s` snapshot | about 15 per second (every 8 ticks) |
| host to all | `ev` | reliable | `k`, `e` [events] | the events of one tick, when there are any |
| client to host | `ping` | fast | `c` client time | |
| host to client | `pong` | fast | `c`, `h` host time (ms), `z` | latency and clock offset |
| either | `bye` | reliable | | leaving |

Host time is the match's simulation time: tick 0 is the moment the host starts the match, and tick `k` is at `k / 120` s. If the host falls more than half a second behind (a frozen tab) it drops the missed time and counts it in `z`, which clients use to keep their clock estimate right.

#### 3.3.1 Snapshot format

A snapshot is a plain array, rounded so it stays small (typically about 1 KB as JSON; at most about 1.9 KB for 4 players and 24 rocks, all in the air):

```
[SNAP_VERSION, tick, phase, phaseEndTick, round, playStartTick, winnersMask, reason,
 matchWinnersMask, players, rocks]
phase: 0 countdown, 1 play, 2 roundEnd, 3 matchEnd.  reason: 0 none, 1 last, 2 time.
masks: bit s set for seat s.  phaseEndTick: end of countdown / round time limit / pause; -1 none.
players[i] = [flags, lives, carried, wins, hits, place, invuln,
              ux, uy, uz, fx, fy, fz, (tx, ty, tz if flags & 8), (aimPower if flags & 16)]
  flags: 1 alive, 2 aiming, 4 bot seat, 8 has a walk target, 16 aim power follows (bots only).
  u feet, f facing, t walk target: unit vectors to 4 decimals. invuln, aimPower: 2 decimals.
rocks[k] (k = rock id):
  [0, x, y, z]                           on the ground (3 decimals)
  [1, holder]                            held (drawn at the holder's hand)
  [2, x, y, z, vx, vy, vz, owner, seq]   thrown, in flight (3 decimals; seq modulo 65536)
  [3, mx, my, mz, timer]                 lost; its meteor falls at m in `timer` s
  [4, x, y, z, vx, vy, vz]               a meteor, falling
```

A bot's aim power is sent so spectators (and the demo) can draw the dotted path of the bot they watch.

#### 3.3.2 Connections

Transports follow the owner's earlier games (`src/net/transports.js` there): every transport produces the same connection object, and a session never sees anything else.

```
conn.send(obj)       JSON-safe object to the other side: reliable and in order; big ones are cut into parts
conn.sendFast(obj)   the fast lane: may be late, out of order or lost (snapshots, pings). A transport
                     without one sends it like send(); a message too big for one piece goes reliably.
conn.close()
conn.onmessage = fn  each object received (either lane)
conn.onclose = fn    once, when the link is lost
conn.open
```

- The host is given one connection per player (`host.accept(conn)`); a player is given one connection to the host (`new ClientSession(conn, { clock, name, spectate })`). A player joining is a new connection, leaving is its `onclose`; a failure to connect is the transport's own error (a rejected promise) before any connection exists.
- `memoryPair()` (ported unchanged) links two connections in one page, delivering at once.
- `memoryLink({ now, at, delay, jitter, loss, seed }).pair()` links two connections through pretend time: reliable messages arrive after `delay` plus or minus `jitter` ms and never overtake each other; fast messages also vary and are lost with chance `loss`. Solo play uses it (with `?lag=`), and so do the session tests.
- Next round: `hostLocal`/`joinLocal` and `hostOnline`/`joinOnline` are to be ported from the same file almost verbatim. PeerJS gives a reliable channel only, so `sendFast` falls back to `send` there unless a second, unreliable data channel is opened. Neither session assumes anything about the transport beyond the connection object; the host's and client's clocks are passed in (`performance.now`-based in the page).

### 3.4 Lag handling

- Commands are discrete (walk to a point, aim, throw with a direction and power), so there is no stream of stick input to predict.
- Host clock: each client pings (every 100 ms at first, then every 400 ms) and keeps the last 32 results; its estimate of the offset to host time is the average of the 4 with the shortest round trips. The offset it uses slews toward the estimate (and jumps if more than 150 ms off).
- Rocks: follow exact gravity once thrown, so a client takes the newest snapshot and integrates the flying rocks forward to "host now" with `advanceRocks`. When a newer snapshot disagrees, the difference is kept as a correction that fades with a 35 ms time constant (gone in about 100 ms) instead of snapping. To measure the difference fairly, the view is first brought to the present with the old data, then rebuilt from the new snapshot.
- Other players: drawn 100 ms in the past, interpolated between the two snapshots around that time. When no snapshot that new has arrived yet, they are walked on along their known walk target (at most 0.5 s), which is exact unless they changed course; corrections fade over about 100 ms.
- Your own player: predicted. Your commands that the host has not applied yet are replayed on top of its latest position, each at the time the host will apply it (the delay is measured from the `a`/`at` fields of snapshots), and the result is carried forward to when a command sent now would take effect. Differences fade gently (120 ms time constant) and snap if more than 0.5 units.
- Your own throw: a provisional rock leaves your hand immediately. When a snapshot shows a rock carrying your command's `seq`, the provisional one is dropped in that same frame and the host's rock is drawn from where the provisional one was, blending onto its true path (90 ms time constant); the trail carries over. If the host answers the command without such a rock (refused, or already down), the provisional rock goes.
- Hits are decided only by the host.
- Measured (test/session.test.js, 1 host + 3 clients, 60 s of scripted play, 20% jitter, 5% of fast messages lost; 95th percentiles):

| One-way delay | Rocks vs host truth | Other players vs host 100 ms earlier | Own player | Clock offset |
|---|---|---|---|---|
| 0 ms | 0.001 | 0.001 | 0.025 | 0.0 ms |
| 80 ms | 0.024 | 0.025 | 0.037 | 3.5 ms |
| 200 ms | 0.083 | 0.275 (0.026 when no change of course is still in flight) | 0.107 | 11.7 ms |

  Every throw made exactly one host rock and no rock was ever drawn twice. At 200 ms one-way delay the host's data for "100 ms ago" arrives about 100 ms after that moment would be drawn, so other players cannot be interpolated at all there; they are walked on along their known course and a change of course shows up late. That misses the 0.15 target (0.275); everything else is within it. Drawing them further in the past would make them agree with each other but disagree more with the rocks, which are drawn at host time; this was left as designed. Your own rock just after its hand-over is ahead of the host's by about the one-way delay (0.56 units at 200 ms) and blends back within about 0.2 s.

### 3.5 Rooms

- A room code is 4 characters from an unambiguous alphabet (no 0/O, 1/I/L). The host's PeerJS id is `moonshot1-<CODE>`. A link of the form `index.html#CODE` joins directly.
- Up to 4 seats. The host chooses whether bots fill empty seats and presses start (`host.setBotsFill`, `host.start`). Someone who joins mid-match waits as a spectator and takes over a bot seat at the next round's countdown.
- `hostOnline`/`joinOnline` use the public PeerJS broker for introductions only, plus STUN (and the owner's relay, as in the earlier game). Some mobile and corporate networks may still fail to connect; the UI must say so plainly when a connection cannot be made. The broker and ICE settings live in one constant block so they can be changed.
- `hostLocal`/`joinLocal` (address `?net=local`) connect tabs of one browser through BroadcastChannel. They need no internet and are used for development and automated checks.

## 4. Testing

- `npm test` (which runs `node --test`) runs every `test/*.test.js`: the toy's physics tests, rules (seats, spawns, round and match flow, elimination, seat swaps, determinism), snapshots (round trip, size, `advanceRocks` accuracy), protocol checks against malformed and illegal messages, transports, and a host with three clients over `memoryLink` at 0, 80 and 200 ms with jitter and loss, in pretend time. The session test prints its measurements.
- Browser checks run against `node tools/serve.mjs` (modules do not load from `file://`): `tools/realshot.mjs` for screenshots and page errors, `?demo=1` (bots on every seat) for unattended runs, `?lag=` for lag in solo play, and next round `?net=local` with two tabs.
- `window.__moonshot` exposes `host`, `client`, `view` (getter), `fps`, `errors` (caught page errors), plus `restart()`, `input`, `render` and frame counters for checks.
