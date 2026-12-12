# Moonshot: design and architecture

This is the working design for the real game. It records decisions; change it when a decision changes.

## 1. What the game is

Two to four players walk on a tiny planet and throw rocks at each other under real inverse-square gravity. A slow throw drops nearby; a throw at about ring speed circles the planet at head height and keeps coming back; a faster one returns to where it was thrown; too fast and the rock is lost and comes back later as a meteor. Rocks are a conserved, limited supply that must be picked up. Three hits and you are out of the round. Empty seats can be filled by bots.

Goals for the feel: understandable by watching, little reading, hard to master, technical rather than cute. Dark, precise, instrument-like look (see `style.css` tokens). Works with one finger on a phone held sideways and with a mouse on PC.

Hosting: static files on github.io. No game server. No build step: plain JavaScript loaded with classic `<script>` tags, so the folder can be served as-is.

## 2. Rules (v1)

- Planet radius `R = 10`, gravity `g0 = 6` at the surface, inverse-square. Launch height 1.2. Ring speed about 7.32 units/s, escape about 10.35.
- 6 rocks per seat in the world. Carry at most 2. Walk within 0.9 of a rock to pick it up. Walk speed 3 units/s. No walking while aiming.
- A hit costs 1 of 3 lives and gives 1.5 s of invulnerability. A rock cannot hit its thrower for 0.4 s after release.
- A rock beyond `r = 60` is removed and returns 5 s later as a meteor on a random spot, with a warning marker.
- Round: 3 s countdown, then play until one player is left or 180 s pass (most lives wins; ties share the round). 4 s pause, then the next round.
- Match: first to 3 round wins. Seats, colours and round wins persist across rounds; positions, lives and rocks reset.
- Eliminated players spectate until the round ends.
- A player who disconnects is replaced by a bot at once. If the host disconnects, the match ends for everyone (no host migration in v1).

## 3. Architecture

Host-authoritative. One player's browser (the host) runs the only real simulation. Everyone else sends commands and draws what the host reports. Solo play uses exactly the same path with an in-memory link, so there is one code path to keep correct.

```
 input ──> ClientSession ──commands──> Transport ──> HostSession ──> Sim (authoritative)
 render <── view state <──snapshots/events── Transport <── HostSession
```

### 3.1 Files

| File | Role | May use |
|---|---|---|
| `js/sim.js` | Rules and physics. Deterministic, fixed step, seeded random. | nothing (no DOM, timers, `Math.random`, `Date`) |
| `js/bots.js` | Bot decision code, called by the sim for bot seats. | sim only |
| `js/protocol.js` | Message types, protocol version, snapshot encode/decode. | nothing |
| `js/transport.js` | Transports: `MemoryTransport` (solo, tests), `LocalTransport` (BroadcastChannel, two tabs on one machine), `PeerTransport` (PeerJS/WebRTC). | browser APIs, PeerJS |
| `js/host.js` | `HostSession`: owns the sim, seats and lobby; applies commands; emits snapshots and events. | sim, protocol |
| `js/client.js` | `ClientSession`: sends commands; keeps the view state; interpolation, extrapolation, prediction. | sim (read-only helpers), protocol |
| `js/render.js` | three.js scene, camera, effects. Reads view state only. | THREE |
| `js/hud.js` | HUD, radar, lobby and result screens (HTML/CSS). | DOM |
| `js/input.js` | Pointer and keyboard input to commands. | DOM |
| `js/main.js` | Wires everything; screen flow. | all |
| `tests/*.test.js` | Node tests (`node tests/run.js`). | sim, protocol, host, client, MemoryTransport |

`sim.js`, `bots.js`, `protocol.js`, `host.js` and `client.js` must load both in the browser (attaching to one global namespace, `window.Moonshot`) and in Node (`module.exports`). They never read the wall clock or set timers themselves: time and scheduling are passed in, so tests can run a host and several clients in simulated time with simulated lag.

### 3.2 Sim interface

- `Sim.createMatch({ seed, seats, rules })` returns a state object. `seats` is an array of 2-4 entries, each `{ kind: 'human' | 'bot' }`.
- `Sim.step(state, commands)` advances one fixed tick and returns the list of events from that tick.
- Commands (plain data): `{ seat, type: 'walk', target: [x, y, z] }` (unit vector on the sphere), `{ seat, type: 'stop' }`, `{ seat, type: 'throw', dir: [x, y, z], power, seq }` (`dir` is a unit vector in the thrower's horizontal plane; `seq` is the sender's command number, copied onto the rock so the thrower's client can match it).
- Events (plain data): `thrown`, `landed`, `hit`, `pickup`, `eliminated`, `meteorWarn`, `meteorLand`, `phase` (countdown / play / roundEnd / matchEnd, with winners).
- `Sim.setSeatKind(state, seat, kind)` swaps a seat between human and bot mid-match.
- `Sim.snapshot(state)` returns a compact plain object with everything a client needs to draw: tick, phase and timers, round wins, and per player and per rock data. `Sim.applySnapshot(view, snap)` writes it into a client view.
- `Sim.advanceRocks(view, dt)` integrates only the flying rocks of a view with the same integrator the host uses. Clients use it to carry rocks forward between snapshots.
- `Sim.predictPath(...)` (already exists) is used by aiming and by bots.

### 3.3 Messages

All messages are JSON objects with a `t` field. Protocol version is checked on join.

| Direction | `t` | Channel | Purpose |
|---|---|---|---|
| client to host | `hello` | reliable | protocol version |
| host to client | `welcome` | reliable | your seat, lobby state, rules, or a refusal (full, version) |
| host to all | `lobby` | reliable | seats and settings changed |
| host to all | `start` | reliable | match begins |
| client to host | `cmd` | reliable | one command with a sequence number |
| host to all | `snap` | unreliable | snapshot, about 15 per second, with the host tick and the last command number seen from that client |
| host to all | `ev` | reliable | events that the UI must not miss (hits, eliminations, phase changes) |
| both ways | `ping` / `pong` | unreliable | latency and clock offset |
| either | `bye` | reliable | leaving |

### 3.4 Lag handling

- Commands are discrete (walk to a point, throw with a direction and power), so there is no stream of stick input to predict.
- Host clock: each client estimates the offset to the host's tick clock from ping/pong (smallest round trip wins) and keeps a smoothed estimate of "host now".
- Rocks: follow exact gravity once thrown, so a client takes the newest snapshot and integrates the flying rocks forward to "host now" with `Sim.advanceRocks`. When a newer snapshot disagrees, the error is blended out over about 100 ms instead of snapping.
- Other players: drawn about 100 ms in the past, interpolated between the two snapshots around that time.
- Your own player: predicted. A walk command moves your pawn at once on your own screen; the host's position pulls it back gently if they differ, and hard if they differ by more than 0.5.
- Your own throw: a provisional rock leaves your hand immediately. When the host's snapshot shows a rock carrying your command's `seq`, the provisional one is dropped.
- Hits are decided only by the host. With 100 ms of lag a dodge is off by about 0.15 units against a hit radius of 0.75, which is acceptable.

### 3.5 Rooms

- A room code is 4 characters from an unambiguous alphabet (no 0/O, 1/I/L). The host's PeerJS id is `moonshot1-<CODE>`. A link of the form `index.html#CODE` joins directly.
- Up to 4 seats. The host chooses whether bots fill empty seats and presses start. Someone who joins mid-match waits as a spectator and takes over a bot seat at the next round.
- `PeerTransport` uses the public PeerJS broker for introductions only, plus public STUN. There is no TURN relay, so some mobile and corporate networks will fail to connect; the UI must say so plainly when a connection cannot be made. The broker and ICE settings live in one constant block so they can be changed.
- `LocalTransport` (address `?net=local`) connects tabs of one browser through BroadcastChannel. It needs no internet and is used for development and automated checks.

## 4. Testing

- `node tests/run.js` runs every `tests/*.test.js`: physics, rules, snapshot round trip, bots, and a host with several clients over `MemoryTransport` with configurable delay, jitter and loss, all in simulated time.
- Browser checks use `?net=local` with two tabs, and `?demo=1` (bots on every seat) for unattended runs.
- `window.__moonshot` exposes the sessions, the view state, fps and a list of caught errors for checks.
