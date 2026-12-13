// Tests for the host's choices (0.0.06): every new lobby setting accepts its legal values from the
// owner and refuses the rest, and all of them are refused from a guest; the world choice reaches the
// match rules and every client builds the same world; "random" becomes a legal world at the start;
// teams in the lobby (moving seats, a guest's own switch, "even out", no start with an empty team);
// levels per computer seat; 8 seats (the ninth person is turned away); a late joiner in Respawn
// takes a computer player's seat at once; the client's prediction of its own rocks after a throw;
// and malformed versions of every new message refused without throwing. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, pickRandomWorld } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryPair, memoryLink } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { checkFromClient, checkFromHost, CFG_CHOICES, PROTOCOL, SEED_MAX } from '../src/net/protocol.js';
import { C, WORLD_IDS, WORLD_INFO, createWorld, height, norm, spawnFlyingRock, ticksFor } from '../src/sim/index.js';

/** A room: a host, its owner's client and helpers (as in test/lobby.test.js). */
function room({ seats = 4, botsFill = true, rules = { countdown: 0 } } = {}) {
  const sched = createScheduler(0);
  const host = new HostSession({ clock: sched.now, seats, seed: 5, botsFill, rules });
  const clients = [];
  const join = (name, { owner = false, token = '', spectate = false } = {}) => {
    const [a, b] = memoryPair();
    host.accept(a, { owner });
    const c = new ClientSession(b, { clock: sched.now, name, token, spectate });
    c.events = [];
    for (const ev of ['welcome', 'refused', 'start', 'nope']) c.on(ev, (m) => c.events.push([ev, m]));
    clients.push(c);
    c.update();
    return c;
  };
  const run = (ms = 50) => {
    const end = sched.now() + ms;
    for (let t = sched.now(); t <= end; t += 16) {
      sched.runUntil(t);
      host.update();
      for (const c of clients) c.update();
    }
  };
  const owner = join('Host', { owner: true, token: 'tok-host' });
  run();
  return { sched, host, clients, join, run, owner };
}
const nopes = (c) => c.events.filter((e) => e[0] === 'nope').map((e) => e[1].why);

/** A 32-bit hash of a world's heights at 200 spread directions. */
function heightHash(W) {
  let h = 0x811c9dc5;
  for (let i = 0; i < 200; i++) {
    const u = norm([Math.sin(i * 1.7 + 0.3), Math.cos(i * 2.3 + 0.1), Math.sin(i * 0.9 + 2)]);
    const s = height(W, u).toFixed(6);
    for (let k = 0; k < s.length; k++) h = Math.imul(h ^ s.charCodeAt(k), 0x01000193);
  }
  return h >>> 0;
}

test('settings: each new one takes its legal values from the owner and refuses the rest', () => {
  const r = room();
  const cfg = () => r.host.lobby().cfg;
  // Legal values, one at a time (spaced out: the lobby's message rate is limited).
  for (const world of [...WORLD_IDS, 'random']) { r.owner.setCfg({ world }); r.run(220); assert.equal(cfg().world, world); }
  for (const worldSeed of [0, 12345, SEED_MAX]) { r.owner.setCfg({ worldSeed }); r.run(220); assert.equal(cfg().worldSeed, worldSeed); }
  for (const mode of CFG_CHOICES.mode) { r.owner.setCfg({ mode }); r.run(220); assert.equal(cfg().mode, mode); assert.equal(r.host.rules.mode, mode); }
  for (const teams of [true, false]) { r.owner.setCfg({ teams }); r.run(220); assert.equal(cfg().teams, teams); assert.equal(r.host.rules.teams, teams); }
  for (const matchTime of [180, 300, 480]) { r.owner.setCfg({ matchTime }); r.run(220); assert.equal(r.host.rules.matchTime, matchTime); }
  for (const scoreTarget of [0, 10, 15, 20]) { r.owner.setCfg({ scoreTarget }); r.run(220); assert.equal(r.host.rules.scoreTarget, scoreTarget); }
  for (const seats of [2, 5, 8, 4]) { r.owner.setCfg({ seats }); r.run(220); assert.equal(r.host.seats.length, seats); }
  assert.deepEqual(nopes(r.owner), [], 'nothing legal was refused');
  // Illegal values are refused by the checks (nothing changes, and the host never throws).
  const before = JSON.stringify(r.host.lobby());
  const bad = [
    { world: 'moon' }, { world: 'flat' }, { world: 7 }, { world: '' }, { worldSeed: -1 }, { worldSeed: SEED_MAX + 1 }, { worldSeed: 1.5 },
    { worldSeed: '5' }, { mode: 'ctf' }, { mode: 1 }, { teams: 'yes' }, { teams: 1 }, { matchTime: 200 }, { matchTime: '300' },
    { scoreTarget: 12 }, { scoreTarget: -10 }, { scoreTarget: null }, { seats: 9 }, { seats: 1 }, { seats: 8.5 },
  ];
  for (const b of bad) r.owner.conn.send({ t: 'cfg', ...b });
  r.run();
  assert.equal(JSON.stringify(r.host.lobby()), before);
  assert.equal(r.host.stats.errors, 0);
  assert.ok(r.host.stats.bad >= bad.length);
});

test('settings: every new one, and team, level and even out, are refused from a guest', () => {
  const r = room();
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  r.owner.setCfg({ teams: true });
  r.run();
  const before = JSON.stringify(r.host.lobby());
  const rulesBefore = JSON.stringify(r.host.rules);
  a.setCfg({ world: 'giant' }); a.setCfg({ worldSeed: 99 }); a.setCfg({ mode: 'respawn' }); a.setCfg({ teams: false });
  a.setCfg({ matchTime: 480 }); a.setCfg({ scoreTarget: 20 }); a.setCfg({ seats: 8 });
  a.setLevel(2, 'hard'); a.evenTeams();
  a.setTeam(0, 1); // the owner's seat: not his to move
  r.run();
  assert.equal(JSON.stringify(r.host.lobby()), before);
  assert.equal(JSON.stringify(r.host.rules), rulesBefore);
  assert.deepEqual(nopes(a), ['owner', 'owner', 'owner', 'owner', 'owner', 'owner', 'owner', 'owner', 'owner', 'team']);
});

test('the world choice reaches the match rules; host and every client build the same world', () => {
  const r = room();
  const a = r.join('Ann', { token: 'tok-a' });
  const b = r.join('Bob', { token: 'tok-b' });
  r.run();
  r.owner.setCfg({ world: 'cinder', worldSeed: 4242 });
  a.setReady(true); b.setReady(true);
  r.run();
  r.owner.start();
  r.run(200);
  assert.equal(r.host.state.rules.world, 'cinder');
  assert.equal(r.host.state.rules.worldSeed, 4242);
  const want = heightHash(createWorld(r.host.state.rules.world, r.host.state.rules.worldSeed));
  for (const c of [r.owner, a, b]) {
    assert.equal(c.rules.world, 'cinder');
    assert.equal(c.rules.worldSeed, 4242);
    // Each built on its own (not the shared cache), from what its client was told.
    assert.equal(heightHash(createWorld(c.rules.world, c.rules.worldSeed)), want);
  }
});

test('"random" becomes a legal world when the match starts, picked by the host, suited to the seats', () => {
  for (let seed = 0; seed < 40; seed++) {
    for (const n of [2, 4, 6, 8]) {
      const id = pickRandomWorld(seed, n);
      assert.ok(WORLD_IDS.includes(id), id);
      const w = WORLD_INFO.find((x) => x.id === id);
      assert.ok(n >= w.players[0] && n <= w.players[1], `${id} suits ${n}`);
    }
  }
  const r = room({ seats: 8 });
  r.owner.setCfg({ world: 'random' });
  r.run();
  r.owner.start();
  r.run(100);
  assert.ok(WORLD_IDS.includes(r.host.state.rules.world));
  assert.equal(r.owner.rules.world, r.host.state.rules.world, 'the client is told which');
  assert.equal(r.host.lobby().cfg.world, 'random', 'the lobby keeps the choice for next time');
});

test('teams in the lobby: the owner moves any seat; a guest only his own, not while ready; an empty team stops the start; even out balances', () => {
  const r = room({ seats: 4, botsFill: true });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  r.owner.setCfg({ teams: true });
  r.run();
  assert.deepEqual(r.host.lobby().seats.map((s) => s.team), [0, 1, 0, 1], 'seats start alternating');
  // Everyone on team A: the start is refused while team B is empty.
  r.owner.setTeam(1, 0); r.owner.setTeam(3, 0);
  a.setReady(true);
  r.run();
  assert.equal(r.host.startWhy(), 'teams');
  assert.equal(r.owner.lobby.why, 'teams');
  r.owner.start();
  r.run();
  assert.equal(r.host.started, false);
  // A ready guest may not switch; once not ready he may (his own seat only).
  a.setTeam(1, 1);
  r.run();
  assert.equal(r.host.lobby().seats[1].team, 0);
  a.setReady(false);
  a.setTeam(1, 1);
  a.setTeam(2, 1);
  r.run();
  assert.equal(r.host.lobby().seats[1].team, 1);
  assert.equal(r.host.lobby().seats[2].team, 0, 'not his seat');
  assert.deepEqual(nopes(a).slice(-2), ['team', 'team']);
  // Even out: 3 against 1 becomes 2 against 2, moving computer seats before people.
  r.owner.setTeam(1, 0);
  r.run();
  r.owner.evenTeams();
  r.run();
  const t = r.host.lobby().seats.map((s) => s.team);
  assert.equal(t.filter((x) => x === 0).length, 2);
  assert.equal(t[0], 0, 'the owner stayed');
  assert.equal(t[1], 0, 'Ann (a person) stayed');
  assert.equal(r.host.startWhy(), 'ready');
  // Odd counts: uneven teams are allowed as long as neither is empty.
  r.owner.setCfg({ seats: 3 });
  a.setReady(true);
  r.run();
  r.owner.evenTeams();
  r.run();
  const t3 = r.host.lobby().seats.map((s) => s.team);
  assert.ok(Math.abs(t3.filter((x) => x === 0).length - t3.filter((x) => x === 1).length) === 1);
  assert.equal(r.host.startWhy(), '');
  r.owner.start();
  r.run(100);
  assert.deepEqual(r.host.state.players.map((p) => p.team), t3, 'the match has the lobby\'s teams');
});

test('levels: the owner sets each computer seat\'s level (an open one too, for fill); never a person\'s; the match gets them', () => {
  const r = room({ seats: 4, botsFill: true });
  r.join('Ann', { token: 'tok-a' });
  r.run();
  assert.ok(r.host.lobby().seats.every((s) => s.level === 'normal'), 'normal by default');
  r.owner.setSeat(2, 'bot');
  r.owner.setLevel(2, 'hard');
  r.owner.setLevel(3, 'easy');   // open: fill will put a computer player there
  r.owner.setLevel(1, 'hard');   // Ann's seat
  r.owner.conn.send({ t: 'level', i: 2, v: 'expert' });
  r.run();
  assert.equal(r.host.lobby().seats[2].level, 'hard');
  assert.equal(r.host.lobby().seats[3].level, 'easy');
  assert.deepEqual(nopes(r.owner), ['level']);
  r.clients[1].setReady(true);
  r.run();
  r.owner.start();
  r.run(100);
  assert.equal(r.host.state.players[2].bot.level, 'hard');
  assert.equal(r.host.state.players[3].bot.level, 'easy');
});

test('8 seats: the lobby fills 8; the ninth person is refused with "full"', () => {
  const r = room({ seats: 8, botsFill: false });
  const guests = [];
  for (let i = 1; i < 8; i++) guests.push(r.join(`P${i}`, { token: `tok-${i}` }));
  r.run();
  assert.equal(r.host.lobby().seats.filter((s) => s.kind === 'human').length, 8);
  assert.deepEqual(guests.map((g) => g.seat), [1, 2, 3, 4, 5, 6, 7]);
  const ninth = r.join('P9', { token: 'tok-9' });
  r.run();
  assert.deepEqual(ninth.events.filter((e) => e[0] === 'refused').map((e) => e[1]), [{ why: 'full' }]);
  for (const g of guests) g.setReady(true);
  r.run();
  r.owner.start();
  r.run(100);
  assert.equal(r.host.state.players.length, 8);
  assert.equal(r.host.state.rocks.length, 48);
});

test('Respawn: someone joining mid-match takes a computer player\'s seat at once, with its score', () => {
  const r = room({ seats: 3, botsFill: true, rules: { countdown: 0, mode: 'respawn' } });
  r.owner.start();
  r.run(200);
  r.host.state.players[2].score = 4;
  const late = r.join('Late', { token: 'tok-late' });
  r.run(100);
  assert.equal(late.seat >= 1, true, 'seated at once, no round to wait for');
  assert.equal(r.host.state.players[late.seat].kind, 'human');
  if (late.seat === 2) assert.equal(r.host.state.players[2].score, 4, 'the seat keeps its score');
  // Last One Standing still waits for the next round.
  const r2 = room({ seats: 3, botsFill: true });
  r2.owner.start();
  r2.run(200);
  const w = r2.join('Late', { token: 'tok-late2' });
  r2.run(100);
  assert.equal(w.seat, -1);
});

test('the client predicts its own rocks at once after a throw, and the host corrects it when it refuses the throw', () => {
  const sched = createScheduler(0);
  const link = memoryLink({ now: sched.now, at: sched.at, delay: 120, jitter: 0, loss: 0, seed: 1 });
  const host = new HostSession({ clock: sched.now, seats: 2, seed: 3, botsFill: true, rules: { countdown: 0, startCarried: 2, world: 'flat' } });
  const [a, b] = link.pair();
  host.accept(a, { owner: true });
  const client = new ClientSession(b, { clock: sched.now, name: 'me' });
  let t = 0;
  const run = (ms) => { const end = t + ms; for (; t <= end; t += 16) { sched.runUntil(t); host.update(); client.update(); } };
  run(200);
  host.start();
  run(1200);
  const me = () => client.view.players[client.seat];
  assert.equal(me().carried, 2);
  const u = me().u, d = [u[1], -u[0], 0];
  // A throw: one rock fewer at once, long before the host hears of it.
  assert.ok(client.throwRock(d, 6));
  run(1);
  assert.equal(me().carried, 1, 'at once');
  assert.equal(host.state.players[0].carried, 2, 'the host has not heard yet');
  // A second throw inside the cooldown: the host holds it back a moment; the count never goes back up.
  assert.ok(client.throwRock(d, 6));
  let worst = 0;
  for (let i = 0; i < 40; i++) { run(16); worst = Math.max(worst, me().carried); }
  assert.equal(worst, 0, 'stayed at 0 while the host held the throw for the cooldown');
  assert.equal(host.state.players[0].carried, 0);
  // A throw the host refuses (it took the rock away meanwhile): the count comes back from the host.
  run(500);
  host.state.players[0].carried = 1;
  const rock = host.state.rocks.find((r) => r.mode !== 'held');
  rock.mode = 'held'; rock.holder = 0;
  run(400);
  assert.equal(me().carried, 1);
  // The host takes the rock again just as the client throws (the client could not know).
  rock.mode = 'ground'; rock.holder = -1; host.state.players[0].carried = 0;
  assert.ok(client.throwRock(d, 6), 'the client still thinks it holds one');
  run(1);
  assert.equal(me().carried, 0);
  run(600);
  assert.equal(me().carried, 0, 'and the host agrees: none');
  host.state.players[0].carried = 1; rock.mode = 'held'; rock.holder = 0;
  run(400);
  assert.equal(me().carried, 1, 'corrected from the host');
});

test('every new message and setting: malformed versions are refused without throwing', () => {
  const good = [
    [{ t: 'team', i: 3, v: 1 }, { t: 'team', i: 3, v: 1 }],
    [{ t: 'level', i: 7, v: 'hard', x: 1 }, { t: 'level', i: 7, v: 'hard' }],
    [{ t: 'even', all: true }, { t: 'even' }],
    [{ t: 'cfg', world: 'twin', worldSeed: 7, mode: 'respawn', teams: true, matchTime: 480, scoreTarget: 0 },
      { t: 'cfg', world: 'twin', worldSeed: 7, mode: 'respawn', teams: true, matchTime: 480, scoreTarget: 0 }],
    [{ t: 'cfg', seats: 8 }, { t: 'cfg', seats: 8 }],
  ];
  for (const [m, want] of good) assert.deepEqual(checkFromClient(m), want);
  const hostile = {};
  Object.defineProperty(hostile, 'v', { get() { throw new Error('boom'); } });
  const bad = [
    { t: 'team' }, { t: 'team', i: 1 }, { t: 'team', i: 1, v: 2 }, { t: 'team', i: 1, v: '1' }, { t: 'team', i: 8, v: 0 }, { t: 'team', i: -1, v: 0 },
    { t: 'level' }, { t: 'level', i: 1, v: 'expert' }, { t: 'level', i: 1, v: 2 }, { t: 'level', i: 9, v: 'easy' }, { t: 'level', i: '1', v: 'easy' },
    { t: 'level', i: 1, v: 'constructor' }, { t: 'team', ...{}, get v() { throw new Error('x'); } },
    { t: 'cfg', world: 'nowhere' }, { t: 'cfg', world: ['standard'] }, { t: 'cfg', worldSeed: 2 ** 33 }, { t: 'cfg', worldSeed: NaN },
    { t: 'cfg', mode: 'deathmatch' }, { t: 'cfg', teams: 'on' }, { t: 'cfg', matchTime: 60 }, { t: 'cfg', scoreTarget: 5 }, { t: 'cfg', seats: 9 },
    hostile,
  ];
  for (const m of bad) {
    let res;
    assert.doesNotThrow(() => { res = checkFromClient(m); });
    assert.equal(res, null, `accepted: ${(() => { try { return JSON.stringify(m); } catch { return 'hostile'; } })()}`);
  }
  // From the host: a lobby with odd new fields keeps only sane values.
  const l = checkFromHost({ t: 'lobby', you: 0, seats: [{ kind: 'bot', team: 5, level: 'god' }, { kind: 'open', team: 1, level: 'easy' }],
    cfg: { world: 'mars', worldSeed: -4, mode: 'x', teams: 'yes', matchTime: 1, scoreTarget: 3 } });
  assert.equal(l.seats[0].team, 0); assert.equal(l.seats[0].level, 'normal');
  assert.equal(l.seats[1].team, 1); assert.equal(l.seats[1].level, 'easy');
  assert.deepEqual([l.cfg.world, l.cfg.worldSeed, l.cfg.mode, l.cfg.teams, l.cfg.matchTime, l.cfg.scoreTarget], ['standard', 1, 'lms', false, 300, 15]);
  // New events: good ones pass, bad fields are refused.
  const ev = checkFromHost({ t: 'ev', k: 9, e: [{ type: 'respawn', tick: 9, seat: 2, at: [0, 0, 1] }, { type: 'sudden', tick: 9 },
    { type: 'eliminated', tick: 9, seat: 1, place: 0, back: 3 }, { type: 'hit', tick: 9, seat: 1, by: 0, score: -2 },
    { type: 'hit', tick: 9, seat: 1, by: 0, score: 'lots' }, { type: 'eliminated', tick: 9, seat: 1, back: -1 }] });
  assert.equal(ev.e.length, 4);
  // The host never throws on any of them, from the owner or a guest.
  const r = room();
  const [x, y] = memoryPair();
  r.host.accept(x);
  y.send({ t: 'hello', v: PROTOCOL, name: 'Z' });
  for (const m of [...bad, ...good.map((g) => g[0])]) { try { y.send(m); } catch { /* unsendable */ } }
  for (const m of [...bad, ...good.map((g) => g[0])]) { try { r.owner.conn.send(m); } catch { /* unsendable */ } }
  r.run();
  assert.equal(r.host.stats.errors, 0);
  assert.equal(r.host.started, false);
});
