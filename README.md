# Moonshot

A multiplayer physics game for 2 to 8 players, online by room code: walk on a tiny planet and throw rocks under real orbital gravity. A slow throw drops nearby, a throw at ring speed circles the planet and comes back, and the fastest are lost to space.

**Play it:** <https://bobbfwed.github.io/Moonshot/> (best on a PC, or on a phone held sideways)

## Status

0.0.09: feel and feedback, with almost no reading. A hit is felt (the view jolts, the screen's edge flashes red, a phone buzzes) and seen (a hit feed by the scoreboard: who, how, whom, as small pictures). A **ring shot**, a rock that hits on its first pass round the world after going at least three quarters of the way round, has its own sound and a ring drawn round the world, and scores 2 in Respawn. Knocked out, you watch whoever hit you (tap a chip or press V to watch someone else). The end of a match shows awards: ring shots, best aim, most catches, longest shot. A first solo game shows the gestures as moving pictures.

Before that, 0.0.08: the room survives its host. When the host leaves or his phone drops out, another player's browser takes over the running match (a three-second NEW HOST countdown while everyone reconnects by themselves) and play goes on; the old host can come back and gets his seat back. After a reload the menu offers **Rejoin** for ten minutes. Sounds are placed correctly on worlds of every size.

Before that, 0.0.07: moves and rocks. Jump (hold to charge, see where you will land), catch (a quarter-second window that turns a hit into a rock in your hand), and three special rocks on the ground: heavy, splitter and mine; computer players use all of them. Two control schemes, a joystick on the screen or tap to walk, with Jump and Catch buttons. Fixed: a restart after being knocked out no longer gives a match in which you move extremely fast.

Before that, 0.0.06: online play with friends by room code (up to 8 players, people or computer players), with a lobby, chat, and players who drop out getting their seat back when they return. The host chooses the world (seven, or random), the mode (Last One Standing or Respawn), free-for-all or two teams, the number of seats, and how strong each computer player is. Solo play against up to seven computer players, with the same choices in a small panel before the match. Sound effects made in code, a settings panel, and installing as an app on a phone.

Release history: [CHANGELOG.md](CHANGELOG.md).

## How it plays

- Walk with the joystick on the screen (the default on a phone), or tap the planet to walk there (the default with a mouse); the settings switch between the two and put the joystick on either side. Keys: WASD or the arrows.
- Drag back and release to throw a rock (anywhere off the joystick and the buttons). The longer the drag, the faster the throw; a dotted line shows where the rock will go.
- **Jump**: hold the Jump button (or Space) to charge and let go to leap; a dotted arc shows where you will land. A hop timed well lets a ring shot pass under your feet; a charged jump crosses ground fast and gets you out of craters and over walls, but anyone can see where you will come down. You can throw from the top of a jump. Landing in lava costs a life.
- **Catch**: press Catch (or E) just as a rock reaches you: it goes into your hand instead of hitting you. Press too early or too late and you stand rooted for a moment.
- Rocks are limited. Walk over one to pick it up; you can carry two, and the one picked up first is thrown first (tap your rock marks, or Q, to swap them). About one in four is special: a **heavy** rock (dark, amber band) flies slower and knocks whoever it hits back; a **splitter** (three lobes, teal) breaks into three after 1.2 s of flight; a **mine** (a flat disc) arms where it lands and goes off when anyone comes near, its thrower included. The host can turn special rocks off.
- Two modes, the host's choice:
  - **Last One Standing**: three hits and you are out until the next round. The last one standing wins the round; the first to win the chosen number of rounds wins the match.
  - **Respawn**: nobody is out. A hit player vanishes and comes back 3 seconds later somewhere safe, unhittable for 2 seconds; his rocks drop where he was hit. A hit on someone else scores 1, or 2 for a ring shot; a hit on yourself costs 1 (meteors score nothing). The match lasts 3, 5 or 8 minutes, or until someone reaches 10, 15 or 20; a tie when the clock runs out is decided by the next point.
- **Teams** (either mode): two teams, A (a ring) and B (a diamond); the mark is on each player's pawn, chip and radar dot, so teams never depend on telling colours apart. Your own team's rocks still hurt: rings need care. In Last One Standing the last team with someone standing takes the round; in Respawn the team's points are added up, and a hit on a team-mate costs the team a point.
- **Ring shots**: a rock that hits someone on its first pass round the world, after going at least three quarters of the way round (270 to 450 degrees since it was thrown). A rock left circling for longer is an ordinary hit. It has its own rising sound, the thrower sees a ring flash round the world, the hit feed draws a circle round it, and in Respawn it scores 2 (in Last One Standing it takes one life, like any hit).
- **Seeing what happens**: when you are hit the view jolts, the edge of the screen flashes red and a phone vibrates (the settings turn the shake and the vibration off; the shake is off by default if your system asks for reduced motion). When your rock hits someone a mark flashes in the middle of the screen. A hit feed by the scoreboard shows the last four hits as pictures: the thrower's colour, how (a plain, heavy or splitter rock, a mine, a meteor, lava), the victim's colour. In Respawn the points rise from the thrower's chip.
- **When you are out** (and in the 3 seconds before a respawn) the camera follows a player still in, first whoever hit you; tap a player's chip or press V (Shift+V back) to watch someone else. An eye marks the chip you are watching; the controls that do nothing meanwhile are dimmed.
- **Awards** under the table at the end of a match: most ring shots, best aim (hits per throw, at least 5 throws), most catches and the longest shot, at most three, each a picture, a colour and one number.
- **First game**: in your first solo game a coach shows, as moving pictures, how to throw (a ghost finger drags back from your player), how to walk (the stick pulses, or a ghost taps the ground), and after three throws the ring-speed throw (the ORBIT mark on the gauge and a dotted ring round the world). A small x hides it for good; **Show the coach again** in the settings brings it back.
- **Computer players** come in three strengths: easy, normal and hard. They spread their attention over everyone, answer whoever attacked them, never aim at a team-mate, and never single out people.

## Worlds

- **Standard**: the game as first built; gentle hills and a few boulders (2-4 players).
- **Pebble**: a small, fast moon with craters and nowhere to hide (2-3).
- **Giant**: a large, slow planet with mountain ranges and passes; room for a crowd (4-8).
- **Rift**: deep trenches to shelter in and walls to hide behind (2-4).
- **Cinder**: seas of lava that swallow rocks and shape where anyone can go (2-6).
- **Frost**: ice plains to slide on and dust that slows you down (2-6).
- **Twin**: a moon of its own that bends the long shots (2-4).

Each world's layout varies with its seed; the host can roll a new one. `docs/WORLDS.md` describes them.
- Sound: effects made in code (throws, rocks flying past and landing, hits, the meteor warning, the countdown), no music. The speaker button at the top mutes them (M on a PC); the gear on the menu, in the lobby, and in the game menu opens the settings: volumes, render scale, keeping the screen on.

## On a phone or tablet

The game works by touch. A match needs the phone held sideways (the menu and the lobby work either way); a tablet is the most comfortable.

- **Controls**: on a phone the joystick is the default. Your right thumb walks with the stick in the bottom-right corner; your left thumb presses Jump and Catch in the bottom-left corner and drags anywhere on the view to throw (both thumbs work at once). The settings (**Controls**) switch to **Tap to walk** (tap the planet to walk there; Jump and Catch move to the bottom right) and (**Stick side**) put the joystick on the left for left-handed play.

- Sound starts after your first tap: phones do not allow a page to play sound before that. If the phone's silent switch is on, or the browser blocks sound, the game simply plays silently.
- During a match the screen is kept on, so it does not dim between throws (the settings can turn this off; some browsers do not allow it).
- If the picture is slow on an older phone, set **Render scale** to **Half** in the settings; on a fast phone, **Full** gives the sharpest picture.

**Install it as an app** (its own icon, opens full screen, no browser bars):
- Android (Chrome) and computers (Chrome or Edge): press **Install app** on the menu when it shows, or use the browser's menu, then **Install app** or **Add to Home screen**.
- iPhone and iPad (Safari): tap the Share button, then **Add to Home Screen**.

The installed game always loads the newest version from the internet; it does not work offline.

## Play online with friends

Up to eight players, each on his own device, wherever they are. Nobody runs a server: one player hosts in his browser and the others connect to him directly over the internet.

1. Everyone opens <https://bobbfwed.github.io/Moonshot/>.
2. The host enters a name and presses **Host a game**. The lobby opens with a five-letter room code at the top.
3. The host presses **Copy link** (or **Share** on a phone) and sends it to his friends, or reads them the code. They open the link and press **Join**, or type the code under **Join by code**.
4. In the lobby each player picks a colour and presses **READY**. The host picks the world (a card per world, with its map and the number of players it suits, or **Random**), the mode and its numbers (rounds to win and round length, or match length and score to reach), free-for-all or **2 teams**, the number of seats (2 to 8) and whether computer players fill the empty seats; he can also put a computer player on a seat, take one off, set how strong each one is, move any seat to the other team, **even out** the teams, or remove a player. Guests see the chosen world larger, and may switch their own team before pressing Ready. **START** works once at least two seats are filled, each team has a player, and everyone is ready. The chat is beside the seats.
5. In a match, the chat is the speech button at the top (Enter on a PC); the menu button there has **Leave**, and for the host **Back to lobby**. After a match everyone goes back to the lobby by themselves after a few seconds.
6. Someone who joins during a match watches until the next round, then takes a computer player's seat (in Respawn, which has no rounds, at once, with that seat's score). A player whose connection drops is replaced by a computer player at once, which keeps his lives and wins; his page reconnects by itself and he gets his seat back.
7. If the host leaves (or his connection dies), the room goes on: another player's browser becomes the host (the guest on the lowest seat), everyone else reconnects to it by himself, and a running match carries on after a three-second NEW HOST countdown. If the host's page vanished without a word, this takes about ten seconds, and at most the last two seconds of play are lost. The old host can join again as an ordinary player and gets his seat back. The room's code keeps working: the new host takes it over as soon as the old host's page is gone (within a few seconds after Leave; after a crash only once the matchmaking service notices the old page has gone, while everyone already in carries on). Nobody outside the room can step in as its new host: players only ever follow the address their own host gave them, and no host learns anything about a player that works in another room.
8. If your page reloads or closes by accident, open the game again: for ten minutes the menu shows **Rejoin** with the room's code, which puts you back on your seat.

The first connection goes through the free public PeerJS service, which only introduces the browsers to each other; the game then travels directly between them, or through the game's relay server when two networks cannot reach each other directly (two players on the same wifi, strict routers, some mobile networks). A network that blocks all of this (some offices, hotels and schools, a strict firewall or VPN) shows "a network in between blocks the link"; <https://bobbfwed.github.io/Moonshot/tools/net-check.html> shows what a device's network allows.

## Play on this computer without the internet

The game is made of JavaScript modules, which browsers do not load from a double-clicked file, so it needs a small local server (this needs [Node.js](https://nodejs.org)):

- On Windows, double-click `play.bat`. It starts the server and opens the game; close its window to stop.
- Or run `node tools/serve.mjs` and open the address it prints (<http://localhost:5173/>). Add `--lan` to let a phone on the same Wi-Fi open it too.

## For developers

Static files only: no build step and no game server.

- `index.html`: the page (loads three.js and PeerJS, then `src/main.js` as a module)
- `src/sim/`: rules, physics, bots and snapshots; deterministic, also runs in Node
- `src/net/`: host and client sessions, the message protocol, the transports between browsers (PeerJS, BroadcastChannel, in-memory), the heartbeat, the checkpoints that let another player take a room over, room codes, chat rules, the relay settings
- `src/render/`: the 3D view (three.js)
- `src/audio/`: sound effects made in code (`synth.js`), the master chain (`mix.js`), the volume settings (`groups.js`), the player (`sound.js`) and what is heard when (`hooks.js`)
- `src/ui/`: menu, lobby, chat, HUD, radar, input, notices, overlays, the settings panel, screen preferences, keeping the screen on, installing; `src/main.js` wires it all together; `src/style.css`; `src/version.js`
- `manifest.webmanifest`, `sw.js` (a service worker that does nothing, so browsers offer to install), `icons/`
- `test/`: tests; `tools/`: local server (`serve.mjs`), screenshot script (`realshot.mjs`), two-browser checks (`pair.mjs`; `handover.mjs`: three pages, the host leaving on purpose and vanishing, Rejoin, a fourth page joining after the hand-over, a hand-over in the lobby; and `match.mjs`: a whole Respawn team match between two pages, then a jump, a catch and a mine between them), the interface check (`uicheck.mjs`: screenshots and every control pressed at desktop and phone sizes, both control schemes with several fingers at once, and restarts), network check page (`net-check.html`)
- `vendor/`: third-party libraries, unmodified
- `docs/DESIGN.md`: rules, architecture and network design

Tests: `npm test` (no packages to install; checked with Node 24). Online play end to end: `node tools/pair.mjs --local` (two headless Edge pages through BroadcastChannel) or `--online` (through the real PeerJS service; `--relay` forces the relay).

Page options:
- `?join=CODE`: the menu with that room code filled in (what an invite link is)
- `?online=host&code=ABCDE`, `?online=join&code=ABCDE`: host or join over the internet at once
- `?local=host&code=ABCDE`, `?local=join&code=ABCDE`: the same between tabs of one browser, no internet
- `?name=Ann`: the name to use; `?auto=1`: for automated checks, a guest readies at once and a host starts as soon as another person is in and everyone is ready; `?relay=only`: online connections only through a relay
- Solo play at once (without the solo panel): `?solo=1`, `?demo=1` (computer players on every seat; you watch), `?players=2` to `8` (seats; default 4), `?lag=<ms>` (pretend slow link: one-way delay with 20% jitter and 3% of snapshots lost; shows the round trip); `?seed=N` sets the match's random seed; with them `?world=<id>` (`standard`, `pebble`, `giant`, `rift`, `cinder`, `frost`, `twin` or `random`; `&wseed=N` its layout), `?mode=lms` or `respawn`, `?level=easy`, `normal` or `hard`, `?teams=1` (two teams), `?rocks=plain` (no special rocks)
- `?sound=0`: start muted (this page only; the saved setting is not changed)
- `?controls=stick` or `tap`: this page's control scheme (the saved setting is not changed)

The page exposes `window.__moonshot` for automated checks.

## License

Moonshot is free to play, study, change and share for any noncommercial purpose, as long as Brandon Nimon is credited. Selling it or using it commercially is not permitted. The terms are the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md), which also lists the third-party libraries (three.js and PeerJS, both MIT).
