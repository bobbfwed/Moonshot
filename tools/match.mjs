// A whole match between two headless Edge pages: one hosts, one joins, and they play a Respawn
// match on cinder in two teams with two computer players. It checks, from each page's
// window.__moonshot, that both pages agree on the world (a hash of its heights at 200
// directions, each page building it from what it was told), the mode, the teams and the scores at
// three moments, and that the match ends for both with the same table. Then (0.0.07), back in the
// lobby, a short second match of the two alone with special rocks: the guest jumps, catches a rock
// the host throws at him (each page scripts its own part from what it sees: the host aims at the
// guest as drawn on its screen; the guest presses Catch when, on his screen, the rock is about to
// reach him), and walks onto an armed mine; both pages must report the same jumps, catch and blast.
// Prints PASS or FAIL per step and exits non-zero on a failure.
//
// Usage: node tools/match.mjs [--base=http://localhost:5173/] [--online]
//   Without --base it starts tools/serve.mjs on a spare port bound to this computer and stops it.
//   --online uses the real PeerJS broker instead of tabs of one browser (BroadcastChannel).
// The match is shortened for the check (75 s, or first to 10) by setting the host's rules
// directly; everything else goes through the lobby as a person would.
import { pathToFileURL } from 'node:url';
import { startServer, launchBrowser, randomCode, sleep } from './pair.mjs';

const args = process.argv.slice(2);
const baseArg = (args.find((a) => a.startsWith('--base=')) || '').slice(7);
const mode = args.includes('--online') ? 'online' : 'local';

/** In a page: a 32-bit hash of its client's world's heights at 200 directions, built fresh from the rules. */
const WORLD_HASH = `(async () => {
  const sim = await import('./src/sim/index.js');
  const r = __moonshot.client.rules;
  const W = sim.createWorld(r.world, r.worldSeed);
  let h = 0x811c9dc5;
  for (let i = 0; i < 200; i++) {
    const u = sim.norm([Math.sin(i * 1.7 + 0.3), Math.cos(i * 2.3 + 0.1), Math.sin(i * 0.9 + 2)]);
    const s = sim.height(W, u).toFixed(6);
    for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193);
  }
  return JSON.stringify({ world: r.world, seed: r.worldSeed, hash: h >>> 0 });
})()`;
const STATE = 'JSON.stringify({ phase: __moonshot.view.phase, mode: __moonshot.client.rules.mode, teams: __moonshot.view.players.map((p) => p.team), scores: __moonshot.view.players.map((p) => p.score), t: Math.round(__moonshot.view.time) })';
const TABLE = 'JSON.stringify({ phase: __moonshot.view.phase, reason: __moonshot.view.endReason, winners: __moonshot.view.matchWinners.slice(), table: __moonshot.view.players.map((p) => [p.seat, p.team, p.score, p.place]) })';

async function main() {
  const results = [];
  const step = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
  const server = baseArg ? null : await startServer();
  const base = baseArg || server.base;
  const browser = await launchBrowser();
  const code = randomCode();
  console.log(`match check: ${mode}, room ${code}, ${base}`);
  try {
    const host = await browser.newPage();
    const guest = await browser.newPage();
    for (const p of [host, guest]) await p.setSize(1000, 600);
    await host.goto(`${base}?${mode}=host&code=${code}&name=Host`);
    await host.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 30000);
    await guest.goto(`${base}?${mode}=join&code=${code}&name=Guest&auto=1`);
    await guest.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 30000);
    // The lobby, as the host sets it: cinder, Respawn, two teams, four seats (two computer players by fill).
    await host.eval('__moonshot.client.setCfg({ world: "cinder", worldSeed: 777, mode: "respawn", teams: true, seats: 4, botsFill: true, scoreTarget: 10 })');
    await sleep(600);
    const lobby = JSON.parse(await guest.eval('JSON.stringify(__moonshot.client.lobby.cfg)'));
    step('the guest sees the host\'s settings', lobby.world === 'cinder' && lobby.mode === 'respawn' && lobby.teams === true && lobby.seats === 4, JSON.stringify(lobby));
    // Shortened for the check.
    await host.eval('(() => { const h = __moonshot.host; h.rules = { ...h.rules, matchTime: 75 }; return true; })()');
    await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
    await host.eval('__moonshot.client.start()');
    await host.waitFor('__moonshot.screen === "game" && __moonshot.view.ready', 10000);
    await guest.waitFor('__moonshot.screen === "game" && __moonshot.view.ready', 10000);
    // The same world on both, each built from what it was told.
    const wh = JSON.parse(await host.eval(WORLD_HASH)), wg = JSON.parse(await guest.eval(WORLD_HASH));
    step('both build the same world', wh.world === 'cinder' && wh.hash === wg.hash && wh.seed === wg.seed, `host ${JSON.stringify(wh)}, guest ${JSON.stringify(wg)}`);
    // Mode, teams and scores agree at three moments (a hit between two reads is read again).
    await host.waitFor('__moonshot.view.phase === "play"', 8000);
    const kinds = JSON.parse(await host.eval('JSON.stringify(__moonshot.host.state.players.map((p) => p.kind))'));
    step('two people and two computer players, in two teams', kinds.filter((k) => k === 'bot').length === 2, kinds.join(','));
    for (const at of [12, 30, 50]) {
      while ((await host.eval('__moonshot.view.time')) < at && (await host.eval('__moonshot.view.phase')) === 'play') await sleep(500);
      let a = null, b = null, same = false;
      for (let k = 0; k < 8 && !same; k++) {
        a = JSON.parse(await host.eval(STATE)); b = JSON.parse(await guest.eval(STATE));
        same = a.mode === b.mode && JSON.stringify(a.teams) === JSON.stringify(b.teams) && JSON.stringify(a.scores) === JSON.stringify(b.scores);
        if (!same) await sleep(300);
      }
      step(`at ${at} s both agree on mode, teams and scores`, same && a.mode === 'respawn' && a.teams.includes(0) && a.teams.includes(1), `host ${JSON.stringify(a)}, guest ${JSON.stringify(b)}`);
      if (a.phase !== 'play') break;
    }
    // The end: the same table on both.
    await host.waitFor('__moonshot.view.phase === "matchEnd"', 120000, 500);
    await guest.waitFor('__moonshot.view.phase === "matchEnd"', 10000, 300);
    // (0.1.00: the match's end plays its sequence first: the winner, the highlights, then the final table.)
    for (const p of [host, guest]) await p.waitFor('__moonshot.seq().step === "standings" && __moonshot.seq().built && __moonshot.standings() && __moonshot.standings().stage === 4', 40000, 300);
    await sleep(500);
    const th = JSON.parse(await host.eval(TABLE)), tg = JSON.parse(await guest.eval(TABLE));
    step('the match ends for both with the same table', JSON.stringify(th) === JSON.stringify(tg) && th.winners.length > 0, `host ${JSON.stringify(th)}, guest ${JSON.stringify(tg)}`);
    const shown = await guest.eval('!document.querySelector("#standings").classList.contains("hidden") && document.querySelector("#standings").classList.contains("final") && document.querySelectorAll("#standings .st-row").length');
    step('the guest\'s end panel shows the table', shown >= 4, `${shown} rows`);
    // The awards (0.0.09): worked out by each page from the counters the host sent; the same on both.
    const AWARDS = 'JSON.stringify([...document.querySelectorAll("#standings .aw")].map((e) => [e.className, e.dataset.seat, e.textContent]))';
    const ah = JSON.parse(await host.eval(AWARDS)), ag = JSON.parse(await guest.eval(AWARDS));
    step('both pages show the same awards at the end', ah.length >= 1 && ah.length <= 3 && JSON.stringify(ah) === JSON.stringify(ag), `host ${JSON.stringify(ah)}, guest ${JSON.stringify(ag)}`);
    await moves(host, guest, step);
    const errs = [...host.errors, ...guest.errors, ...(await host.eval('__moonshot.errors')), ...(await guest.eval('__moonshot.errors'))];
    step('no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  } catch (e) {
    step('the check ran', false, e.message);
  } finally {
    await browser.close();
    if (server) server.stop();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `${failed} step(s) FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}

/** In a page: the outcomes of moves its client heard of (the host's events), kept in window.__moves. */
const RECORD = `(() => { window.__moves = []; __moonshot.client.on('fx', (evs) => { for (const e of evs) if (['jump', 'jumpLand', 'caught', 'catchOpen', 'catchMiss', 'blast'].includes(e.type) || (e.type === 'hit' && e.cause)) window.__moves.push([e.type, e.tick, e.seat === undefined ? -1 : e.seat, e.cause || '']); }); return true; })()`;

/** The guest jumps, catches the host's throw and steps on a mine; both pages agree on what happened. */
async function moves(host, guest, step) {
  // (0.1.00: back in the lobby 10 s after everyone has seen the match's highlights.)
  await host.waitFor('__moonshot.screen === "lobby"', 60000, 300);
  await guest.waitFor('__moonshot.screen === "lobby"', 20000, 300);
  await host.eval('__moonshot.client.setCfg({ world: "standard", worldSeed: 5, mode: "lms", teams: false, seats: 2, botsFill: false, specialRocks: true, roundTime: 240 })');
  await sleep(500);
  await host.eval('(() => { const h = __moonshot.host; h.rules = { ...h.rules, lives: 9 }; return true; })()');
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await host.eval('__moonshot.client.start()');
  await guest.waitFor('__moonshot.screen === "game" && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
  await host.waitFor('__moonshot.view.phase === "play"', 5000);
  await host.eval(RECORD); await guest.eval(RECORD);
  const G = await guest.eval('__moonshot.client.seat'), H = await host.eval('__moonshot.client.seat');
  // Set up (on the host, whose game it is): the guest 6 units from the host, still; the host holds a plain rock.
  await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed);
    const h = st.players[${H}], g = st.players[${G}];
    let u = sim.slide(h.u, sim.anyPerp(h.u), 6 / W.radius)[0]; u = sim.freePoint(W, u, 0.5);
    g.u = u; g.gh = sim.height(W, u); g.target = null; g.path = null; g.vel = [0, 0, 0];
    for (const r of st.rocks) if (r.mode === 'held' && r.holder === ${H}) { r.mode = 'ground'; r.holder = -1; }
    h.carried = 0; h.hand = [];
    const rk = st.rocks.find((r) => r.mode === 'ground' && r.kind === 0); rk.mode = 'held'; rk.holder = ${H}; h.carried = 1; h.hand = [rk.id];
    return true; })()`);
  await sleep(1500);
  // 1. The guest jumps.
  await guest.waitFor('__moonshot.client.canJump()', 5000);
  await guest.eval('__moonshot.client.jump(0)');
  await sleep(2500);
  // 2. The host throws at the guest as its screen shows him; the guest catches it by his screen.
  await guest.eval(`(() => { window.__caught = false; const c = __moonshot.client; const t0 = performance.now();
    const look = () => { const v = c.view, me = v.players[c.seat]; if (window.__caught || performance.now() - t0 > 8000) return;
      for (const r of v.rocks) { if (r.mode !== 'flying' || r.owner !== ${H} || r.prov) continue;
        const R = __moonshot.render.world.radius, bc = me.u.map((x) => x * (R + 0.7 + (me.alt || 0)));
        const d = Math.hypot(r.p[0] - bc[0], r.p[1] - bc[1], r.p[2] - bc[2]), sp = Math.hypot(r.v[0], r.v[1], r.v[2]) || 1;
        if ((d - 0.75) / sp <= 0.12 && c.catchPress()) { window.__caught = true; return; } }
      requestAnimationFrame(look); setTimeout(look, 8); };
    look(); return true; })()`);
  const aimed = await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const c = __moonshot.client, v = c.view, W = sim.getWorld(c.rules.world, c.rules.worldSeed);
    const me = v.players[c.seat], g = v.players[${G}];
    const dir = sim.tangentToward(me.u, g.u), gc = g.u.map((x) => x * (W.radius + sim.height(W, g.u) + 0.7));
    let best = null, bd = 1e9;
    for (let k = 0; k < 60; k++) { const sp = 3 + k * 0.08; const ls = sim.launchState(W, me.u, dir, sp); let m = 1e9;
      sim.predictPath(W, ls.p, ls.v, { duration: 3, t0: v.time, onStep: (p) => { m = Math.min(m, Math.hypot(p[0] - gc[0], p[1] - gc[1], p[2] - gc[2])); return false; } });
      if (m < bd) { bd = m; best = sp; } }
    c.throwRock(dir, best); return { best, bd }; })()`);
  await sleep(3500);
  // 3. An armed mine (the host's) two units ahead of the guest; he walks onto it.
  await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed);
    const g = st.players[${G}]; g.invuln = 0;
    const m = st.rocks.find((r) => r.kind === sim.KIND.MINE && r.mode === 'ground') || st.rocks.find((r) => r.mode === 'ground');
    m.kind = sim.KIND.MINE; const u = sim.freePoint(W, sim.slide(g.u, g.facing, 3 / W.radius)[0], 0.3); const r = W.radius + sim.height(W, u);
    m.mode = 'mine'; m.p = u.map((x) => x * r); m.owner = ${H}; m.timer = 2; m.armed = true; window.__mineAt = u; return true; })()`);
  await sleep(400);
  const mu = await host.eval('JSON.stringify(window.__mineAt)');
  await guest.eval(`__moonshot.client.walk(${mu})`);
  await sleep(3000);
  const hm = JSON.parse(await host.eval('JSON.stringify(window.__moves)')), gm = JSON.parse(await guest.eval('JSON.stringify(window.__moves)'));
  const key = (l) => JSON.stringify(l.filter((e) => e[1] > 0).map((e) => e.join(':')).sort());
  const has = (l, type, seat, cause = '') => l.some((e) => e[0] === type && e[2] === seat && e[3] === cause);
  step('moves: the guest jumped (both pages saw the jump and the landing)', has(hm, 'jump', G) && has(gm, 'jump', G) && has(hm, 'jumpLand', G) && has(gm, 'jumpLand', G));
  step(`moves: the guest caught the host's throw (power ${aimed.best.toFixed(2)}, passing ${aimed.bd.toFixed(2)} from him as the host saw him)`, has(hm, 'caught', G) && has(gm, 'caught', G));
  step('moves: the guest stepped on the host\'s mine (both saw the blast and the hit)', has(hm, 'blast', -1) && has(gm, 'blast', -1) && has(hm, 'hit', G, 'mine') && has(gm, 'hit', G, 'mine'));
  step('moves: both pages agree on every outcome', key(hm) === key(gm), `host ${key(hm)} / guest ${key(gm)}`);
  await ringShot(host, guest, step, H, G);
}

/**
 * A ring shot (0.0.09): the host throws at ring speed the long way round; the guest stands where its
 * path comes back down to body height most of a lap later (found by flying the throw with the game's
 * own predictor over the world's terrain, among 36 directions, inside the ring-shot window of
 * C.RING_SHOT_MIN to C.RING_SHOT_MAX); it hits him, and both pages must say it was a ring shot.
 */
async function ringShot(host, guest, step, H, G) {
  const REC = `(() => { window.__rings = []; __moonshot.client.on('fx', (evs) => { for (const e of evs) if (e.type === 'hit') window.__rings.push([e.tick, e.seat, e.by, e.ring === true]); }); return true; })()`;
  await host.eval(REC); await guest.eval(REC);
  await sleep(2000); // the mine's hit leaves him unhittable for a moment
  const plan = await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed);
    const h = st.players[${H}], g = st.players[${G}];
    const sweepOf = (a, b) => Math.atan2(Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
    for (let k = 0; k < 36; k++) {
      const a = 2 * Math.PI * k / 36, t0 = sim.anyPerp(h.u), t1 = sim.cross(h.u, t0);
      const dir = sim.norm([t0[0] * Math.cos(a) + t1[0] * Math.sin(a), t0[1] * Math.cos(a) + t1[1] * Math.sin(a), t0[2] * Math.cos(a) + t1[2] * Math.sin(a)]);
      const ls = sim.launchState(W, h.u, dir, W.ring);
      let sw = 0, prev = ls.p.slice(), spot = null;
      sim.predictPath(W, ls.p, ls.v, { duration: 14, t0: st.t, onStep: (p) => { sw += sweepOf(prev, p); prev = p.slice();
        // Inside the ring-shot window (sim.C.RING_SHOT_MIN..MAX), with a margin, and before it comes back over the host.
        if (sw < sim.C.RING_SHOT_MIN + 0.2 || sw > Math.min(1.9 * Math.PI, sim.C.RING_SHOT_MAX - 0.2)) return false;
        const u = sim.norm(p), r = Math.hypot(p[0], p[1], p[2]), ht = r - W.radius - sim.height(W, u);
        if (ht > 0.35 && ht < 1.1 && !sim.blockedAt(W, u, 0.5)) { spot = u; return true; } return false; } });
      if (spot) return { dir, spot };
    }
    return null; })()`);
  if (!plan) { step('ring shot: a path round the world was found', false); return; }
  // The guest stands there, still, hittable; the host holds a plain rock and throws it.
  await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed);
    const g = st.players[${G}], h = st.players[${H}], u = ${JSON.stringify(plan.spot)};
    g.u = u; g.gh = sim.height(W, u); g.target = null; g.path = null; g.vel = [0, 0, 0]; g.invuln = 0; g.lives = 9; h.lives = 9;
    for (const r of st.rocks) if (r.mode === 'held' && r.holder === ${H}) { r.mode = 'ground'; r.holder = -1; }
    const rk = st.rocks.find((r) => r.mode === 'ground' && r.kind === 0); rk.mode = 'held'; rk.holder = ${H}; h.carried = 1; h.hand = [rk.id];
    return true; })()`);
  await sleep(800);
  await host.eval(`(async () => { const sim = await import('./src/sim/index.js'); const c = __moonshot.client, W = sim.getWorld(c.rules.world, c.rules.worldSeed); c.throwRock(${JSON.stringify(plan.dir)}, W.ring); return true; })()`);
  await host.waitFor(`window.__rings.some((e) => e[1] === ${G} && e[2] === ${H})`, 20000, 300).catch(() => {});
  await sleep(800);
  const hr = JSON.parse(await host.eval('JSON.stringify(window.__rings)')), gr = JSON.parse(await guest.eval('JSON.stringify(window.__rings)'));
  const hit = (l) => l.find((e) => e[1] === G && e[2] === H);
  const a = hit(hr), b = hit(gr);
  const rings = JSON.parse(await host.eval(`JSON.stringify(__moonshot.host.state.players.map((p) => p.rings))`));
  step('ring shot: the host\'s ring-speed throw came round and hit the guest, and both pages say it was a ring shot', !!a && !!b && a[3] === true && b[3] === true && a[0] === b[0] && rings[H] >= 1,
    `host ${JSON.stringify(a)}, guest ${JSON.stringify(b)}, ring shots counted ${JSON.stringify(rings)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
