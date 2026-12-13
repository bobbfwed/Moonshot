# Moonshot

A multiplayer physics game for 2 to 4 players, online by room code: walk on a tiny planet and throw rocks under real orbital gravity. A slow throw drops nearby, a throw at ring speed circles the planet and comes back, and the fastest are lost to space.

**Play it:** <https://bobbfwed.github.io/Moonshot/> (best on a PC, or on a phone held sideways)

## Status

0.1.01: online play with friends by room code (up to 4 players, people or computer players), with a lobby, chat, and players who drop out getting their seat back when they return. Solo play against up to three computer players as before. Matches are rounds; the first to win the chosen number of rounds wins. Sound effects made in code, a settings panel, and installing as an app on a phone.

## How it plays

- Tap the planet to walk there.
- Drag back and release to throw a rock. The longer the drag, the faster the throw; a dotted line shows where the rock will go.
- Rocks are limited. Walk over one to pick it up; you can carry two.
- Three hits and you are out. The last one standing wins the round; the first to win three rounds wins the match.
- Sound: effects made in code (throws, rocks flying past and landing, hits, the meteor warning, the countdown), no music. The speaker button at the top mutes them (M on a PC); the gear on the menu, in the lobby, and in the game menu opens the settings: volumes, render scale, keeping the screen on.

## On a phone or tablet

The game works by touch. A match needs the phone held sideways (the menu and the lobby work either way); a tablet is the most comfortable.

- Sound starts after your first tap: phones do not allow a page to play sound before that. If the phone's silent switch is on, or the browser blocks sound, the game simply plays silently.
- During a match the screen is kept on, so it does not dim between throws (the settings can turn this off; some browsers do not allow it).
- If the picture is slow on an older phone, set **Render scale** to **Half** in the settings; on a fast phone, **Full** gives the sharpest picture.

**Install it as an app** (its own icon, opens full screen, no browser bars):
- Android (Chrome) and computers (Chrome or Edge): press **Install app** on the menu when it shows, or use the browser's menu, then **Install app** or **Add to Home screen**.
- iPhone and iPad (Safari): tap the Share button, then **Add to Home Screen**.

The installed game always loads the newest version from the internet; it does not work offline.

## Play online with friends

Up to four players, each on his own device, wherever they are. Nobody runs a server: one player hosts in his browser and the others connect to him directly over the internet.

1. Everyone opens <https://bobbfwed.github.io/Moonshot/>.
2. The host enters a name and presses **Host a game**. The lobby opens with a five-letter room code at the top.
3. The host presses **Copy link** (or **Share** on a phone) and sends it to his friends, or reads them the code. They open the link and press **Join**, or type the code under **Join by code**.
4. In the lobby each player picks a colour and presses **READY**. The host sets the number of seats (2 to 4), the rounds to win (1, 3 or 5), the round length (2, 3 or 4 minutes) and whether computer players fill the empty seats; he can also put a computer player on a seat, take one off, or remove a player. **START** works once at least two seats are filled and everyone is ready. The chat is beside the seats.
5. In a match, the chat is the speech button at the top (Enter on a PC); the menu button there has **Leave**, and for the host **Back to lobby**. After a match everyone goes back to the lobby by themselves after a few seconds.
6. Someone who joins during a match watches until the next round, then takes a computer player's seat. A player whose connection drops is replaced by a computer player at once, which keeps his lives and wins; his page reconnects by itself and he gets his seat back. If the host leaves, the room ends.

The first connection goes through the free public PeerJS service, which only introduces the browsers to each other; the game then travels directly between them, or through the game's relay server when two networks cannot reach each other directly (two players on the same wifi, strict routers, some mobile networks). A network that blocks all of this (some offices, hotels and schools, a strict firewall or VPN) shows "a network in between blocks the link"; <https://bobbfwed.github.io/Moonshot/tools/net-check.html> shows what a device's network allows.

## Play on this computer without the internet

The game is made of JavaScript modules, which browsers do not load from a double-clicked file, so it needs a small local server (this needs [Node.js](https://nodejs.org)):

- On Windows, double-click `play.bat`. It starts the server and opens the game; close its window to stop.
- Or run `node tools/serve.mjs` and open the address it prints (<http://localhost:5173/>). Add `--lan` to let a phone on the same Wi-Fi open it too.

## For developers

Static files only: no build step and no game server.

- `index.html`: the page (loads three.js and PeerJS, then `src/main.js` as a module)
- `src/sim/`: rules, physics, bots and snapshots; deterministic, also runs in Node
- `src/net/`: host and client sessions, the message protocol, the transports between browsers (PeerJS, BroadcastChannel, in-memory), the heartbeat, room codes, chat rules, the relay settings
- `src/render/`: the 3D view (three.js)
- `src/audio/`: sound effects made in code (`synth.js`), the master chain (`mix.js`), the volume settings (`groups.js`), the player (`sound.js`) and what is heard when (`hooks.js`)
- `src/ui/`: menu, lobby, chat, HUD, radar, input, notices, overlays, the settings panel, screen preferences, keeping the screen on, installing; `src/main.js` wires it all together; `src/style.css`; `src/version.js`
- `manifest.webmanifest`, `sw.js` (a service worker that does nothing, so browsers offer to install), `icons/`
- `test/`: tests; `tools/`: local server (`serve.mjs`), screenshot script (`realshot.mjs`), two-browser check (`pair.mjs`), network check page (`net-check.html`)
- `vendor/`: third-party libraries, unmodified
- `docs/DESIGN.md`: rules, architecture and network design

Tests: `npm test` (no packages to install; checked with Node 24). Online play end to end: `node tools/pair.mjs --local` (two headless Edge pages through BroadcastChannel) or `--online` (through the real PeerJS service; `--relay` forces the relay).

Page options:
- `?join=CODE`: the menu with that room code filled in (what an invite link is)
- `?online=host&code=ABCDE`, `?online=join&code=ABCDE`: host or join over the internet at once
- `?local=host&code=ABCDE`, `?local=join&code=ABCDE`: the same between tabs of one browser, no internet
- `?name=Ann`: the name to use; `?auto=1`: for automated checks, a guest readies at once and a host starts as soon as another person is in and everyone is ready; `?relay=only`: online connections only through a relay
- Solo play at once: `?solo=1`, `?demo=1` (computer players on every seat; you watch), `?players=2`, `3` or `4` (seats; default 4), `?lag=<ms>` (pretend slow link: one-way delay with 20% jitter and 3% of snapshots lost; shows the round trip); `?seed=N` sets the match's random seed
- `?sound=0`: start muted (this page only; the saved setting is not changed)

The page exposes `window.__moonshot` for automated checks.

## License

Moonshot is free to play, study, change and share for any noncommercial purpose, as long as Brandon Nimon is credited. Selling it or using it commercially is not permitted. The terms are the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md), which also lists the third-party libraries (three.js and PeerJS, both MIT).
