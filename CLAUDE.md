# Project: Moonshot (multiplayer orbital rock-throwing game for the browser)

## What this is
A browser game for 2 to 8 players (people or computer players). Everyone walks on a small world
and throws rocks under real inverse-square gravity: slow throws drop, ring-speed throws circle the
world and come back, the fastest are lost. Technical, skill-based, little reading.

- The decisions made so far, the designs of what is still to be built, the open questions and the
  build order are in `PLAN.md`. Read it before changing anything. Keep it up to date when a
  decision is made. The technical design (files, messages, lag handling) is in `docs/DESIGN.md`.
- Repository: https://github.com/bobbfwed/Moonshot. Published game:
  https://bobbfwed.github.io/Moonshot/ (GitHub Pages, from `main`).
- **No permanent server.** One player hosts a session from his browser; the others join by room
  code. The published game is static files.
- **Phones matter.** The game must be fully playable on a phone held sideways, by touch.
- **The owner is often away.** He has asked for steady progress he can try on his phone. Do not
  stop to ask about things `PLAN.md` already answers; decide, write the decision and its reason in
  `PLAN.md`, and go on. Game direction and important decisions still belong to the owner: put
  anything truly his to decide under "Open questions" with the answer being used meanwhile.

## Stack and layout
- Plain JavaScript ES modules. No build step, no packages, no framework. Drawing uses three.js
  (a file under `vendor/`, loaded as a classic script, global `THREE`); the interface is plain DOM
  and CSS. Node for tests and tools only.
- Folders:
  - `src/sim/` - the rules and physics. Deterministic: no DOM, no network, no clock, no timers, no
    `Math.random()`. All tuning numbers in one constants module.
  - `src/net/` - host and client sessions, the message protocol, and the transports that link
    browsers.
  - `src/render/` - three.js drawing. It reads the client's view of the game and never changes it.
  - `src/ui/`, `src/main.js`, `index.html`, `src/style.css` - menus, lobby, chat, instruments.
  - `src/version.js` - the version (see "Versioning").
  - `test/` - tests. `tools/` - dev server, screenshot script, checks.
  - `vendor/` - third-party files. Never edit them. Each one must be listed at the end of
    `LICENSE.md` with its own licence.
  - `docs/` - documents that are published with the game.
  - `explore/` - mockups and throwaway screenshots. In `.gitignore`; never committed.
  - `.claude/` - briefs and end-of-task reports. In `.gitignore`.
- `LICENSE.md` - PolyForm Noncommercial License 1.0.0 with a "Required Notice" line crediting
  Brandon Nimon (others may use and change the game for noncommercial purposes and must always
  credit him; he alone may sell it). Do not change the licence. Do not add third-party code or
  assets whose licence would stop the owner from selling the game.

## The earlier games, for reuse
`C:\Apps\No Receipt No Mercy` (plain JavaScript, the same stack) and `C:\Apps\Factory Spaghetti`
(TypeScript) are the owner's earlier online games; `C:\Apps\towers-and-tunnels` has the same
project conventions. **Read them freely; never write to them.** Network code, lobby, chat, room
codes, the relay (TURN) set-up, the dev tools and the test approach are to be copied from them and
adapted, kept recognisably the same so fixes can be carried across. The relay credentials in
`src/net/relay.js` of the first are the owner's and are used here too, by his decision.

## Commands
- Test: `npm test` (which runs `node --test`)
- Run locally: `node tools/serve.mjs`, then open the address it prints (modules do not load from a
  double-clicked file). Add `--lan` to let a phone on the same Wi-Fi open it.
- Screenshot a page: `node tools/realshot.mjs <url> <out.png> ...` (drives headless Edge and
  prints the page's errors). Write pictures outside the repository or under `explore/`.
- Online play end to end: `node tools/pair.mjs --local` (two headless Edge pages through
  BroadcastChannel) or `--online` (the real PeerJS broker; add `--relay` to force the relay). It
  starts its own server on a spare localhost port unless given `--base=<url>`, prints PASS or FAIL
  per step and exits non-zero on a failure. `node tools/match.mjs` plays a whole Respawn match on
  cinder in two teams between two pages and checks they agree (world, mode, teams, scores, the final
  table). `node tools/uicheck.mjs --out=<folder>` takes screenshots of the lobby, the solo panel and a
  match at desktop and phone sizes, checks nothing sticks out sideways at narrow widths, and presses
  every control with trusted input (`--only=lobby,solo,controls,match,restart,moves,feel,skip,keys,names,endshow`; since 0.1.00 `match` and `feel` also run `endshow` (the winner shot, the replay's caption and skip button and the standings, with the final table, overlap nothing they should not and fit at 844x390, 740x360, 640x360 and 1280x720, with 4 and 8 players and in teams); since 0.0.11 `restart` also runs `skip` (a two-page Last One Standing round: both people knocked out, the host skips, both pages show the same round end, nobody drawn faster than walking in the next round), `moves` runs `keys` (key caps with a mouse and not with touch, every key doing its job) and `match` runs `names` (a name label never shows a player the sight test calls hidden, and overlaps no control or other label, at four sizes); `match` also checks, since 0.0.09, that the hit feed, the awards and the first-game coach overlap no control, the player or the planet's centre at 844x390, 740x360, 640x360 and 1280x720 in both control schemes and both stick sides, and that the end panel fits without scrolling (`feel` runs only that part); `restart` checks that a restart or a
  new room never leaves the player moving faster than walking; `moves` checks both control schemes and both stick sides with
  trusted multi-touch, and the Jump and Catch buttons). `tools/match.mjs` also plays a short match in which the guest jumps,
  catches the host's throw and steps on a mine, and is hit by a ring shot (0.0.09), and both pages must agree; and both pages must show the same awards at the end of the first match. Both start their own server
  unless given `--base=<url>`. `node tools/handover.mjs [--local | --online] [--only=...] [--shots=<folder>]`
  checks that a room outlives its host (three pages: the host leaving on purpose and vanishing, Rejoin,
  a fourth page joining by code after the hand-over, a hand-over in the lobby, made-up addresses nobody
  connects to, an heir who cannot reach a live host not taking over, a stranger taking the code and a member
  taking the heir's freed address getting no hello, a wrong code; `--only=a,b,c,d,e,f,g,h,i,w`; `--online` runs
  a, d, f and w; it reports what the knock costs).
  `node tools/rounds.mjs [--online] [--only=rounds,leave] [--base=<url>]` (0.1.00) plays two Last One Standing rounds
  between two pages: both show the same winner, the same reel and the same standings, the guest skips his highlights and
  waits for the host's page, the next round starts for both together with nobody drawn faster than walking; then the host
  leaves during the highlights and the room goes on to the next round.
  `tools/net-check.html` shows which STUN and relay servers answer from
  a device. `node tools/ringstats.mjs [--matches=20] [--worlds=a,b] [--sim=<another copy's src/sim/index.js>] [--sweep=<degrees>] [--max=<degrees>]`
  plays four-seat Respawn matches of normal computer players on every world and prints hits a minute, ring shots a match
  and their share of the points (measured from outside the simulation, so it also runs on an older copy).
- Page options: `?join=CODE` (menu with the code filled in), `?online=host|join&code=ABCDE`,
  `?local=host|join&code=ABCDE` (tabs of one browser), `?name=`, `?auto=1` (checks: a guest
  readies, a host starts when allowed), `?relay=only`; solo at once (skipping the solo panel) with
  `?solo=1`, `?demo=1` (computer players on every seat), `?players=2` to `8`, `?lag=<ms>` (a
  simulated slow link); with them `?world=<id>|random` (`&wseed=N`), `?mode=lms|respawn`,
  `?level=easy|normal|hard`, `?teams=1`, `?rocks=plain` (no special rocks); `?seed=N`; `?sound=0` (start muted,
  this page only); `?controls=stick|tap` (this page's control scheme, not saved). The
  page exposes `window.__moonshot` for checks (`.audio`: the sound's state and per-effect counters
  against their rate caps; `.prof`: frame costs in ms, `own` being the game's code without the
  drawing, `names` the names over other players (0.0.11); `.names(seat)`: that seat's name label (in sight, shown, opacity, box) and `.skipShown()`: whether the skip to a round's end shows ('host', 'guest' or ''); `.keyCaps()`: whether key caps show; `.render.measure(view, seat)`: where a player and the horizon are on screen; `.coach()`: the first-game coach's step and state (0.0.09); `.seq()`: the end-of-round sequence's step, its playable clips, the winner shot's seat (0.1.00); `.standings()`: the standings as shown (order, title, pips); `.rend()`: the host's last round end (the reel); `.replay(bytes)`: the snapshots kept for the highlights; for the hand-over checks
  `.room` (with `hostAddr`, `holdsCode`, `port`), `.block(addr, kind)` / `.unblock()` (an address made
  unreachable with that error) and `.cutLink()` (this page's link ends as if it had died), `.attempts()` (the last tries at a host, with their timings)).
- Lint/format: none.

## Git
- One branch, `main`, which is development and production at once. No feature branches, no pull
  requests: commit straight to `main`.
- Commits are authored as `Brandon Nimon <bnimon@gmail.com>` (set in this repository's git
  config). The owner's work email must not appear in the history.
- **Commit after every round of changes**, with a clear message that says what changed for a
  reader who has not seen the work.
- **Push to `origin main` after each significant update** (the owner's standing instruction of
  2026-12-12: he plays the published version on his phone while away, and nobody else uses the
  repository). Before a push: tests pass, the page loads without errors, and the game can be
  played. Never pull, force-push, delete or rewrite history, or move or delete a tag.

## Versioning
- The version lives in `src/version.js`: `VERSION` (for example '0.1') and `RELEASE` (a counter
  shown with two digits: 0.1.07). `RELEASE` starts again at 0 when `VERSION` changes. 0.1.00 was
  reached with the release that completed the initial work in the build order of `PLAN.md` (the
  owner's decision). `VERSION` changes only when the owner says so; `RELEASE` counts the pushes
  within it.
- `RELEASE` goes up by one at most once per push, and only when the game's code changed since the
  last push (anything under `src/` or `vendor/`, `index.html`). Before a commit that changes game
  code, compare with the pushed copy (`git show origin/main:src/version.js`): if `RELEASE` here is
  the same, add one in that commit; if it is already one higher, leave it.
- Every commit message ends with the release it belongs to, in brackets, for example `(0.0.04)`.
- Each published release gets a local git tag on the pushed commit: `git tag -a v0.0.NN
  origin/main -m "Release 0.0.NN"`. Tags are not pushed unless the owner asks.

## Danger zones (always ask first)
- `git pull`, force-pushing, deleting or rewriting history, moving or deleting tags.
- Writing anything in the earlier games' folders, or in the parent folder's `concepts/` and
  `toys/`, which the owner wants kept.
- Changing the licence, or adding a dependency that needs a build step or a server.

## Conventions
- Anything a player or a computer player can do goes through one command path, validated on the
  host. A host must never crash or accept an illegal command from a bad message.
- Worlds, terrain features, rock kinds and game modes are data (tables), not scattered `if`s, so
  new ones can be added cheaply.
- The frame loop and the physics step create no objects. Measure before and after changing them.
- New rules need a test in `test/`.
- All text put on the page from players (names, chat) goes in with `textContent`, never as HTML.
- Settings in localStorage use the prefix `moonshot.` and every access is wrapped in try/catch.
- Comments explain why, in plain words. Each file starts with a short block saying what it is for.
- Code style: 2-space indent, single quotes, semicolons, `const` and arrow functions, camelCase
  functions, UPPER_SNAKE constants.

## TO-DO
- Go on in the build order of `PLAN.md` (section 4).
- After any change to the interface, check every control (taps, drags, buttons, keys) against the
  running page, at desktop size and at phone size, before pushing.
- `README.md` is the game's public face (the owner's rule of 2026-12-13): what the game is,
  screenshots from `docs/screens/`, how to play and run it, the licence. No status paragraph, no
  release history, no development notes. Retake the screenshots when the game's look changes
  noticeably.
- `CHANGELOG.md` is kept up with every release from 0.1.00 on (the owner's rule): before a
  push, add an entry headed `## 0.1.NN · <date>` with **New**, **Better** and **Fixed** lists
  that say what a player will notice.
