// A whole match between two headless Edge pages: one hosts, one joins, and they play a Respawn
// match on cinder in two teams with two computer players. It checks, from each page's
// window.__moonshot, that both pages agree on the world (a hash of its heights at 200
// directions, each page building it from what it was told), the mode, the teams and the scores at
// three moments, and that the match ends for both with the same table. Prints PASS or FAIL per
// step and exits non-zero on a failure.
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
    await sleep(500);
    const th = JSON.parse(await host.eval(TABLE)), tg = JSON.parse(await guest.eval(TABLE));
    step('the match ends for both with the same table', JSON.stringify(th) === JSON.stringify(tg) && th.winners.length > 0, `host ${JSON.stringify(th)}, guest ${JSON.stringify(tg)}`);
    const shown = await guest.eval('!document.querySelector("#match-end").classList.contains("hidden") && document.querySelectorAll("#match-end .sb-row").length');
    step('the guest\'s end panel shows the table', shown >= 4, `${shown} rows`);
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
