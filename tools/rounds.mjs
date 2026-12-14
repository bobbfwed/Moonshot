// The end of a round between two people (0.1.00): two headless Edge pages, one hosting a Last One Standing
// room and one joining it (tabs of one browser, or --online through the real broker), play two rounds. After
// each round it checks, from each page's window.__moonshot, that:
//   1. both pages show the same winner (the winner shot follows the same seat);
//   2. both play the same reel (the same clips in the same order, from their own kept snapshots);
//   3. both show the same standings (the same order, the same round wins lit);
//   4. in round 1 the guest skips his highlights (Escape, a trusted key press): he sees the standings at
//      once while the host's page still plays the reel, and the room waits for the host's page;
//   5. the next round starts for both together (their countdowns begin within half a second), and in it
//      nobody on the ground is drawn faster than walking on either page (the warning of 0.0.07);
// then a variant: the host leaves during the highlights; the guest's page takes the room over and goes on
// to the next round. Prints PASS or FAIL per step and exits non-zero on a failure.
//
// Usage: node tools/rounds.mjs [--base=http://localhost:5173/] [--online] [--only=rounds,leave]
//   Without --base it starts tools/serve.mjs on a spare port bound to this computer and stops it.
// The moments are made by putting rocks in flight on the host (as the other checks do); everything else
// is the game's own path.
import { pathToFileURL } from 'node:url';
import { startServer, launchBrowser, randomCode, sleep } from './pair.mjs';

const args = process.argv.slice(2);
const baseArg = (args.find((a) => a.startsWith('--base=')) || '').slice(7);
const mode = args.includes('--online') ? 'online' : 'local';
const onlyArg = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
const ONLY = (onlyArg || 'rounds,leave').split(',');

/** In the host's page: seat `seat` with one life left and seat `by`'s rock on his body (he is out at once). */
const KNOCK = (seat, by) => `(() => { const st = __moonshot.host.state, pl = st.players[${seat}]; pl.lives = 1; pl.invuln = 0;
  const rk = st.rocks.find((r) => r.mode === 'ground'); const c = __moonshot.render.world.radius + pl.gh + 0.7;
  rk.mode = 'flying'; rk.p = pl.u.map((x) => x * c); rk.v = [0, 0, 0]; rk.owner = ${by}; rk.releaseT = -10; rk.meteor = false; return true; })()`;
/**
 * In the host's page: a rock of seat `by` put in flight from his hand at seat `seat`'s body, as a throw
 * would be (the game's own predictor picks the speed), so the replay has a flight to show.
 */
const THROW_AT = (seat, by) => `(async () => { const sim = await import('./src/sim/index.js'); const st = __moonshot.host.state, W = sim.getWorld(st.rules.world, st.rules.worldSeed);
  const g = st.players[${by}], v = st.players[${seat}]; v.invuln = 0;
  // Close enough for a short flight: the victim is put 5 units from the thrower.
  let u = sim.slide(g.u, sim.anyPerp(g.u), 5 / W.radius)[0]; u = sim.freePoint(W, u, 0.5); v.u = u; v.gh = sim.height(W, u); v.target = null; v.path = null; v.vel = [0, 0, 0];
  const gc = u.map((x) => x * (W.radius + v.gh + 0.7)), dir = sim.tangentToward(g.u, u);
  let best = 5, bd = 1e9; for (let k = 0; k < 90; k++) { const sp = 3 + k * 0.06; const ls = sim.launchState(W, g.u, dir, sp); let m = 1e9;
    sim.predictPath(W, ls.p, ls.v, { duration: 3, t0: st.t, onStep: (p) => { m = Math.min(m, Math.hypot(p[0] - gc[0], p[1] - gc[1], p[2] - gc[2])); return false; } }); if (m < bd) { bd = m; best = sp; } }
  const ls = sim.launchState(W, g.u, dir, best); const rk = st.rocks.find((r) => r.mode === 'ground' && r.kind === 0);
  rk.mode = 'flying'; rk.p = ls.p.slice(); rk.v = ls.v.slice(); rk.owner = ${by}; rk.releaseT = st.t; rk.meteor = false; rk.air = 0; rk.sweep = 0; return true; })()`;
/** The computer players stand still (so only the scripted moments happen). */
const CALM = `(() => { clearInterval(window.__calm); window.__calm = setInterval(() => { const st = __moonshot.host && __moonshot.host.state; if (!st) return; for (const o of st.players) if (o.bot) { o.bot.nextThink = st.t + 5; o.target = null; o.path = null; } }, 60); return true; })()`;
/**
 * The fastest anyone on the ground is drawn (u/s over windows of about 0.25 s) during `ms`, sampled on the
 * page's animation frames (a window that is not in front has its timers slowed to a second or more; its
 * frames go on).
 */
const OTHERS_SPEED = (ms) => `new Promise((done) => { const t0 = performance.now(), last = [], top = { v: 0, s: -1, n: 0 }; let at = t0;
  const f = () => { const now = performance.now();
    if (now - at >= 250) {
      const v = __moonshot.view, R = __moonshot.render.world.radius, dt = (now - at) / 1000; at = now; top.n++;
      v.players.forEach((pl, s) => { if (!pl.alive || pl.air || pl.alt > 0.01) { last[s] = null; return; }
        const q = last[s]; if (q) { const d = Math.hypot(pl.u[0] - q[0], pl.u[1] - q[1], pl.u[2] - q[2]) * R / dt; if (d > top.v) { top.v = d; top.s = s; } } last[s] = pl.u.slice(); });
    }
    if (now - t0 < ${ms}) requestAnimationFrame(f); else done(JSON.stringify(top)); };
  requestAnimationFrame(f); })`;
/** Walks his own player to the far side (for the speed check). */
const WALK = '(() => { const c = __moonshot.client, u = c.view.players[c.seat].u; c.walk([-u[0] + 0.2, -u[1] + 0.3, -u[2]]); return true; })()';
/** When (performance.now) this page first sees the given round's countdown or play. */
const WATCH_ROUND = (r) => `(() => { window.__r${r} = 0; const f = () => { const v = __moonshot.view; if (v && v.round === ${r} && (v.phase === 'countdown' || v.phase === 'play')) { window.__r${r} = performance.now() + performance.timeOrigin; return; } requestAnimationFrame(f); }; f(); return true; })()`;
const SEQ = 'JSON.stringify(__moonshot.seq())';
const STANDINGS = 'JSON.stringify(__moonshot.standings())';

async function main() {
  const results = [];
  const step = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); return ok; };
  const server = baseArg ? null : await startServer();
  const base = baseArg || server.base;
  const browser = await launchBrowser();
  console.log(`rounds check: ${mode}, ${base}`);
  try {
    if (ONLY.includes('rounds')) await twoRounds(browser, base, step);
    if (ONLY.includes('leave')) await hostLeaves(browser, base, step);
  } catch (e) {
    step('the check ran', false, e.stack || e.message);
  } finally {
    await browser.close();
    if (server) server.stop();
  }
  const failed = results.filter((ok) => !ok).length;
  console.log(failed ? `${failed} step(s) FAILED` : 'ALL PASSED');
  process.exit(failed ? 1 : 0);
}

/** A room of two people and two computer players on standard, in play. */
async function openRoom(browser, base, code) {
  const host = await browser.newPage();
  const guest = await browser.newPage();
  await host.setSize(1000, 600);
  await guest.setSize(844, 390, { touch: true });
  await host.goto(`${base}?${mode}=host&code=${code}&name=Host`);
  await host.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 30000);
  await host.eval('__moonshot.client.setCfg({ world: "standard", worldSeed: 5, mode: "lms", seats: 4, botsFill: true, specialRocks: false, roundWins: 3 })');
  await guest.goto(`${base}?${mode}=join&code=${code}&name=Guest&auto=1`);
  await guest.waitFor('window.__moonshot && __moonshot.screen === "lobby"', 30000);
  await guest.waitFor('__moonshot.client.lobby.seats[__moonshot.client.seat].ready === true', 8000);
  await host.eval('__moonshot.client.start()');
  for (const p of [host, guest]) await p.waitFor('__moonshot.screen === "game" && __moonshot.view.ready && __moonshot.view.phase === "play"', 15000);
  await host.eval(CALM);
  return { host, guest, H: await host.eval('__moonshot.client.seat'), G: await guest.eval('__moonshot.client.seat') };
}

/**
 * Ends a round won by seat `winner`: a person-on-person throw first (a moment for the reel), then the
 * others knocked out by him. Returns when both pages are in the round's end.
 */
async function endRound(host, guest, winner, loser, others) {
  await host.eval(THROW_AT(loser, winner));
  await sleep(5200);
  for (const s of [loser, ...others]) {
    await host.eval(KNOCK(s, winner));
    await sleep(500);
  }
  await host.waitFor('__moonshot.host.state.phase === "roundEnd" || __moonshot.host.state.phase === "matchEnd"', 8000);
  for (const p of [host, guest]) await p.waitFor('__moonshot.seq().step === "winner" || __moonshot.seq().step === "reel"', 6000);
}

async function twoRounds(browser, base, step) {
  const { host, guest, H, G } = await openRoom(browser, base, randomCode());
  for (const round of [1, 2]) {
    await sleep(1500);
    const winner = round === 1 ? H : G, loser = round === 1 ? G : H;
    const others = [0, 1, 2, 3].filter((s) => s !== H && s !== G);
    await host.eval(WATCH_ROUND(round + 1)); await guest.eval(WATCH_ROUND(round + 1));
    await endRound(host, guest, winner, loser, others);
    // 1. The same winner.
    const wa = JSON.parse(await host.eval(SEQ)), wb = JSON.parse(await guest.eval(SEQ));
    step(`round ${round}: both pages show the same winner (seat ${wa.winner + 1})`, wa.winner === winner && wb.winner === winner, `host ${wa.winner}, guest ${wb.winner}`);
    // 2. The same reel, once it plays.
    await host.waitFor('__moonshot.seq().step === "reel"', 6000);
    await guest.waitFor('__moonshot.seq().step === "reel"', 6000);
    const ra = JSON.parse(await host.eval(SEQ)), rb = JSON.parse(await guest.eval(SEQ));
    const ids = (s) => s.clips.map((c) => c.slice(0, 10).join(':')).join(' | ');
    step(`round ${round}: both play the same reel (${ra.clips.length} clips: ${ra.clips.map((c) => `${c[1]} ${c[2] + 1}>${c[3] + 1} score ${c[7]}`).join(', ')})`, ra.clips.length >= 1 && ids(ra) === ids(rb), `host ${ids(ra)} / guest ${ids(rb)}`);
    if (round === 1) {
      // 4. The guest skips (a trusted Escape): the standings at once for him; the host's page still plays; the room waits.
      await guest.key('Escape', 'Escape');
      await sleep(400);
      const g1 = JSON.parse(await guest.eval(SEQ)), h1 = JSON.parse(await host.eval(SEQ));
      const phase = await host.eval('__moonshot.host.state.phase');
      step('round 1: the guest skips his highlights and sees the standings while the host\'s page still plays them, and the room waits', g1.step === 'standings' && h1.step === 'reel' && phase === 'roundEnd', `guest ${g1.step}, host ${h1.step}, host phase ${phase}`);
      await sleep(1500);
      const still = await host.eval('__moonshot.host.state.phase');
      step('round 1: the room still waits for the host\'s page to finish', still === 'roundEnd' && JSON.parse(await host.eval(SEQ)).step !== 'standings' || still === 'roundEnd', still);
    }
    // 3. The same standings.
    await host.waitFor('__moonshot.seq().step === "standings" && __moonshot.seq().built', 30000);
    await guest.waitFor('__moonshot.seq().step === "standings" && __moonshot.seq().built', 30000);
    await sleep(300);
    const sa = JSON.parse(await host.eval(STANDINGS)), sb = JSON.parse(await guest.eval(STANDINGS));
    const wins = JSON.parse(await host.eval('JSON.stringify(__moonshot.host.state.players.map((p) => p.wins))'));
    step(`round ${round}: both show the same standings (${sa && sa.title}: ${sa && sa.order.map((b) => b.slice(1).map((s) => s + 1).join('')).join(' ')}; pips ${sa && sa.pips.join('')})`,
      !!sa && !!sb && JSON.stringify(sa.order) === JSON.stringify(sb.order) && JSON.stringify(sa.pips) === JSON.stringify(sb.pips) && JSON.stringify(sa.pips) === JSON.stringify(wins) && sa.title === `ROUND ${round}` && sa.order[0][1] === winner,
      `host ${JSON.stringify(sa)}, guest ${JSON.stringify(sb)}, wins ${JSON.stringify(wins)}`);
    // 5. The next round together; nobody faster than walking.
    await host.waitFor(`window.__r${round + 1} > 0`, 30000);
    await guest.waitFor(`window.__r${round + 1} > 0`, 5000);
    const ta = await host.eval(`window.__r${round + 1}`), tb = await guest.eval(`window.__r${round + 1}`);
    step(`round ${round}: the next round starts for both together (${Math.abs(ta - tb).toFixed(0)} ms apart)`, Math.abs(ta - tb) < 500, `${ta} / ${tb}`);
    const ready = '__moonshot.view.phase === "play" && __moonshot.view.players[__moonshot.client.seat].alive && __moonshot.view.time - __moonshot.view.playStartTick / 120 > 0.6';
    await host.waitFor(ready, 15000); await guest.waitFor(ready, 5000);
    await host.eval(WALK); await guest.eval(WALK);
    const tops = await Promise.all([host.eval(OTHERS_SPEED(3000)), guest.eval(OTHERS_SPEED(3000))]);
    const [ha, gb] = tops.map((x) => JSON.parse(x));
    step(`round ${round + 1}: nobody is drawn faster than walking (fastest ${ha.v.toFixed(2)} u/s on the host's page, ${gb.v.toFixed(2)} on the guest's; walking 3)`, ha.v < 3.6 && gb.v < 3.6, JSON.stringify(tops));
  }
  const errs = [...host.errors, ...guest.errors, ...(await host.eval('__moonshot.errors')), ...(await guest.eval('__moonshot.errors'))];
  step('rounds: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await guest.close(); await host.close();
}

async function hostLeaves(browser, base, step) {
  const { host, guest, H, G } = await openRoom(browser, base, randomCode());
  await sleep(2500); // a checkpoint or two to the heir
  const others = [0, 1, 2, 3].filter((s) => s !== H && s !== G);
  await endRound(host, guest, H, G, others);
  await guest.waitFor('__moonshot.seq().step === "reel"', 8000).catch(() => {});
  const g0 = JSON.parse(await guest.eval(SEQ));
  // The host leaves during the highlights.
  await host.eval('__moonshot.leave()');
  await host.close();
  const took = await guest.waitFor('__moonshot.room && __moonshot.room.owner === true && __moonshot.host && __moonshot.host.started', 15000).then(() => true, () => false);
  step(`leave: the host leaves during the highlights (the guest's page was at "${g0.step}"); the guest's page takes the room over`, took);
  // After the hand-over his page goes to the standings, and the room goes on to the next round.
  const st = await guest.waitFor('__moonshot.seq().step === "standings" || __moonshot.view.round === 2', 15000).then(() => guest.eval(SEQ), (e) => e.message);
  const next = await guest.waitFor('__moonshot.view.round === 2 && (__moonshot.view.phase === "countdown" || __moonshot.view.phase === "play")', 45000).then(() => true, () => false);
  step('leave: the guest\'s page shows the standings, then the room goes on to round 2', next, String(st).slice(0, 200));
  if (next) {
    await guest.waitFor('__moonshot.view.phase === "play" && __moonshot.view.time - __moonshot.view.playStartTick / 120 > 0.6', 10000);
    await guest.eval(WALK);
    const top = JSON.parse(await guest.eval(OTHERS_SPEED(3000)));
    step(`leave: in round 2 nobody is drawn faster than walking (fastest ${top.v.toFixed(2)} u/s)`, top.v < 3.6, JSON.stringify(top));
  }
  const errs = [...guest.errors, ...(await guest.eval('__moonshot.errors'))];
  step('leave: no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
  await guest.close();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
