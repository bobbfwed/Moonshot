# Moonshot

A multiplayer physics game for 2 to 4 players: walk on a tiny planet and throw rocks under real orbital gravity. A slow throw drops nearby, a throw at ring speed circles the planet and comes back, and the fastest are lost to space.

**Play it:** <https://bobbfwed.github.io/Moonshot/> (best on a PC, or on a phone held sideways)

## Status

Early preview (0.0.02): one device, you against up to three computer players, in rounds; the first to win three rounds wins the match. Online play with friends by room code is being built.

## How it plays

- Tap the planet to walk there.
- Drag back and release to throw a rock. The longer the drag, the faster the throw; a dotted line shows where the rock will go.
- Rocks are limited. Walk over one to pick it up; you can carry two.
- Three hits and you are out. The last one standing wins the round; the first to win three rounds wins the match.

## Play on this computer without the internet

The game is made of JavaScript modules, which browsers do not load from a double-clicked file, so it needs a small local server (this needs [Node.js](https://nodejs.org)):

- On Windows, double-click `play.bat`. It starts the server and opens the game; close its window to stop.
- Or run `node tools/serve.mjs` and open the address it prints (<http://localhost:5173/>). Add `--lan` to let a phone on the same Wi-Fi open it too.

## For developers

Static files only: no build step and no game server.

- `index.html`: the page (loads three.js, then `src/main.js` as a module)
- `src/sim/`: rules, physics, bots and snapshots; deterministic, also runs in Node
- `src/net/`: host and client sessions, the message protocol, and the transports between browsers
- `src/render/`: the 3D view (three.js)
- `src/ui/`: HUD, radar and input; `src/main.js` wires it all together; `src/style.css`; `src/version.js`
- `test/`: tests; `tools/`: local server (`serve.mjs`) and screenshot script (`realshot.mjs`)
- `vendor/`: third-party libraries, unmodified
- `docs/DESIGN.md`: rules, architecture and network design

Tests: `npm test` (no packages to install; checked with Node 24)

Page options: `?seed=N` (the match's random seed), `?demo=1` (computer players on every seat; you watch), `?players=2`, `3` or `4` (seats; default 4), `?lag=<ms>` (pretend slow link in solo play: one-way delay with 20% jitter and 3% of snapshots lost; shows the round trip in the corner). The page exposes `window.__moonshot` for automated checks.

## License

Moonshot is free to play, study, change and share for any noncommercial purpose, as long as Brandon Nimon is credited. Selling it or using it commercially is not permitted. The terms are the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md), which also lists the third-party libraries (three.js and PeerJS, both MIT).
