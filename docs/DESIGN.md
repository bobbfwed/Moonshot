# Moonshot: design and architecture

This is the working design for the real game. It records decisions; change it when a decision changes.

## 1. What the game is

Two to eight players walk on a tiny planet and throw rocks at each other under real inverse-square gravity. A slow throw drops nearby; a throw at about ring speed circles the planet at head height and keeps coming back; a faster one returns to where it was thrown; too fast and the rock is lost and comes back later as a meteor. Rocks are a conserved, limited supply that must be picked up. In Last One Standing three hits and you are out of the round; in Respawn a hit player comes back after a moment and hits score points. Free-for-all or two teams. Empty seats can be filled by bots of three strengths.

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
- A player who disconnects is replaced by a bot at once; the bot keeps his lives and round wins, and he takes the seat back at once if he returns (see 3.5). If the host disconnects, the room ends for everyone (no host migration in v1).
- Rules that a host may change (within limits): round wins, round time, lives, countdown, round-end pause, rocks per seat, rocks held at the start, the world and its seed, the mode, teams, Respawn's match time and score target (`DEFAULT_RULES` and `RULE_LIMITS` in `src/sim/constants.js`).

### 2.1 Modes (0.0.06)

Modes are data (`src/sim/modes.js`: `MODES`, `POINTS`); `src/sim/sim.js` keeps one small table of functions per mode (`MODE_RULES`: what a hit does, how the end is found).

- **Last One Standing** (`lms`): the rules above.
- **Respawn** (`respawn`): one period of `rules.matchTime` s (lobby: 180, 300, 480) after a 3 s countdown; `round` stays 1. A hit player vanishes (`alive` false, `respawnT` = 3 s), drops his carried rocks where he was hit (as a knockout does), and comes back at the point of good ground (free, on the main walkable region, level enough, no hazard zone; the walking grid's nodes) farthest from every other player in play, preferring points at least `C.RESPAWN_FAR` (5 units) away from everyone and then away from the ground below flying rocks and meteor targets; he is unhittable for 2 s and empty-handed. No lives are lost. Points (`POINTS`): +1 to the thrower for a hit on someone else (on the other team), -1 for a hit on yourself, -1 for a hit on a team-mate, 0 for a meteor or a rock nobody threw. The match ends when a side (a player, or a team) reaches `rules.scoreTarget` (lobby: 10, 15, 20, or 0 for none), or the clock runs out with one side ahead; a tie at the clock is sudden death (`state.sudden`, no time limit): the first moment one side leads alone ends it. End reasons: `target`, `time`, `sudden`. Places by side score, then own score.
- **Teams** (`rules.teams`, either mode): each seat's team (0 = A, shown as a ring; 1 = B, shown as a diamond) comes with the seats (`createMatch` seats `{ kind, team, level }`). Rocks hurt everyone, team-mates included. Last One Standing: a round ends when at most one team has anyone standing; every member of the winning team gets the round win; on time, the most lives left per team wins; the match goes to the first team at the top with enough round wins. Respawn: a team's score is its members' scores added up. Uneven teams are allowed; the lobby refuses to start with an empty team.

### 2.2 Computer players' levels (0.0.06)

`LEVELS` in `src/sim/bots.js` (easy, normal, hard) is plain data: reaction delay and the share of threats it reacts to, time between decisions and the rest after each throw (how often it throws), aiming time, aim error (direction and power), how much of a target's movement it allows for, whether it tries ring shots (the long way round, and near-circular speeds) and runs for shelter, and how it picks targets. Every level: never aims at a team-mate and drops a throw whose predicted path passes within 1.6 of one; prefers whoever last threw at it or hit it (for 12 s); spreads its attention (each throw at a target counts against it, fading); avoids piling onto a target another computer player is already aiming at; and gives less weight to a player who has thrown nothing for 10 s (a passive player is dealt with after those in the fight). Nothing looks at whether a seat is a person. Calibrated in `test/levels.test.js` (fixed seeds): over 200 one-against-one rounds on standard, hard beats normal 74.0% and normal beats easy 73.5%; a person who stands still beside three computer players takes three hits on average after 129.7 s (easy), 85.5 s (normal), 49.3 s (hard), over 40 trials. Each computer seat has its own level (host's lobby, default normal); solo play has one for all.

### 2.3 Moves and rock kinds (0.0.07)

- **Jump** (`src/sim/walk.js`, so the host and your own client's prediction run the same code): hold to charge (0.7 s for full), let go to leap. The upward speed lifts the feet `C.JUMP_APEX` (1.75) above the ground on every world, worked out exactly for inverse-square gravity from the feet's radius (4.1 on standard); the forward speed is the walking velocity plus up to `C.JUMP_CHARGE_SPEED` (4) along the heading (the way you walk, or face when still); the forward part is cut so the whole speed stays under 85% of the world's ring speed (on standard a full charge from a walk gives 4.6 forward; on pebble, where the upward speed alone is 76% of ring speed, a jump carries at most 2 forward). In the air a player is a body under the planet's gravity alone (`rockStep` without the moon), with feet `fp` and velocity `fv`; `gh` is then the feet's height above the radius, so the hand and the body centre follow him up. He cannot walk, turn or jump again; he can throw (from the hand, horizontally there; the rock does not take his speed) and catch, and be hit. He lands where his feet meet the ground (cover counts), standing still; on cover he slides to the nearest free ground; in lava he is put on the nearest free ground and loses a life (Respawn: a hit on himself, -1) unless he cannot be hurt just then. `C.JUMP_COOLDOWN` (0.35 s) after landing before the next jump. Players pass through each other.
- **Catch**: a command opens a window of `C.CATCH_WINDOW` (0.25 s). A flying rock, a meteor or a splitter's part (your own too, after the usual 0.4 s) that would hit you in it is caught: into your hand if you hold fewer than two (it goes last), else dropped at your feet; a part is simply gone. No life is lost and nobody scores. A window that catches nothing roots you for `C.CATCH_ROOT` (0.8 s: no walking, jumping or throwing; the walk under way stops); the next press may come `C.CATCH_LOCKOUT` (1.2 s) after the last, or `C.CATCH_AGAIN` (0.4 s) after a catch. Armed mines and blasts cannot be caught. A caught heavy rock still knocks you back.
  **Timing over the network**: the command carries `at`, the host step the press was at by the sender's view (the host time its rocks are drawn at). The host takes the window as starting there if that is at most `C.CATCH_PAST` (150 ms) in its past; an older start counts as 150 ms ago; a start up to `C.CATCH_FUTURE` (50 ms, the clock estimate's error) ahead counts as now; one further ahead is refused, and so is one that would overlap the last window or come inside the lockout. So the window ends when the presser saw it end, and a slow link's press is not cut short. A rock that already hit before the press arrived is not undone (see 3.4).
- **Rock kinds** (`src/sim/rocks.js`, a table; `KIND_RULES` in `sim.js` holds what each behaviour does). A rock's kind is fixed for the match, chosen from the world's seed (`assignKinds`): each special kind's share of the supply rounded (heavy 10%, splitter 8%, mine 7%; 12 of 48), at least one in eight, shuffled over the ids. At a round's start the rocks each player holds and finds nearby are plain, and a special rock is kept `C.SPECIAL_SPAWN_CLEAR` (5) from every spawn. `rules.specialRocks` false: all plain.
  - Heavy: the same drag throws it at 80% of the speed, never past 1.03 times ring speed (it cannot escape). A hit costs a life as usual and knocks the player back: a hop of 3 along the rock's way and 2.5 up (`C.KNOCK_*`), no acting (walking, jumping, throwing, catching, aiming) until he lands plus 0.3 s. Knocked into lava: the lava rule, but no second life (the hit's invulnerability). In Respawn the hit takes him out, so there is no knock-back; a catch still knocks back.
  - Splitter: after 1.2 s of flight (a thrown one, not a meteor) three parts (`state.frags`, three slots per splitter) start from where it is, turned 8 degrees each side about the local up, at the same speed. A part hits within 0.65 (a smaller rock) for a life like any rock; the usual invulnerability means one split costs one player at most one life. Parts cannot be picked up: one that lands, hits, is caught or is lost is gone; when the last is gone the splitter comes back as a meteor 5 s later. One that lands before 1.2 s is a plain rock.
  - Mine: thrown like any rock (a direct hit in flight is a normal hit; one that lands in lava is lost). Thrown and landed, it lies as a mine (mode `mine`): it arms 1.5 s later, cannot be picked up, and goes off when any player's feet come within 1.6 (his thrower's too, and a jumper high enough passes over): everyone within 1.6 who can be hurt is hit by the mine's thrower (Respawn: +1 for others, -1 for himself or a team-mate). After going off, or 30 s armed, it comes back as a meteor 5 s later. A mine dropped, caught when hands are full, or fallen as a meteor is a plain rock of the mine kind on the ground, to be picked up and thrown.
  - With two in hand the one picked up first is thrown first; `swap` changes the order.
- **Computer players** (`LEVELS`: `hop`, `escape`, `roam`, `catchShare`, `catchErr`, `kinds`, `mines`): hard ones hop over a ring-height rock they notice and cannot walk clear of (timed to the hop's top, `hopApexTime`), jump out of craters and trenches when dodging, and jump to cross ground now and then; normal ones less; easy ones only to cross ground. Every jump is flown first with `predictJump` and dropped if it would land in lava, on cover or near where a threat will pass. They try to catch a share of the rocks they notice that will hit and cannot be dodged (normal a third, hard two thirds), pressing for the moment it will hit with a timing error. Normal and hard swap so a heavy rock goes at a near target (under 6 units) and a splitter at a middle one (under 14); hard ones lay a mine beside a rock lying near their target (never within 3 of a team-mate); all of them keep away from armed mines and from rocks lying beside them. Calibration (`test/levels.test.js`, 0.0.07): hard beats normal 70.5%, normal beats easy 79.0%; a player standing still takes three hits after 123.6 s (easy), 61.2 s (normal), 41.5 s (hard).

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
| `src/sim/bots.js` | Bot decision code and the levels (`LEVELS`), called by the sim for bot seats. | sim only |
| `src/sim/modes.js` | The game modes as data (`MODES`, `POINTS`, `hitPoints`). | nothing |
| `src/sim/rocks.js` | The rock kinds as data (`ROCK_KINDS`, `KIND`), `assignKinds`, `throwSpeed`. | nothing |
| `src/sim/sim.js` | Match, rounds, commands, `step()`. Deterministic, fixed step, seeded random. | nothing (no DOM, timers, `Math.random`, `Date`) |
| `src/sim/snapshot.js` | Snapshot encode, `applySnapshot`, `advanceRocks`. | sim only |
| `src/sim/index.js` | Re-exports the above; import from here. | |
| `src/net/protocol.js` | Message constructors, protocol version, checks for every arriving message and snapshot. | sim |
| `src/net/transports.js` | Connections (ported `makeConn`/`memoryPair`), the fast lane, `memoryLink`, `hostLocal`/`joinLocal` (BroadcastChannel), `hostOnline`/`joinOnline` (PeerJS), the ICE servers, join errors (`JoinError`, `JOIN_ERROR_TEXT`). | browser APIs, PeerJS, timers |
| `src/net/heartbeat.js` | Beats on quiet links; closes a link silent for 10 s (ported from Factory Spaghetti). | timers (injectable) |
| `src/net/relay.js` | The owner's relay (TURN) account, copied from No Receipt No Mercy. | nothing |
| `src/net/roomcode.js` | `makeRoomCode`, `normalizeCode`, `inviteLink`, `codeFromLocation` (ported from Factory Spaghetti). | nothing |
| `src/net/chat.js` | Name and chat cleaning, the chat rate limit (ported from Factory Spaghetti). | nothing |
| `src/net/clock.js` | A clock and job queue with no real timers (pretend time in tests, the game clock in the page). | nothing |
| `src/net/emitter.js` | Small event emitter for the sessions (ported). | nothing |
| `src/net/host.js` | `HostSession`: owns the sim, seats, lobby and chat; checks and applies commands and requests; sends snapshots and events. | sim, protocol |
| `src/net/client.js` | `ClientSession`: sends commands and lobby requests; keeps the view state, the lobby and the chat; interpolation, extrapolation, prediction. | sim (read-only helpers), protocol |
| `src/render/render.js` | three.js scene, camera, effects; the 8 player colours (`PALETTE_*`, `SEAT_*`, `setSeatColors`). Reads the view only. | THREE |
| `src/ui/hud.js`, `src/ui/radar.js` | HUD panels (names on chips, round trip, game menu, chat button slot) and the radar (HTML/CSS, canvas 2D). | DOM |
| `src/ui/input.js` | Pointer and keyboard input to commands (keys typed in a text field are ignored): the two control schemes, the joystick, the Jump and Catch buttons. | DOM |
| `src/ui/menu.js`, `lobby.js`, `chat.js`, `toasts.js`, `overlays.js`, `errors.js` | The menu, the lobby, the chat, notices, the connection overlay, the red error banner (ported from No Receipt No Mercy). | DOM |
| `src/ui/worldpick.js`, `worldmap.js`, `solo.js` | The world cards (lobby and solo), the small maps drawn from each world's data (made one at a time on a short timer, kept), the solo panel and its saved choice (`moonshot.solo`, `moonshot.played`). | DOM, canvas 2D, localStorage |
| `src/ui/identity.js` | The name and token in localStorage (`moonshot.name`, `moonshot.token`). | localStorage |
| `src/ui/dom.js` | `h()` and friends (ported). | DOM |
| `src/audio/synth.js` | The sound recipes (group, rate-cap gap, layers of tones and filtered noise) and `playRecipe` (ported from towers-and-tunnels). | Web Audio (only when played) |
| `src/audio/mix.js` | The master chain: game and interface buses, master (volume, mute), compressor, soft limiter (ported from No Receipt No Mercy). | Web Audio |
| `src/audio/groups.js` | The sound settings (`moonshot.sound`: master, game, interface, muted): defaults, reading, saving. | localStorage |
| `src/audio/sound.js` | The player: the audio context made on the first gesture, 12 fixed voices, the meteor voice, preview, suspension while hidden. | Web Audio, DOM events |
| `src/audio/hooks.js` | What is heard when: events, view and input turned into sounds, placed around the world, rate-capped. | sim (constants) |
| `src/ui/settings.js`, `prefs.js`, `wakelock.js`, `install.js` | The settings panel; the screen preferences (`moonshot.prefs`: render scale, keep awake); the screen wake lock; the install offer and the service worker's registration. | DOM, localStorage |
| `src/main.js` | Screens (menu, lobby, game), rooms, reconnection, page options, frame loop, `window.__moonshot`. | all |
| `src/version.js` | `VERSION`, `RELEASE`, `versionText()` (shown in the menu and the help panel). | nothing |
| `test/*.test.js` | Node tests (`npm test`, which runs `node --test`). | sim, protocol, sessions, transports |
| `tools/serve.mjs`, `tools/realshot.mjs`, `play.bat` | Local server, headless Edge screenshots, double-click start (ported). | Node |
| `tools/pair.mjs` | Two headless Edge pages, one hosting and one joining: the end-to-end check of online play. |
| `tools/match.mjs`, `tools/uicheck.mjs` | A whole Respawn team match on cinder between two pages (world, mode, teams, scores, final table agree); the interface check (screenshots, overflow at narrow widths, every control pressed with trusted input). | Node |
| `tools/net-check.html` | Which helper servers (STUN, relays) answer from this computer (ported). | browser |

Nothing under `src/sim` reads the wall clock or sets timers, and neither do the sessions (`host.js`, `client.js`) or `protocol.js`, `clock.js`, `chat.js`, `roomcode.js`: time and scheduling are passed in (`clock` functions, `createScheduler`), so tests run a host and several clients in pretend time with pretend lag. Only the transports and the heartbeat use real timers (the heartbeat's can be replaced in tests).

### 3.2 Sim interface

- `createMatch({ seed, seats, rules })` returns a state object. `seats` is an array of 2-8 entries, each `{ kind: 'human' | 'bot', team, level }` (team 0 or 1 when `rules.teams`, else ignored; level `easy` / `normal` / `hard`; physics tests may pass fewer). `rules` overrides `DEFAULT_RULES` (clamped to `RULE_LIMITS`; `world`, `mode` and `teams` checked by name).
- `step(state, commands)` advances one fixed tick (`C.DT` = 1/120 s) and returns the list of events from that tick.
- Commands (plain data, applied in order, only during play, only for living players in human seats):
  - `{ seat, type: 'walk', target: [x, y, z] }` (unit vector on the sphere)
  - `{ seat, type: 'stop' }` (stops walking and aiming)
  - `{ seat, type: 'aim', dir: [x, y, z] }` (stand still and face that way; others see the aim). Added in this round: the toy showed aiming to everyone, and with discrete commands it needs its own command. It is cleared by walk, stop and throw.
  - `{ seat, type: 'jump', charge }` (0..1), `{ seat, type: 'catch', at }` (a host step), `{ seat, type: 'swap' }` (0.0.07; see 2.3).
  - `{ seat, type: 'throw', dir: [x, y, z], power, seq }` (`dir` is a unit vector in the thrower's horizontal plane; `power` is the speed in u/s, 2.5 to 12; `seq` is the sender's command number, copied onto the rock so the thrower's client can match it). A throw that arrives during the 0.25 s cooldown waits up to 0.5 s for it, so a release is never lost.
- Events (plain data, each with `type` and `tick`): `thrown` {seat, rock, seq, speed}, `landed` {rock, at}, `hit` {seat, by, rock, meteor, at, lives, score (Respawn: the thrower's score after it)}, `pickup` {seat, rock}, `eliminated` {seat, place, back (Respawn: s until he returns; place 0)}, `respawn` {seat, at}, `sudden` {} (Respawn: tied at the clock), `meteorWarn` {rock, at, delay}, `meteorLand` {rock, at}, since 0.0.07 `jump` {seat, at, charge}, `jumpLand` {seat, at}, `catchOpen` {seat, from (the window's first step)}, `caught` {seat, rock, by, meteor, at, drop?, frag?}, `catchMiss` {seat} (rooted), `knock` {seat, at}, `split` {rock, at}, `mineArm` {rock, at}, `blast` {rock, at, by}, and `hit` may carry `cause` (`lava`, `mine`), `kind` and `frag`; `landed` may carry `frag` (a part landing, gone), `phase` {phase: countdown / play / roundEnd / matchEnd, round, winners, reason, matchWinners}.
- `setSeatKind(state, seat, kind)` swaps a seat between human and bot mid-match.
- `snapshot(state)` returns a compact array (format in 3.3.1). `applySnapshot(view, snap)` writes it into a client view (`createView()`), reusing its objects.
- `advanceRocks(view, dt)` carries a view's rocks forward with the host's integrator: flying rocks follow gravity (in steps of at most `C.DT`), a lost rock's meteor timer runs down and its meteor starts on time, held rocks stay at the hand. Hits are left to the host.
- `predictPath(...)` is used by aiming and by bots. `findThreats(stateOrView, seat, ...)` by bots and the radar.
- Bot throw searches are limited to one per tick inside the sim (it was per frame in the toy), so the simulation stays deterministic.
- `hashState(state)` for determinism checks.

### 3.3 Messages

All messages are JSON objects with a `t` field. The protocol version (`PROTOCOL` in `src/net/protocol.js`) is checked on hello. Every arriving message is checked (`checkFromClient`, `checkFromHost`) and reduced to a clean copy of the fields it should have; anything malformed or out of range is dropped, never thrown on.

Protocol version 4 (0.0.07: the jump, catch and swap commands and their events, the special-rocks setting, snapshot version 3, a match number on `start` and `snap`; version 3 was 0.0.06, 2 was 0.0.03-0.0.05). "Owner" is the room owner: the host's own player (seat 1), whose connection the host was told about (`host.accept(conn, { owner: true })`). Owner-only requests from anyone else are refused with `nope {why: 'owner'}` and change nothing.

| Direction | `t` | Lane | Fields | Purpose |
|---|---|---|---|---|
| client to host | `hello` | reliable | `v`, `name`, `token`, `spectate` | protocol version; the name (cleaned on the host); this browser's token (letters, digits, `-`, `_`; at most 64); `spectate: true` only ever watches |
| host to client | `welcome` | reliable | `v`, `ok`, `you`, `lobby`, `rules`, `started`, `chat`, `away`, `owner` or `ok: false`, `why` | your seat (-1 watching), the lobby, rules, the last chat lines, whether the host's page is hidden, whether you own the room; or a refusal (`full`, `version`, `kicked`) |
| host to all | `lobby` | reliable | `you`, `owner`, `seats`, `cfg`, `botsFill`, `started`, `can`, `why`, `watchers` | seats or settings changed (personalised `you`); each seat carries `team` (0/1) and `level`; `cfg` has every setting (`world` may be `random`); `can`: the match may start now, else `why` (`players`, `teams` (a team is empty), `ready`, `started`); `watchers`: people watching |
| host to all | `start` | reliable | `you`, `rules`, `seats`, `n` (the match's number) | a match begins (also a restart); clients reset their view and clock; `rules` carries the world actually played (a `random` choice is picked by the host from its seed, among the presets that suit the seat count) |
| client to host | `cmd` | reliable | `seq`, `seat`, `type`, `target` / `dir`, `power` / `charge` (jump, 0..1) / `at` (catch, a step) | one command; the host checks `seat` is the sender's own, drops repeats and limits the rate |
| host to all | `snap` | fast | `k` tick, `a` last command number applied from you, `at` the tick it took effect, `z` dropped host time (ms), `s` snapshot, `n` the match it belongs to | about 15 per second (every 8 ticks) |
| host to all | `ev` | reliable | `k`, `e` [events] | the events of one tick, when there are any |
| client to host | `ping` | fast | `c` client time | (answered even before the hello: the fast lane may overtake it) |
| host to client | `pong` | fast | `c`, `h` host time (ms), `z` | latency and clock offset |
| client to host | `ready` | reliable | `on` | your ready mark (lobby; the owner is always ready) |
| client to host | `color` | reliable | `c` 0..7 | your colour; refused (`nope color`) if another seat uses it |
| client to host | `chat` | reliable | `text` (at most 1000 before cleaning) | a chat line |
| client to host | `cfg` | reliable | any of `seats` 2..8, `roundWins` 1/3/5, `roundTime` 120/180/240, `botsFill`, `world` (a preset id or `random`), `worldSeed` 0..4294967295, `mode` `lms`/`respawn`, `teams` true/false, `matchTime` 180/300/480, `scoreTarget` 0/10/15/20, `specialRocks` true/false | owner only, lobby only: settings; a seat count that would drop a person is refused (`nope cfg`); an unknown world id is refused by the checks and again by the host |
| client to host | `team` | reliable | `i`, `v` 0/1 | a seat's team (team play, lobby only): the owner moves any seat, a guest only his own while not ready (else `nope team`) |
| client to host | `level` | reliable | `i`, `v` `easy`/`normal`/`hard` | owner only, lobby only: the strength of seat `i`'s computer player (a computer player's seat, or an open one fill will give one; never a person's: `nope level`) |
| client to host | `even` | reliable | | owner only, team play, lobby only: balances the teams (playing seats move from the larger team until they differ by at most one; computer players first, then open seats, then people, the owner last) |
| client to host | `seat` | reliable | `i`, `kind` `bot` / `open` | owner only, lobby only: a computer player on an open seat, or none on a computer player's seat |
| client to host | `kick` | reliable | `i` | owner only: removes the person on seat `i` (never the owner) |
| client to host | `start` | reliable | | owner only: starts the match if `can` (else `nope start`) |
| client to host | `toLobby` | reliable | | owner only: ends the match; everyone back in the lobby |
| host to all | `chat` | reliable | `line` {`id`, `seat`, `name`, `color`, `text`, `sys`} | one chat line; `sys` lines are the room's own (joined, left, removed, a computer plays) |
| host to client | `nope` | reliable | `why`: `chat-fast`, `color`, `cfg`, `seat`, `kick`, `start`, `owner`, `team`, `level`, `even` | your last request was refused (told to you only) |
| host to all | `away` | reliable | `on` | the host's page was hidden or is back |
| client to host | `bye` / `leave` | reliable | | leaving on purpose |
| host to client | `bye` | reliable | `why`: `closed` (the room closed) or `kicked` | the host is ending your connection |

Every message from a client is rate limited twice over: commands (a burst of 40, refilled at 40 a second) and lobby and chat requests (a burst of 20, refilled at 5 a second); chat lines also by the chat rule below.

Host time is the match's simulation time: tick 0 is the moment the host starts the match, and tick `k` is at `k / 120` s. If the host falls more than half a second behind (a frozen tab) it drops the missed time and counts it in `z`, which clients use to keep their clock estimate right.

#### 3.3.1 Snapshot format

A snapshot is a plain array, rounded so it stays small (version 3, 0.0.07: players in the air, catching, rooted, knocked back; rock kinds, the hand's order, mines, splitters and their parts; version 2 was 0.0.06). At its largest (8 players all in the air, catching and rooted, 48 rocks flying with 12 splitter parts and the mines laid) it is 4476 bytes (`test/kinds.test.js` prints it; it must stay under 4.5 KB). Earlier, version 2: Measured: typically about 0.8 KB for 4 players and 1.9 KB for 8 players and 48 rocks; at most 1.9 KB for 4 players and 24 rocks all in the air, and 3.8 KB for 8 players and 48 rocks all in the air with the largest numbers (`test/modes.test.js` prints it; it must stay under 4 KB):

```
[SNAP_VERSION, tick, phase, phaseEndTick, round, playStartTick, winnersMask, reason,
 matchWinnersMask, matchFlags, players, rocks, frags]
phase: 0 countdown, 1 play, 2 roundEnd, 3 matchEnd.
reason: 0 none, 1 last, 2 time, 3 target (Respawn's score target), 4 sudden (sudden death).
masks: bit s set for seat s (8 seats: 0..255).  phaseEndTick: end of countdown / round time limit /
match time (Respawn) / pause; -1 none (also during sudden death).  matchFlags: 1 sudden death.
players[i] = [flags, lives, carried, wins, hits, place, invuln,
              ux, uy, uz, fx, fy, fz, score, respawnT,
              (tx, ty, tz if flags & 8), (aimPower if flags & 16), (alt, vx, vy, vz if flags & 256),
              (rootLeft if & 1024), (stunLeft if & 4096), (jumpLeft if & 8192)]
  flags: 1 alive, 2 aiming, 4 bot seat, 8 has a walk target, 16 aim power follows (bots only),
         32 on a team (64 set: team B, else team A), 128 a throw waits for the cooldown,
         256 in the air (feet's height above the ground, velocity), 512 a catch window is open,
         1024 rooted, 2048 knocked back (in the air), 4096 getting up from it, 8192 may not jump yet.
  u feet, f facing, t walk target: unit vectors to 4 decimals. invuln, respawnT, aimPower: 2 decimals.
  score: whole number (Respawn; 0 otherwise). respawnT: s until a hit player is back (Respawn).
rocks[k] (k = rock id; (k): the rock's kind, only when not plain):
  [0, x, y, z, (k)]                         on the ground (3 decimals)
  [1, holder, slot, (k)]                    held (slot 0 is thrown first)
  [2, x, y, z, vx, vy, vz, owner, seq, (k)] thrown, in flight (3 decimals; seq modulo 65536)
  [3, mx, my, mz, timer, (k)]               lost; its meteor falls at m in `timer` s
  [4, x, y, z, vx, vy, vz, (k)]             a meteor, falling
  [5, x, y, z, timer, owner]                a mine where it landed (armed from 1.5 s)
  [6, owner, seq]                           a splitter whose parts fly
frags = [[slot, x, y, z, vx, vy, vz], ...]  splitter parts in flight (three slots per splitter, in rock order)
```

Where the lists sit is `S_FIELDS` and a player entry's fields `P_FIELDS` (`src/sim/snapshot.js`). A team never changes during a match, so it rides in the flags at no cost.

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
conn.fast            true while a fast lane is open
```

- The host is given one connection per player (`host.accept(conn, { owner })`); a player is given one connection to the host (`new ClientSession(conn, { clock, name, token, spectate })`). A player joining is a new connection, leaving is its `onclose`; a failure to connect is the transport's own error (a rejected promise with a `JoinError` and its `kind`) before any connection exists.
- `memoryPair()` (ported unchanged) links two connections in one page, delivering at once. The host's own player is joined to the host this way in a room.
- `memoryLink({ now, at, delay, jitter, loss, seed }).pair()` links two connections through pretend time: reliable messages arrive after `delay` plus or minus `jitter` ms and never overtake each other; fast messages also vary and are lost with chance `loss`. Solo play uses it (with `?lag=`), and so do the session tests.
- `hostLocal(code, onConnection)` / `joinLocal(code)` (ported): tabs of one browser through a BroadcastChannel named `moonshot-v1-CODE`. No internet; for development and `tools/pair.mjs --local`.
- `hostOnline(code, onConnection)` / `joinOnline(code)` (ported): WebRTC data channels through PeerJS 1.5.4 (`vendor/peerjs.min.js`, a classic script, global `Peer`). The host registers the PeerJS id `moonshot-v1-CODE` with the public PeerJS broker, which only introduces the two browsers; joiners use a random id. ICE servers: Google and Cloudflare STUN, the owner's relay (`src/net/relay.js`, first when filled in), and PeerJS's public relays as a spare. `?relay=only` forces every connection through a relay (a check that the relay works). Messages are split at 15 KiB (`PEER_MAX_MESSAGE`; PeerJS refuses about 16,300 bytes). A host whose link to the broker drops reconnects with backoff; players already connected are not affected. Closing a data connection flushes what was already sent (a "removed" notice arrives before the close).
- Join errors (kinds and texts in `JOIN_ERROR_TEXT`): `no-room` (no game with that code), `full`, `version`, `no-route` (found the room, but a network in between blocks the link), `broker-unreachable`, `timeout`, `host-closed`, `kicked`, `lost`, `code-taken` (host only: a fresh code is tried), `other`. A join that times out after asking for the room counts as `no-room` if the host never answered the offer (the broker does not always say there is no such peer) and as `no-route` if it did.
- The fast lane online: a joiner opens a second PeerJS connection to the host with `reliable: false`, the label `moonshot-fast-<pair>` and `metadata: { lane: 'fast', pair }`; its main connection carries `metadata: { lane: 'main', pair }` with the same random pair id. The host pairs them in either order (a fast lane that arrives first waits up to 15 s for its connection). PeerJS 1.5 turns `reliable: false` into an unordered channel that still retransmits; the page sets `maxRetransmits: 0` on channels with the fast label (a one-line wrapper on `RTCPeerConnection.prototype.createDataChannel`), so a lost snapshot is simply lost. Until the fast lane is open, and if it never opens or breaks, `sendFast()` uses the reliable lane. Measured in headless Edge (`tools/pair.mjs --online`): both ends paired, `ordered: false`, `maxRetransmits: 0`, snapshots and pings travelling on it.
- Heartbeat (`src/net/heartbeat.js`, from Factory Spaghetti): local and online connections are wrapped so each end sends a tiny beat (`{t: '~beat'}`) on the reliable lane when it has sent nothing there for 2 s, and closes a link that has heard nothing on either lane for 10 s. A WebRTC channel whose other browser vanished (crash, lost wifi) can otherwise stay "open" for minutes. Beats never reach the sessions.
- Neither session assumes anything about the transport beyond the connection object; the host's and client's clocks are passed in (`performance.now`-based in the page).

### 3.4 Lag handling

- Commands are discrete (walk to a point, aim, throw with a direction and power), so there is no stream of stick input to predict.
- Host clock: each client pings (every 100 ms at first, then every 400 ms) and keeps the last 32 results; its estimate of the offset to host time is the average of the 4 with the shortest round trips. The offset it uses slews toward the estimate (and jumps if more than 150 ms off).
- Rocks: follow exact gravity once thrown, so a client takes the newest snapshot and integrates the flying rocks forward to "host now" with `advanceRocks`. When a newer snapshot disagrees, the difference is kept as a correction that fades with a 35 ms time constant (gone in about 100 ms) instead of snapping. To measure the difference fairly, the view is first brought to the present with the old data, then rebuilt from the new snapshot.
- Other players: drawn 100 ms in the past, interpolated between the two snapshots around that time. When no snapshot that new has arrived yet, they are walked on along their known walk target (at most 0.5 s), which is exact unless they changed course; corrections fade over about 100 ms.
- Your own player: predicted. Your commands that the host has not applied yet are replayed on top of its latest position, each at the time the host will apply it (the delay is measured from the `a`/`at` fields of snapshots), and the result is carried forward to when a command sent now would take effect. Differences fade gently (120 ms time constant) and snap if more than 0.5 units.
- Your own rocks in hand: one fewer at once when you throw (each throw the host has not yet applied), and still one fewer while the host holds a throw back for the 0.25 s cooldown (the snapshot's flag 128); corrected from the host when it refuses a throw. Until 0.0.06 a throw held for the cooldown made the count jump back up and the provisional rock vanish for up to a quarter of a second plus the round trip.
- Your own throw: a provisional rock leaves your hand immediately. When a snapshot shows a rock carrying your command's `seq`, the provisional one is dropped in that same frame and the host's rock is drawn from where the provisional one was, blending onto its true path (90 ms time constant); the trail carries over. If the host answers the command without such a rock (refused, or already down), the provisional rock goes.
- Hits are decided only by the host.
- **Jumps** (0.0.07): your own is predicted like walking: a jump command is replayed at the time the host will apply it, with the host's own code (`startJump`, `airStep`: the flight and the landing, cover and lava included); commands the host would ignore (walking in the air, anything while rooted or knocked back) are ignored in the replay too; a misprediction (say the host refused the jump) fades out as walking's does, the height included. Other players in the air are interpolated between snapshots (their feet's height too) and, past the newest snapshot, flown on with the same code, as rocks are. Measured (`test/moves-net.test.js`, 95th percentiles of the feet in the air against the host's truth): another player's jump 0.025 at 80 ms one-way delay, 0.351 at 200 ms (a jump that starts in the window the news has not arrived from cannot be known yet); your own 0.011 and 0.024.
- **Catches**: the ring shows on your screen at once; the result comes from the host's events (`catchOpen`, `caught`, `catchMiss`); the root is predicted from the window's end unless a catch was reported or the host's snapshot, past the window, says you are free. A catch pressed when, on your screen, the rock will reach you in 0.12 s succeeds on the host 100 times in 100 at 80 ms. The host does not undo a hit that came before the press arrived: with a one-way delay over about 0.12 s, a press in the window's last moments can come too late; the window's 150 ms in the past keeps its end where the presser saw it.
- **A new match** (a restart, a rematch): the host's clock starts again at 0. Until 0.0.07 the client then kept the old match's time for the frame in which the new match's first snapshot arrived (with no lag it always did), and the rule that its time never goes backwards held the view seconds ahead of the new match: your own player, predicted up to that time, raced to wherever he walked, and rocks were drawn seconds in the future (the owner's report: "after dying, restart, and you move extremely fast"). Now the client works its time out afresh when a match begins, ignores pongs to pings sent before it, and ignores snapshots of another match (the `n` on `snap` and `start`); its first guess of the new clock adds half the round trip it already knows. `test/restart.test.js` and `tools/uicheck.mjs --only=restart` cover it.
- Measured (test/session.test.js, 1 host + 3 clients, 60 s of scripted play, 20% jitter, 5% of fast messages lost; 95th percentiles):

| One-way delay | Rocks vs host truth | Other players vs host 100 ms earlier | Own player | Clock offset |
|---|---|---|---|---|
| 0 ms | 0.001 | 0.001 | 0.025 | 0.0 ms |
| 80 ms | 0.024 | 0.025 | 0.037 | 3.5 ms |
| 200 ms | 0.083 | 0.275 (0.026 when no change of course is still in flight) | 0.107 | 11.7 ms |

  Every throw made exactly one host rock and no rock was ever drawn twice. At 200 ms one-way delay the host's data for "100 ms ago" arrives about 100 ms after that moment would be drawn, so other players cannot be interpolated at all there; they are walked on along their known course and a change of course shows up late. That misses the 0.15 target (0.275); everything else is within it. Drawing them further in the past would make them agree with each other but disagree more with the rocks, which are drawn at host time; this was left as designed. Your own rock just after its hand-over is ahead of the host's by about the one-way delay (0.56 units at 200 ms) and blends back within about 0.2 s.

### 3.5 Rooms

- **Codes and links.** A room code is 5 capital letters without I and O (`makeRoomCode`, from the browser's cryptographic random source). The host's PeerJS id is `moonshot-v1-CODE`. An invite link is the game's address with `?join=CODE`; it opens the menu with the code filled in. The code field accepts a code typed in any case (spaces and dashes ignored) or a whole pasted invite link (`normalizeCode`).
- **Screens.** Menu (name, Host a game, Join by code, Solo) → lobby → match → lobby again. Solo play skips the lobby: the solo panel, then the match. A connection overlay (one sentence, one or two buttons) covers everything for: connecting, could not connect (the kind's text; Retry and Back), reconnecting, the connection to the host lost, removed from the room, the host closed the room.
- **Seats.** Up to 8 (`C.MAX_SEATS`). Each seat is open, a person (name, colour, ready, connected, host mark) or a computer player. The owner sits on seat 1 and is always ready. Each person may pick any of the 8 colours no other seat uses (`PALETTE_CSS` in `render.js`; seat colours are applied to the pawns, rocks, chips and radar through `setSeatColors`). Joining fills the first open seat; with none open the room answers `full`.
- **Settings** (owner, lobby only): the world (a card per preset with its map, name and the players it suits, a warning mark when more seats are filled than it suits, or random; a new layout re-rolls the seed, shown small; guests see the chosen world larger, read-only), the mode (Last One Standing: rounds to win 1/3/5, round length 2:00/3:00/4:00; Respawn: match length 3:00/5:00/8:00, first to 10/15/20 or none), free-for-all or two teams, seats 2-8 (a stepper; a smaller count takes out open seats, then computer players, from the end, and is refused if it would drop a person), fill empty seats with computer players on or off. The owner can also put a computer player on an open seat or take one off, set each computer seat's level (easy, normal, hard; an open seat's too, for fill), move any seat to the other team, even out the teams, and remove (kick) a person. Defaults for a hosted room: standard, Last One Standing, free-for-all, 4 seats, computer players normal, fill on. A seat keeps its team and level whoever sits on it; seats start alternating A, B.
- **Starting.** Allowed when at least two seats are filled (people or computer players; with fill on, open seats count, since they become computer players), in team play each team has a playing seat, and every connected person is ready. Without fill, open seats are left out of the match. A person who dropped out of the lobby and is not back yet gets a computer player on his seat (kept for him).
- **After a match** everyone goes back to the lobby in the same room 10 s after the match ends, or at once when the owner chooses "Back to lobby" (in the match-end panel or the game menu). Computer players that filled empty seats and seats kept for people who left open again; the seat count returns to the setting; ready marks are cleared; anyone watching takes an open seat.
- **Joining mid-match** (or with spectate): the newcomer watches ("watching · you play next round") and takes over a computer player's seat at the next round's countdown (never a seat kept for someone who dropped out). In Respawn, which has no rounds, he takes such a seat at once, with its score.
- **Solo** (the menu's Solo): a small panel first: the world (the same cards, with random and a new layout), the number of computer players (1-7), their strength (one for all) and the mode; the last choice is kept (`moonshot.solo`). The strength starts at easy until a first match has been played to its end (`moonshot.played`), then at normal, unless the player picked one.
- **Identity and rejoining.** The name (cleaned like chat text, at most 14 characters, "Player N" when empty; saved as `moonshot.name`) and a random token (`moonshot.token`) are sent in `hello`. Names are labels: two people may share one; seats and tokens are identity. Mid-match, a person whose connection ends is replaced at once by a computer player, which keeps his lives and round wins; the seat is kept for his token, and a hello with that token takes it back at once. In the lobby, a dropped person keeps his seat for 15 s (shown as disconnected). A guest whose link drops sees "Reconnecting" and is put back automatically (the same token): the first try 3.5 s after the drop, then every 2 s for up to 30 s, or until the room is reported gone three times. If his page noticed the drop before the host did, his seat still has the old connection on it; a hello with the same token takes over a seat whose connection has been quiet for 3 s (`LOBBY.STALE_MS`; players ping several times a second), never the owner's seat. A removed (kicked) player gets `bye {why: 'kicked'}` and his token is refused (`kicked`) for the rest of the room's life. Two tabs of one browser share a token; the host tells them apart because a seat is only taken back when its person is not connected.
- **Chat.** On the host: text cleaned (control characters become spaces; zero-width, byte-order and direction characters removed; whitespace collapsed; at most 200 characters), at most 5 lines per connection in any 10 s (a refusal is told to the sender only), the last 50 lines kept and sent to everyone who joins, system lines for joined, left, lost connection (and "computer plays"), back, and removed. In the lobby the chat is a panel beside (or, upright, below) the seats; in a match it is a button with an unread count that opens it over the game (Enter opens it on a PC, Escape closes it), and new lines from others show at the lower left for 6 s. On a phone the field is kept above the on-screen keyboard (`visualViewport`). All text from players goes in with `textContent`.
- **The host's page hidden.** The host tells everyone (`away`); guests see a notice during a match. The host's page keeps stepping from a worker's timer (every 50 ms), which a browser does not slow down for a hidden page the way it slows the page's own timers.
- **The host leaving** ends the room: guests see "The host closed the room" (or, if his page vanished without a word, "The connection to the host was lost" after the reconnection attempts).

### 3.5.1 On screen in a match (0.0.06)

- Teams never depend on colour alone: team A carries a ring, team B a diamond, as a thick ring or a square ring on the pawn's band, a mark on the player chip, and the shape of the radar dot (with an outline of the same shape). Player colours stay personal. Team-mates' chips sit together, team A first, with a dashed gap between the teams.
- With more than four players the chips are compact: colour, team mark and the mode's number (lives in Last One Standing, with tiny round-win bars; the score in Respawn); your own also shows your rocks in hand. A tap on a chip shows the name for a moment (and, while watching, follows that player). The chips wrap to a second row on a narrow screen and never cover the gauge, the radar or the buttons (checked by `tools/uicheck.mjs`).
- Respawn: a scoreboard under the top bar on the left (team totals first in team play, then everyone by score, yours marked), the match clock in the top bar ("SD" in sudden death), "BACK IN 3" while you wait to return (the camera stays with you and swings to where you come back), and the final table on the match-end panel. A player waiting to return is not drawn, on the planet or the radar.
- Phone held sideways: the camera is higher and closer than on a tall screen and looks at the player, so he is about 30% larger (60 px tall at 844x390, was 47) and stands mid-screen between the top bar and the bottom controls, with a little more ground visible ahead than before (`VIEW.CAM_SHORT` in `src/render/render.js`; `render.measure(view, seat)` reports it).
- The "PAUSED" label is hidden while help or the settings are open (it showed behind them).
- A quick press that never reached a throw's length (under 26 px, under 0.28 s) is a tap, so it walks. A hurried thumb that slid a few pixels used to start an aim that was then cancelled, losing the walk and, with a rock in hand, stopping the walk under way. Right after a hit you nearly always hold a rock (the one that hit you lands at your feet and is picked up), which is when the lost walk was noticed. A drag starts aiming, and stops a walk, only once it is long enough to throw.

### 3.5.2 Controls (0.0.07)

Two schemes (settings: **Controls**, kept in `moonshot.prefs` as `controls` (`auto`, `stick`, `tap`) and `stickSide` (`right`, `left`); `auto` is the joystick when the screen's main input is a finger (a coarse pointer that cannot hover), tap to walk otherwise; `?controls=` overrides it for one page):
- **Joystick**: a stick (112 px, semi-transparent) in a bottom corner walks you the way it is pushed relative to the camera (up: away from the camera); it sends walk commands to a point 2.5 units ahead (the world's own units) ten times a second and whenever the way turns more than 5 degrees, and a stop when let go; 20% of its radius does nothing; it keeps its own finger (captured), so the thumb may slide off it. A press-drag-release anywhere else aims and throws; aiming stops the walk (the rules allow no walking while aiming) and it goes on after the throw if the stick is still held. A tap on the planet does nothing. Jump goes the stick's way (a jump with the stick centred is a standing hop). The camera does not turn after the walk while the stick or the keys steer (it would walk you in circles). Jump and Catch sit in the other bottom corner, the view-turn buttons just above them, the radar moved up under the top bar on that side (smaller) with Respawn's scoreboard beside it, and the power gauge above the stick.
- **Tap to walk**: tap the planet to walk there, drag to throw; Jump and Catch bottom right, the turn buttons beside them, the radar bottom left (with the side set to left, mirrored: Jump and Catch bottom left, the radar bottom right).
- Keys in both: WASD or the arrows walk (the stick's walk-ahead path), Space jumps (hold to charge), E or F catches, Q swaps the rocks in hand, Z and X turn the view, Escape cancels a throw.
- The buttons say their state without words: Jump fills as it charges and dims while a jump cannot start; Catch flashes on a press, shows its lockout as a sweep, and dims while rooted. Your rock marks on your chip have each rock's shape (plain a diamond, heavy an amber square, splitter a teal triangle, mine a disc with a red light), first to be thrown first; a tap on them swaps.

### 3.6 Sound

Effects only, made in code with Web Audio; no files, no music. Two parts, kept apart so the logic can be tested in Node:

- **The player** (`src/audio/sound.js`, `synth.js`, `mix.js`). The audio context is made on the first gesture a browser accepts for sound (a mouse button, a finger lifting, a key), never before, so nothing warns and phones allow it. Every sound is a recipe of a few layers (a tone or band-passed noise gliding between two pitches, with a 4 ms or longer rise and a fade to true silence). There are 12 voices made once (9 for the game, 3 for the interface), each a level, a low-pass (muffling) and a pan connected for good to its group's bus; a new sound takes a free voice or fades out the oldest over 10 ms. The meteor warning is one more voice, always running at level 0, whose level and pitch are moved. The chain is buses, master (volume times mute), compressor and a soft limiter that cannot pass 0.88. The page hidden: the master goes to 0 and the context is suspended.
- **The hooks** (`src/audio/hooks.js`). The only place that decides what is heard. `src/main.js` hands it the client's events (`drainFx()`), the view and the input each frame, the lobby updates and the interface's button presses (one delegated click listener; buttons marked `data-sound="toggle"` or `"none"`), and nothing else in the game knows about sound. Where: the angle between the listener (the seat the camera follows) and the thing around the world sets loudness (full near, 0.2 at the far side), pan (against the camera's right) and muffle (past the horizon). Other players' actions are at most half as loud as yours. Your throw is heard when you let go (its pitch and length follow the power), and the host's event for it is not heard again. A rock whose predicted path (half a second of gravity, coarse steps) passes within 3 units whooshes just before its closest approach, louder the closer, once per pass. The meteor voice follows the nearest meteor to come: loud and rising over its 5 seconds when it will land within 6 units, fading out by 9; farther away only a faint cue. Countdown, GO and the round's and match's ends come from the view's phase, so they are right after a reconnection too. Each sound has a shortest gap between plays (at most 26 a second for the busiest), so a burst of events plays once.
- **Settings** live in this browser: `moonshot.sound` (master 0.7, game 1, interface 0.6, not muted) and `moonshot.prefs` (render scale auto, keep the screen on). `?sound=0` mutes one page without changing what is saved. The render scale is applied through the renderer's own adaptive scale (`render.adaptQuality`): "full" and "half" feed it a frame time that holds it at its top or bottom step.

## 4. Testing

- `npm test` (which runs `node --test`) runs every `test/*.test.js`: the toy's physics tests, rules (seats, spawns, round and match flow, elimination, seat swaps, determinism), snapshots (round trip, size, `advanceRocks` accuracy), protocol checks against malformed and illegal messages, transports, and a host with three clients over `memoryLink` at 0, 80 and 200 ms with jitter and loss, in pretend time (the session test prints its measurements). Since 0.0.03 also: room codes, name and chat cleaning, the chat rate limit, the heartbeat in pretend time, the fast lane's pairing and fallback with a stand-in for PeerJS (`test/net.test.js`), and the lobby, chat, rejoining and every new message type (`test/lobby.test.js`). Since 0.0.04: the sound settings and screen preferences with their storage, and the sound hooks with a stand-in audio module and scripted events and views (`test/sound.test.js`). Since 0.0.07: the jump, the hop over a ring shot, the catch and its timing on the host (`test/moves.test.js`), the rock kinds, the split, the mine, conservation with special rocks, the worst snapshot (`test/kinds.test.js`), jumps and catches over the pretend link, the new commands' checks, the computer players' lava and catch rates (`test/moves-net.test.js`), and the restart fix (`test/restart.test.js`). Since 0.0.06: the host's settings, world choice, teams and levels in the lobby, 8 seats, the carried-count prediction (`test/options.test.js`); Respawn, teams and 8-seat matches in the simulation, the 8-player snapshot size (`test/modes.test.js`); the levels' calibration (`test/levels.test.js`). In the browser: `tools/match.mjs` (a whole Respawn team match between two pages) and `tools/uicheck.mjs` (screenshots, overflow at narrow widths, every control with trusted input).
- Browser checks run against `node tools/serve.mjs` (modules do not load from `file://`): `tools/realshot.mjs` for screenshots and page errors, `?demo=1` (bots on every seat) for unattended runs, `?lag=` for lag in solo play, and `tools/pair.mjs --local` / `--online` (two headless Edge pages: host, join, ready, start, walk, throw, chat both ways, the guest's page closed).
- `window.__moonshot` exposes `host`, `client`, `view`, `screen`, `room` (getters), `fps`, `errors` (caught page errors), `lanes()` (the client's lanes), `ice()` (PeerJS ICE states, and the last failed join's), `chat()`, plus `restart()`, `leave()`, `input`, `render` and frame counters for checks.
