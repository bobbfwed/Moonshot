# Moonshot

A multiplayer physics game for 2 to 4 players: walk on a tiny planet and throw rocks under real orbital gravity. A slow throw drops nearby, a throw at ring speed circles the planet and comes back, and the fastest are lost to space.

**Play it:** <https://bobbfwed.github.io/Moonshot/> (best on a PC, or on a phone held sideways)

## Status

Early preview (0.0.01): one device, you against three computer players. Online play with friends by room code is being built.

## How it plays

- Tap the planet to walk there.
- Drag back and release to throw a rock. The longer the drag, the faster the throw; a dotted line shows where the rock will go.
- Rocks are limited. Walk over one to pick it up; you can carry two.
- Three hits and you are out. The last one standing wins.

## Play on this computer without the internet

Open `index.html` in a browser.

## For developers

Static files only: no build step and no game server.

- `index.html`, `style.css`: the page and its styles
- `sim.js`: physics and rules (also runs in Node)
- `game.js`: 3D view, input and instruments
- `vendor/`: third-party libraries, unmodified
- `docs/DESIGN.md`: rules, architecture and network design

Tests: `node sim.test.js`

## License

Moonshot is free to play, study, change and share for any noncommercial purpose, as long as Brandon Nimon is credited. Selling it or using it commercially is not permitted. The terms are the PolyForm Noncommercial License 1.0.0, in [LICENSE.md](LICENSE.md), which also lists the third-party libraries (three.js and PeerJS, both MIT).
