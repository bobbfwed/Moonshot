# Moonshot: plan

The design, the decisions made so far, the open questions and the build order. Read this before
changing anything, and keep it up to date when a decision is made. The technical design (files,
messages, lag handling) is in `docs/DESIGN.md`.

## 1. The game in short

Two to eight players walk on a small world and throw rocks at each other under real
inverse-square gravity. A slow throw drops nearby. A throw at about ring speed circles the world
at head height and keeps coming back. A faster one flies out and returns to where it was thrown.
Too fast and the rock is lost, to come back later as a meteor. Rocks are a limited supply that
must be picked up. Empty seats can be filled by computer players.

What the owner asked for, and what every decision is measured against:
- Multiplayer first: fun because other people are in the same physics.
- Easy to understand by watching, hard to master. Little reading.
- Technical, with depth and real decisions. Not a party game, not cute.
- Playable on a PC and on a phone held sideways, hosted on GitHub Pages with no server.
- Unique: not a copy of an existing game.

## 2. Decisions

Decisions by the owner are marked (owner). The rest are the maintainer's and may be overruled.

### 2026-12-12
- (owner) Moonshot is the game to build. The other concepts and toys in the parent folder are
  kept, not discarded.
- (owner) Online play by room code, each player on his own device, no game server.
- (owner) Code, lobby, chat and conventions are taken from the owner's earlier games where they
  fit (`C:\Apps\No Receipt No Mercy`, `C:\Apps\Factory Spaghetti`), and the licence is the same:
  PolyForm Noncommercial 1.0.0 with a Required Notice crediting Brandon Nimon.
- (owner) The same relay (TURN) account as the two earlier online games is used.
  (owner, 2026-12-26) All his games move to a nearer relay, a free Metered account; the older one stays as
  the spare. The free amount is small, probably 500 MB a month for all the games together, and is shown at
  dashboard.metered.ca. It went into 0.1.00 without a new version number, by his decision.
- (owner) Commits are authored as Brandon Nimon <bnimon@gmail.com>. Commit after every round of
  changes. Push after each significant update, so the owner can try the latest version on his
  phone while away.
- (owner) Versions: everything in the build order of section 4 is the initial work and stays below
  0.1.00 (releases 0.0.01, 0.0.02 and so on). When all of it is complete, that version is 0.1.00.
  (This replaces an earlier answer that online play would be 0.1.00. Three releases were pushed
  under the numbers 0.1.00, 0.1.01 and 0.1.02 before the owner corrected this; they are now
  0.0.03, 0.0.04 and 0.0.05. The commit messages of that time still carry the old numbers, since
  history is never rewritten; CHANGELOG.md has the table.)
- (owner, after playing on his phone) Controls on a phone: a joystick circle on the right of the
  screen to walk, and drag-to-shoot anywhere else on the screen, in place of tapping the planet
  to walk; or let the player choose between the two schemes. Built as a setting: Joystick (the
  default on touch devices) or Tap to walk (the default with a mouse), with the joystick's side
  switchable for left-handed players.
- (owner, bug found while playing) After being knocked out, pressing the restart button made the
  player move extremely fast in the new match. Fixed in 0.0.07. The cause: when a new match's
  start message and its first snapshot arrived in the same frame (always so in solo play), the
  client kept the old match's clock, and its rule that the clock never runs backwards held the
  view seconds ahead of the new match, so the player's predicted position raced ahead (27 units
  a second drawn against 3 on the host). Now the clock is worked out afresh when a match
  begins, every match has a number, and anything left over from the match before is ignored.
- (owner) While the owner is away: build his list first, then add what play-testing shows makes
  the game more fun; write every such decision here with its reason so it can be undone.
- (owner) Worlds a host can choose: a set of sizes and gravities (a small fast moon, the standard
  world, a large slow planet), and a world with a moon of its own. Not chosen for now: a spinning
  world, a world with thick air.
- (owner) Terrain and obstacles, all four kinds: mountains and passes; cover (boulders and
  walls); craters and trenches; hazard ground (lava, ice, dust).
- (owner) Knockouts: both modes, the host chooses. Last One Standing (rounds, lives, knocked-out
  players watch) and Respawn (back in after a few seconds, most hits wins).
- (owner) Extra moves and options: jump (a real ballistic hop), catch (a timed catch of an
  incoming rock), teams (2 against 2), and up to 8 players.
- (owner) Rocks come in a few kinds found on the ground, not one type.
- (owner) Sound: effects made in code, with a volume setting and a mute. No music.
- Players are kept in step by snapshots from the host, not by replaying identical steps as the
  earlier games do: this is a real-time physics game, and rocks follow exact gravity, so each
  browser can carry them forward along their orbits between snapshots. Reason: lockstep would
  need every browser to compute floating-point physics identically and would stall on one slow
  player.
- The 3D library three.js (version 0.149, MIT) is used for drawing, as a file under `vendor/`.
  The earlier game Towers and Tunnels wrote its own renderer for speed with hundreds of workers;
  Moonshot draws a few dozen objects, so a library costs nothing that matters and saves much.

### Online play (0.0.03), decided while building it
- Snapshots travel on a second, unreliable connection per player (no resending, any order), so a
  lost one never holds up the next. Everything that must arrive (commands, lobby, chat) uses the
  reliable one. If the second connection cannot open, snapshots fall back to the reliable one.
- A hosted room starts with 4 seats and computer players filling the empty ones. A room is full
  only when no seat is open. Start needs at least two filled seats and every guest ready.
- After a match the room returns to the lobby after 10 seconds, in the same room, ready flags
  cleared.
- A player whose connection drops is replaced by a computer player at once and gets his seat,
  lives and round wins back when he returns (recognised by a token kept in his browser). In the
  lobby a dropped player's seat is held for 15 seconds.
- If the host leaves, the room ends for everyone. Handing the room over to another player is
  step 7 of the build order.
- A kicked player cannot rejoin that room.
- Eight player colours: coral, teal, amber, violet, green, sky, pink, silver.
- A join that gets no answer for 20 seconds is reported as "no such room": the public
  introduction service does not always say that a room does not exist.

### Sound and settings (0.0.04), decided while building it
- Your own throw sounds when you let go, not when the host confirms it: waiting made it feel late.
- Other players' sounds are always quieter than your own, and quieter and duller the further
  round the world they are.
- A rock about to pass close gives a short warning whoosh, louder the closer it will pass; a
  ring shot coming round again may whoosh again.
- The mixer is louder than in the earlier games (input level 1, not 0.7) because phone speakers
  are small; a limiter keeps the peak under 0.9.
- Settings: master, game and interface volume, mute (also the M key and a button in the top
  bar), render scale (auto, full, half), keep the screen awake during a match.
- "Reduced effects" was left out: the renderer has no such switch yet.
- The service worker does nothing; it exists only so a phone offers "install". There is no
  offline play.

### Worlds and terrain (0.0.05), decided while building it
- The seven worlds are standard, pebble, giant, rift, cinder, frost and twin; `docs/WORLDS.md`
  describes the data and how to add one. Until the lobby offers them, a solo match takes
  `?world=<id>`.
- Slopes never stop a walker; only cover and lava do. A walker finds his way round them over a
  coarse grid of the world, re-planned every 8 steps so each browser plans the same path as the
  host.
- A rock that lands on cover drops to its foot. A rock lying on dust is half buried and takes
  0.6 seconds to dig out.
- Lava swallows rocks; they come back as meteors. Meteors land on free ground only.
- Every world must still allow some full ring orbits, and every spawn must be reachable from
  every other: both are tested for twenty seeds of each world.
- Measured over twenty all-computer matches per world: rounds average 50 seconds (pebble) to
  98 seconds (twin), with 6 to 13 hits a minute. No world needed retuning on those numbers.

### Match options (0.0.06), decided while building it
- A hosted room starts on the standard world, Last One Standing, free-for-all, 4 seats, computer
  players of normal strength filling the empty seats.
- Respawn: back after 3 seconds at least 5 units from everyone where possible, 2 seconds safe,
  carried rocks dropped where hit. A point for a hit, minus one for hitting yourself or a
  team-mate. A clock (3, 5 or 8 minutes) or a score to reach (10, 15, 20); a tie plays on until
  the next point.
- Teams are told apart by a mark (a ring for A, a diamond for B) on the pawn, the chip and the
  radar, not by colour, so player colours stay personal.
- A random world is picked among those that suit the number of seats.
- Computer players: three strengths. Over 200 one-against-one rounds hard beats normal 74% of
  the time and normal beats easy 73.5%. Against a player who stands still, three easy ones take
  about 130 seconds to land three hits, normal 85, hard 49. They give less weight to anyone who
  has thrown nothing for 10 seconds, and more to whoever attacked them last. A first solo game
  defaults to easy.
- With more than 4 players the chips in the top bar turn compact; names are in the scoreboard.

### Moves and rocks (0.0.07), decided while building it
- Controls: Joystick is the default on a touch screen, Tap to walk with a mouse; the side
  setting mirrors both layouts for left-handed players. The joystick gives a direction only
  (no slow walk), and the camera stops turning by itself while you steer. Turning the view
  moved from Q/E to Z/X on a keyboard.
- Jump: the upward speed is worked out exactly for inverse-square gravity, so the top of a full
  jump is 1.75 above the ground on every world. A jump can never exceed 85% of the speed a
  ring shot needs, so on the small world it carries little forward. Jump with the joystick
  centred is a hop on the spot.
- Catch: it never undoes a hit that landed before the press reached the host; a press up to
  50 ms early counts as now. Computer players try it 0.9 to 1.4 times a minute and succeed 71%
  to 84% of the time.
- Rock kinds: each rock's kind is fixed for the match from the world's seed, and no special
  rock lies within 5 units of a starting place. A heavy rock cannot be thrown faster than
  1.03 times ring speed (it cannot escape). A splitter's parts hit within 0.65 (a whole rock:
  0.75). Only a thrown mine arms; it goes off by distance to the feet, so a jump clears it.
  Over 20 matches per world no kind made more than 20% of the hits, so nothing was retuned.
- Computer players after the change: hard beats normal 70.5%, normal beats easy 79.0% (at the
  top of the 65-80% aimed for; to watch). A player standing still lasts about 124 seconds
  against three easy ones and 61 against normal.
- (Settled in 0.0.08: the scripted check that lost throws while Jump was held was at fault,
  not the game.)

### The room survives its host (0.0.08), decided while building it
- The heir is the guest on the lowest seat; with no seated guest, the first watcher who joined.
- A copy of the match goes to the heir every 2 seconds (7 KB with 4 seats, 15 KB with 8 on the
  giant world; half a millisecond to pack). The world is never sent: it is rebuilt from its seed.
- After a take-over the match's clock is set back 3 seconds ("NEW HOST" countdown) and nothing
  moves meanwhile. Measured: a host who leaves on purpose, everyone back in under 2 seconds
  over the internet; a host whose page dies, about 12 seconds.
- The old host's seat is played by a computer player until he comes back; he comes back as an
  ordinary player, not as the host. Anyone not back when the countdown ends gets a computer
  player keeping his seat.
- The heir takes over only when the broker says the old host's address is gone, or when the
  page answering there cannot prove it is the room.
- After taking over, the new host tries to claim the plain room code: often at first, then
  every 30 seconds, giving up after 5 minutes with one notice ("New players cannot join by
  code right now").
- Rejoin after a reload is offered for 10 minutes. (Changed in 0.0.10: it is also offered
  after pressing Leave, since a host who leaves may want back into the room another player now
  hosts, and a Leave can be a slip. It is forgotten only when the room is known to be over or
  closed to this player.)
- The hand-over on closing a page uses the browser's "page hidden for good" event only, and is
  best effort: a phone that does not let the messages out falls back to the 12-second path.
- Known limits, accepted: the heir holds what a host holds (he is trusted like a host);
  anyone who knows a room code can sit on that code once it is free, so newcomers by code
  reach him (joining by code has always meant trusting whoever holds it), though nobody
  already in the room follows him; a room member can slow others' return by a few seconds by
  crowding the heir's waiting address.
- The scripted "Jump held while another finger throws" failures of 0.0.07 were the check's
  fault (its player had no rock left in hand), not the game's. The check is fixed.
- Sound loudness by distance now uses the size and gravity of the world being played.

### Feel and feedback (0.0.09), decided while building it
- A ring shot is a hit on an opponent by a rock on its first pass round the world: it has
  turned between 270 and 450 degrees about the world's centre since it was thrown. It scores 2
  points in Respawn and takes one life as usual in Last One Standing. Reason for the upper
  limit: with no limit, ring shots gave 37.7% of all points, and nearly all were rocks that had
  circled for more than a lap and a quarter and hit someone by chance. With the limit they are
  2% of hits and 4.2% of points (20 matches per world: from 0.1 a match on the giant world to
  1.5 on the small one). A later hit by the same rock is an ordinary hit.
- On yourself or a team-mate a ring shot is an ordinary hit (minus one point). Meteors, mines
  and lava never count.
- In Respawn, +1, +2 or -1 rises from the thrower's chip.
- The hit feed sits beside the scoreboard with tap to walk and beside the power gauge with the
  joystick (elsewhere it covered the player on the smallest phones).
- Vibration: 60 ms when hit, 150 ms when knocked out of a round, 20 ms when your rock hits.
  Screen shake follows the system's "reduce motion" setting unless the player chooses.
- After being knocked out, and while waiting to respawn, the camera follows whoever hit you;
  a tap on a chip or the V key switches.
- Awards, at most three, in this order: ring shots, best aim (at least 5 throws), most catches,
  longest shot. Ties go to the lower seat. Computer players can win them.
- The first-game coach is stored as done only when finished or dismissed; settings can show
  it again.
- Computer players were not retuned: hard beats normal 70.5%, normal beats easy 79.0%.

### The owner's changes, part 1 (0.0.11), decided while building it
- Skip: the host works the rest of the round out in slices of at most 30 ms a frame, so the
  page never freezes; the end state is exactly what playing on would give (tested). Pages show
  "SKIPPING TO THE END", then the round's end. Nothing from the skipped part is played as
  sound or shown in the hit feed. The clients are told the size of the jump in time and move
  their clocks by it, so nobody is drawn racing afterwards (checked: 3.27 units a second
  against a walking speed of 3). Enter presses the button when it is showing, and opens the
  chat otherwise.
- View keys: the arrow keys were already walking keys, so they stay that; comma and full stop
  were added beside Z and X. A "watch the next player" button (key V) was added for when you
  are out.
- Names: no label for your own player or for the one the camera follows while you watch.
  Labels stack or move aside so they never cover a control, the middle of the screen or a
  player; on a phone a label goes below the feet when the top bar is in the way, and is left
  out when there is no room at all.
- Lives: the ring at the feet is split into one arc per life (lit for a life left, dimmed for
  one lost; a lost life blinks white first). Respawn keeps the whole ring.
- Frame cost with 8 players on the giant world: 0.46 to 0.50 ms, of which the names 0.02 ms.

### The end of a round (0.1.00), decided while building it
- The wait between rounds is set by the host: the winner (2.5 s) plus the highlights' length
  plus 6 s at most; cut to 5 s of standings once every connected person has seen or skipped
  the highlights. A player alone goes on as soon as he skips.
- The 15 seconds count the slow half second before each moment at its played length, so about
  three full clips fit, or up to five short ones. Two clips that overlap and share a player
  become one; another overlapping clip is trimmed or left out.
- Close calls come from thrown rocks only (not meteors or splitter parts). Lava is not a
  moment; a meteor's hit is. Moments scoring under 5 are not kept.
- The replay camera follows the clip's main player; for a throw from far round the world it
  follows the player hit, or the hit itself would be out of view.
- Each page keeps the last 12 s of pictures and those of the 8 best moments: at most about
  6.6 MB with 8 players on the giant world. A page that lacks a clip's pictures leaves that
  clip out. After a change of host the 8 best moments known 2 s before survive.
- Standings order: round wins, then hits in the match, then lives kept this round. In teams
  the team's row carries the pips. "R2" and the pips sit inside the clock's chip, because one
  more chip made the top bar three rows deep on the smallest phones.
- On a big screen the standings panel is drawn 1.4 times larger (it looked lost in the middle
  of a desktop screen).
- The changelog took the form of Factory Spaghetti's from this release; the README was
  rewritten with ten screenshots in `docs/screens/` and no status.

## 3. Design of what is still to be built

These are the maintainer's working designs for the owner's choices. Numbers are starting points
to be tuned by matches between computer players and then by people.

### 3.1 Worlds
A world is data, not code: radius, surface gravity, a list of terrain features, ground zones,
cover objects, an optional moon, a palette, and how many players it suits. The host picks one in
the lobby; a seed varies the details. Planned presets:

| World | Radius | Feel | Terrain | Players |
|---|---|---|---|---|
| Standard | 10 | the game as first built | gentle hills, a few boulders | 2-4 |
| Pebble | 7 | fast orbits, nowhere to hide | craters | 2-3 |
| Giant | 16 | slow orbits, long walks, room for a crowd | mountain ranges with passes | 4-8 |
| Rift | 10 | deep trenches to shelter in | trenches, walls | 2-4 |
| Cinder | 12 | lava seas shape where anyone can go | lava, ridges | 2-6 |
| Frost | 12 | sliding on ice | ice plains, dust, boulders | 2-6 |
| Twin | 10 plus a moon | the moon bends long shots | light terrain | 2-4 |

### 3.2 Terrain
- Height is a function of direction from the world's centre, built from a short list of
  features that every browser evaluates the same way: mountains and ridges (raised), craters
  (a bowl with a rim) and trenches (sunk, along an arc). No big tables to send.
- A rock lands where it meets the ground. A throw leaves the hand 1.2 above the ground the
  thrower stands on, so high ground throws over things and low ground throws into rims. A ring
  shot is blocked by any peak taller than its path: rings must be threaded through passes.
- Walking follows the ground. Slopes slow a walker; only cover, lava and cliffs stop him.
  Computer players find their way on a coarse grid of the world.
- Hazard ground: lava cannot be walked on, and a rock that lands in it is lost (it comes back
  as a meteor). Ice: a walker keeps his momentum and slides. Dust: walking is slow and a rock
  lands half buried, taking a moment to dig out.
- Cover: boulders and walls stop rocks and walkers.

### 3.3 Game modes
- Last One Standing: rounds, three lives, first to three round wins. Knocked-out players watch.
- Respawn: no knock-out. A hit player returns after 3 seconds at a safe spot. Most hits when the
  clock ends, or first to a target.
- Teams: two teams. A team-mate's rock still hurts, so rings need care.
- Eight players on the worlds that suit them; six rocks per seat as now.

### 3.4 Moves
- Jump: hold the jump button to charge, release to leap along the way you face. In the air the
  jumper is a body under gravity like a rock: he cannot turn, walk or dodge, and lands where the
  ground meets him.
- Catch: the catch button opens a short window (about a quarter of a second). A rock arriving in
  the window is caught and carried. A miss roots the player for most of a second.

### 3.5 Rock kinds
Plain rocks are the majority. A few special kinds are told apart by shape and colour, with no
text: a heavy rock that knocks the target back; a splitter that becomes three after a moment in
flight; a mine that arms where it lands. A host setting turns the special kinds off.

### 3.6 Sound
Effects made in code (throw, flight past, impact, hit, pick-up, warning, countdown, menu), with
a volume setting and a mute, as in the earlier games.

### 3.7 The room survives its host
Phones drop pages all the time, so a room must not die with the page that opened it. The host
names an heir (the human guest on the lowest seat) and sends him a full copy of the match every
2 seconds. If the host leaves or is lost, the heir's browser becomes the host from that copy,
the others re-connect by themselves, and play resumes after a 3-second "NEW HOST" countdown.
The old host can come back as an ordinary guest and gets his seat back. After a reload the menu
offers "Rejoin ABCDE" for 10 minutes.

Addresses (changed after a review of the first build, before anything was published). The first
build gave each new host a guessable address (the code plus a number), which anyone knowing the
code could occupy in advance and so draw the players to himself. Decided instead:
- The room's public address is always the plain code, held by one browser at a time, as before.
- The next host's address is the heir's own private connection id, which the broker already
  holds for him alone and which only the people in the room are told, by the host.
- A guest only ever re-connects to an address his host told him. The heir takes over only when
  the broker says the old host is really gone, so a heir with a bad connection does not split
  the room in two.
- After taking over, the new host also claims the plain code as soon as it is free, so joining
  by code works as before.
- A host must prove it is the room before a returning player tells it anything (added after a
  second review). An address alone proves nothing: when a host's page dies, its address is free
  for anyone who knows it. So each player gets a secret key from the host when first welcomed;
  the keys travel to the heir with the copy of the match. A returning player first asks the
  page at the address to prove it knows his key, and only then says who he is. A newcomer
  joining by code has nothing to check, exactly as before.
- A player's permanent identity never leaves his browser: each room gets a token made from it
  and the room code, so a host learns nothing he could use in another room.

### 3.8 Feel and feedback (maintainer's addition, release 0.0.09)
Added under the owner's "add what makes it more fun". Reason: the rules are complete, but a
match is hard to read at a glance and the game's signature skill, a rock thrown right round
the world, is not recognised. All of it with pictures and marks, not words.
- Feeling a hit: a short screen shake, a red edge flash, a phone vibration; settings for both.
- A hit feed without words: who, how (which rock kind), whom.
- Ring shots: a hit by a rock that went at least three quarters of the way round the world is
  marked, has its own sound, and scores 2 points in Respawn (1 life as usual otherwise). To be
  undone or retuned if it gives more than about a third of the points.
- After being knocked out, the camera follows a player who is still in.
- Up to three awards under the end-of-match table (ring shots, best aim, catches, longest shot).
- A first-game coach shown as moving pictures: the throw, the walk, the orbit mark.

### 3.9 The owner's six changes of 2026-12-13, then version 0.1.00
(owner) After playing, the owner asked for six changes and said the release with them is 0.1.00.
His words are in the two briefs under `.claude/briefs/`. How they are being built:

Release 0.0.11:
- Skip when only computer players are left: in Last One Standing, once no person is still in
  the round, the host has a button that works the rest of the round out at once, with the same
  result as playing it. (Read as "the rest of the round": everyone is back in the next round.)
- Turning the view: the keys Z and X stay; comma / full stop are added (the arrow keys walk); with
  a keyboard, every on-screen button that has a key shows it; the view buttons get their own
  icon (they looked like restart).
- Names over the other players, shown only while most of that player is truly visible (not
  behind the horizon, terrain or cover), so a name never gives a hidden player away. Computer
  players are named by seat, dimmer. A setting turns names off.
- Lives on the player model in the same language as the rings for rocks carried, and as pips
  after the name.

Release 0.1.00, the end of a round as one sequence:
- The winner (camera on him, name large), then the highlights (at most 15 seconds, at most 5
  clips), then the standings, then the next round.
- Highlights are chosen by a score that puts people first: a person hitting a person counts
  three times a hit between computer players; ring shots, jump shots, catches, close calls and
  the hit that decided the round count extra; a clip between computer players is used only
  when fewer than three clips involve a person.
- Each player can skip his own highlights; the next round starts when everyone has finished or
  skipped, and never later than the full length. A setting turns highlights off.
- Standings: taken from the game the owner named is the idea only (results that build up: this
  round's win pops in, rows slide to their new order, the leader marked), in this game's own
  look. One pip per round win needed, so "who is winning and how far from the match" is read
  at a glance; the top bar shows the round and the pips during play.

With 0.1.00 the owner also asked (2026-12-13):
- (owner) The README gets screenshots and carries no status and no development notes; the
  README of his game Factory Spaghetti is the model (a description, a picture at the top, the
  link to play, more pictures for desktop and phone, what the game does, how to run it, the
  licence). Pictures live in `docs/screens/`.
- (owner) The changelog is to be kept up after 0.1.00: every release gets an entry saying what
  a player will notice, in the form of Factory Spaghetti's (New, Better, Fixed).

## 4. Build order and status

One release per push. Every commit message ends with the release it belongs to.

| Step | What | Release | Status |
|---|---|---|---|
| 0 | The single-device toy, published | 0.0.01 | done, pushed |
| 1 | Multiplayer-ready core: host and client parts, 2-4 seats, rounds and matches, solo play through the same path with simulated lag | 0.0.02 | done, pushed |
| 2 | Online play: connections, relay, room codes, menu, lobby, chat, lost-connection handling | 0.0.03 | done, pushed |
| 3 | Worlds and terrain: the world as data, heights, cover, hazard ground, the presets, the moon; the host choosing a world in the lobby | 0.0.05, 0.0.06 | done, pushed |
| 4 | Modes: Respawn, teams, up to 8 players, levels of computer player | 0.0.06 | done, pushed |
| 5 | Moves and rocks: jump, catch, the special rock kinds; joystick controls | 0.0.07 | done, pushed |
| 6 | Sound effects, settings, install as an app (done, 0.0.04); a pass on real phones (open) | 0.0.04 | mostly done |
| 7 | The room survives its host (another player's browser takes over the match; a Rejoin button after a reload), tuning by many matches | 0.0.08 | done, pushed |
| 8 | Feel and feedback (section 3.8; maintainer's additions under the owner's "add what makes it more fun") | 0.0.09 | done, pushed |
| 9 | Polish from a test of the published 0.0.09 in a real browser: Rejoin still offered after pressing Leave, end panel names beside their colour marks, the menu's gear and the settings panel on a phone held sideways | 0.0.10 | done, pushed |
| 10 | The owner's changes after playing, part 1: skip when only computer players are left, view keys and key labels, names over visible players, lives on the player (section 3.9) | 0.0.11 | done, pushed |
| 11 | The owner's changes, part 2: the end of a round as winner, highlights, standings (section 3.9); README with screenshots; changelog in its lasting form | 0.1.00 | done, pushed |

Everything the owner listed is now built. (owner, 2026-12-13) The owner has played it and decided: the release that
completes steps 10 and 11 is version 0.1.00.

### Next up (found by a test of the published 0.1.00 on 2026-12-13, not yet fixed)
1. In an online room, computer players are named just "CPU" in the top bar and the standings,
   so two rows read the same; the labels over them say "CPU 3", "CPU 4". Name them by seat
   everywhere, as solo play does.
2. On a phone held sideways the winner's name sits at the bottom of the screen, over scenery,
   and is harder to read than on a desktop. Give it a backing or a clearer place.
3. A name label can sit under the view buttons at the bottom right.
4. The standings stay only about 2 seconds after they finish building when nobody skips; that
   felt short. Consider counting the 5 seconds from the end of the build-up.
5. Not re-tested on the published 0.1.00: the host leaving and Rejoin over the internet (the
   scripted check passes; last seen working on the published 0.0.09).
6. Readings of the owner's requests he may want changed: "simulate the rest of the game" was
   built as the rest of the round; the wait between rounds is up to about 24 seconds; a skipped
   part of a round has no highlights.
7. A pass on real phones is still open (nothing since 0.0.06 has been on one).

## 5. Open questions for the owner

None are blocking. Each has the answer being used until the owner says otherwise.

- Should the release tags (`v0.0.01` and later) be pushed to GitHub? Used for now: tags are made
  locally and not pushed.
- The licence in the earlier games covers "the dialogue, the drawings, the sounds"; Factory
  Spaghetti licenses its content separately under CC BY-NC-SA. Used for now: one licence for
  everything, as in No Receipt, No Mercy.

## 6. Immediate fixes

Observed changes by the designer.

- While playing on the phone (playing single player), bots were moving around quickly or glitching in some way that did not look correct. It was observed 4 or 5 times across two different games. I was playing with respan on Ember with 6 bots.
- The end-of-round replay was not obvious that it was happening, or even a replay. The sequence should be: fanfare sounds, then the winner board, then the winner board moves to the side of the screen, then the winning player gets their replays with short fade-to-blacks between each sequence. If possible, the replays should be from other angles than the default overhead, to make them stand out more. Do 2 more replays to make it longer. Default to showing the chat screen so people can talk during the sequence. The player's name should stay on the screen (either by the player or at the top or bottom).
- End ending menu needs to have a "return to lobby" options (in addition to start, or play again, or whatever option is there now).