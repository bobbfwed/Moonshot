# How the pictures were taken

For retaking when the game's look changes. Serve the game (`node tools/serve.mjs 5231`, localhost only) and use `node tools/realshot.mjs <url> <out.png> <waitMs> <width> <height> [--touch] "--eval=<script>"`. The script runs in the page after the wait, may be async and may take as long as it needs; the picture is taken when it returns. Desktop is 1280x720, phone is 844x390 with `--touch`. Every page also uses `&name=Ann&level=hard` unless noted, and starts with the first-game coach hidden by the script's first line (`document.getElementById('coach-x').click()`).

**Placing the players (used by the match and world pictures).** The camera sits behind your player, so computer players are put 4 to 7 units ahead of him, at angles from -45 to +55 degrees, where the sight test lets their names show, and the match runs on for a few seconds so they throw. In the page, once `__moonshot.view.phase === 'play'`:

```js
const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, me = __moonshot.client.seat, m = st.players[me];
const W = sim.getWorld(st.rules.world, st.rules.worldSeed);
setInterval(() => { if (st.phase === 'play') m.lives = 3; }, 200);   // not knocked out (do not set invuln: an invulnerable player blinks)
const fw = [0, 0, 0]; __moonshot.render.dragToDir(m.u, 0, 100, fw);                      // forward on screen
const side = [m.u[1]*fw[2]-m.u[2]*fw[1], m.u[2]*fw[0]-m.u[0]*fw[2], m.u[0]*fw[1]-m.u[1]*fw[0]];
// for each other player: [angle degrees, distance units]
let u = sim.slide(m.u, fw.map((x, i) => Math.cos(a) * x + Math.sin(a) * side[i]), dist / W.radius)[0];
u = sim.freePoint(W, u, 0.5); p.u = u; p.gh = sim.height(W, u); p.target = null; p.path = null; p.invuln = 0;
// then wait a few seconds
```

**Rocks in flight (hero and phone match).** After placing, take ground rocks that are plain (`r.mode==='ground' && r.kind===0`) and launch each from a computer player toward a direction `deg` from forward at `f` times the world's ring speed:

```js
const ls = sim.launchState(W, g.u, rot(fw, deg), W.ring * f);
rk.mode = 'flying'; rk.p = ls.p.slice(); rk.v = ls.v.slice(); rk.owner = g.seat; rk.releaseT = st.t; rk.meteor = false; rk.air = 0; rk.sweep = 0;
```

with [bot, deg, f] = [0,0,1.0], [1,90,1.03], [2,-120,0.97], [3,20,0.6], [0,180,1.0], [1,-60,0.5], [2,45,1.01] (the hero uses all seven; the phone the first six). `desktop-standings.png` is taken at 1280x720 and shows the panel enlarged for big screens.

| File | URL (after `http://localhost:5231/`) | Steps |
|---|---|---|
| `desktop-match.png` | `?solo=1&players=5&world=standard&seed=11&name=Ann&controls=tap&level=hard` | place the four others at [-45,4], [8,6], [42,4.5], [-18,7]; wait 0.5 s, then put 7 rocks in flight (see below) and wait 1 s |
| `desktop-aim.png` | same with `seed=12&level=normal` | place as above, wait 2.5 s, then press at (640,330) on the canvas and move the pointer straight down 26 + `__moonshot.input.power.ringPx` pixels (synthetic `PointerEvent`s, pointer id 7, not released); the gauge reads 7.32 u/s, the ORBIT mark |
| `desktop-world-cinder.png` | `?solo=1&players=5&world=cinder&seed=3&wseed=3&...&level=hard` | place as above; wait 4 s |
| `desktop-world-frost.png` | same with `world=frost` | same |
| `desktop-world-giant.png` | `world=giant&seed=11` (no `wseed`) | place as above; wait 6 s |
| `desktop-replay.png` | `?solo=1&seed=6&level=easy&players=4&world=standard&mode=lms&name=Ann&controls=tap` | the staging of `endShowCheck` in `tools/uicheck.mjs` (a rock of yours put in flight at seat 1 or 2 standing 4 units away, then lives set to end the round on time); wait for `__moonshot.seq().step === 'reel'`, then 1.8 s |
| `desktop-standings.png` | same | same staging; wait for `__moonshot.standings().stage === 4`, then 0.3 s |
| `phone-match.png` | `?solo=1&players=5&world=cinder&seed=3&wseed=3&name=Ann&controls=stick&level=hard`, 844x390, `--touch` | place at [-35,4.5], [-5,7], [30,5], [55,6.5]; wait 0.5 s, put 6 rocks in flight, wait 1.8 s (a few frames earlier or later catch the player mid-blink after a hit: look at the picture) |
| `phone-lobby.png` | `?local=host&code=QXZKM&name=Ann`, 844x390, `--touch` | wait for the lobby; press the "+" on seats 2 and 3 (computer players); press the Cinder card; `document.querySelector('.world-row').scrollIntoView({block:'start'})` |
| `phone-standings.png` | as `desktop-standings.png`, `controls=stick`, 844x390, `--touch` | same |
