# Moonshot

A multiplayer physics game for 2-4 players: walk on a tiny planet and throw rocks under real orbital gravity. Slow throws drop, ring-speed throws circle the planet and come back, and the fastest are lost.

Static files only: no build step and no game server. Designed to be hosted on GitHub Pages and played on PC or on a phone held sideways.

## Run it

Open `index.html` in a browser.

For online play the page must be served over http(s). Any static file server works, for example:

```
npx http-server -p 8080
```

then open `http://localhost:8080/`.

## Tests

```
node sim.test.js
```

## Layout

- `index.html`, `style.css`: the page and HUD styles
- `sim.js`: physics and rules (also runs in Node)
- `game.js`: 3D view, input and HUD
- `vendor/`: third-party libraries, unmodified (three.js 0.149, MIT; PeerJS 1.5.4, MIT)
- `docs/DESIGN.md`: rules, architecture and network design

## Status

Baseline: the single-device toy (you against three bots). Online play by room code is being built; see `docs/DESIGN.md`.
