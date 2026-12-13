// Tests for the lobby, chat and rejoining, on a HostSession with clients over the in-memory link
// in pretend time: seats fill in order, a full room and a wrong version are refused, colours,
// ready marks, the owner's settings, computer players and removals, starting only when allowed,
// back to the lobby after a match, rejoining by token, chat history and system lines, and every
// new message type checked against malformed and illegal versions. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { HostSession, LOBBY } from '../src/net/host.js';
import { ClientSession } from '../src/net/client.js';
import { memoryPair } from '../src/net/transports.js';
import { createScheduler } from '../src/net/clock.js';
import { checkFromClient, checkFromHost, PROTOCOL } from '../src/net/protocol.js';
import { CHAT_KEEP } from '../src/net/chat.js';

/** A room: a host, its owner's client ("Host") and helpers to join, run and look. */
function room({ seats = 4, botsFill = false, lobbyAfterMs = 0, rules = { countdown: 0 } } = {}) {
  const sched = createScheduler(0);
  const host = new HostSession({ clock: sched.now, seats, seed: 5, botsFill, lobbyAfterMs, rules });
  const clients = [];
  const join = (name, { owner = false, token = '' } = {}) => {
    const [a, b] = memoryPair();
    host.accept(a, { owner });
    const c = new ClientSession(b, { clock: sched.now, name, token });
    c.events = [];
    for (const ev of ['welcome', 'refused', 'start', 'ended', 'chat', 'nope', 'closed', 'away']) c.on(ev, (m) => c.events.push([ev, m]));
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

const kinds = (host) => host.lobby().seats.map((s) => s.kind).join(',');
const got = (c, ev) => c.events.filter((e) => e[0] === ev).map((e) => e[1]);

test('joining fills seats in order; a full room is refused with "full"; a wrong version with "version"', () => {
  const r = room({ seats: 3 });
  const a = r.join('Ann', { token: 'tok-a' });
  const b = r.join('Bob', { token: 'tok-b' });
  r.run();
  assert.equal(r.owner.seat, 0);
  assert.equal(a.seat, 1);
  assert.equal(b.seat, 2);
  assert.equal(r.owner.owner, true);
  assert.equal(a.owner, false);
  assert.deepEqual(a.lobby.seats.map((s) => s.name), ['Host', 'Ann', 'Bob']);
  assert.equal(a.lobby.seats[0].host, true);
  const c = r.join('Cat', { token: 'tok-c' });
  r.run();
  assert.deepEqual(got(c, 'refused'), [{ why: 'full' }]);
  assert.equal(c.status, 'refused');
  // A wrong protocol version.
  const [x, y] = memoryPair();
  r.host.accept(x);
  const answers = [];
  y.onmessage = (m) => answers.push(m);
  y.send({ t: 'hello', v: PROTOCOL + 1, name: 'Old' });
  assert.deepEqual(answers, [{ t: 'welcome', v: PROTOCOL, ok: false, why: 'version' }]);
  assert.equal(kinds(r.host), 'human,human,human');
  // Unnamed players are called after their seat.
  const r2 = room();
  const n = r2.join('');
  r2.run();
  assert.equal(n.lobby.seats[1].name, 'Player 2');
});

test('colours: each seat gets a free one; a colour another seat uses is refused', () => {
  const r = room();
  const a = r.join('Ann');
  r.run();
  const colors = a.lobby.seats.filter((s) => s.kind === 'human').map((s) => s.color);
  assert.equal(new Set(colors).size, 2, 'different colours');
  a.setColor(colors[0]); // the host's
  r.run();
  assert.deepEqual(got(a, 'nope'), [{ why: 'color' }]);
  assert.equal(r.host.lobby().seats[1].color, colors[1], 'unchanged');
  a.setColor(6);
  r.run();
  assert.equal(r.host.lobby().seats[1].color, 6);
  r.owner.setColor(7);
  r.run();
  assert.equal(r.host.lobby().seats[0].color, 7, 'the host may change his too');
  r.owner.setCfg({ botsFill: false });
  r.owner.setSeat(2, 'bot');
  r.run();
  a.setColor(r.host.lobby().seats[2].color);
  r.run();
  assert.equal(got(a, 'nope').length, 2, 'a computer player\'s colour is taken too');
});

test('ready toggles; the host is always ready', () => {
  const r = room();
  const a = r.join('Ann');
  r.run();
  assert.equal(r.host.lobby().seats[0].ready, true);
  assert.equal(r.host.lobby().seats[1].ready, false);
  a.setReady(true);
  r.run();
  assert.equal(a.lobby.seats[1].ready, true);
  a.setReady(false);
  r.run();
  assert.equal(r.owner.lobby.seats[1].ready, false);
  r.owner.setReady(false);
  r.run();
  assert.equal(r.host.lobby().seats[0].ready, true);
});

test('host-only messages from a guest are refused and change nothing', () => {
  const r = room();
  const a = r.join('Ann', { token: 'tok-a' });
  const b = r.join('Bob', { token: 'tok-b' });
  r.run();
  b.setReady(true);
  r.run();
  const before = JSON.stringify(r.host.lobby());
  const rulesBefore = JSON.stringify(r.host.rules);
  a.setCfg({ seats: 2, roundWins: 1, roundTime: 120, botsFill: true });
  a.setSeat(3, 'bot');
  a.kick(2);
  a.kick(0);
  a.start();
  a.toLobby();
  r.run();
  assert.equal(JSON.stringify(r.host.lobby()), before);
  assert.equal(JSON.stringify(r.host.rules), rulesBefore);
  assert.equal(r.host.started, false);
  assert.equal(b.status, 'lobby', 'nobody was removed');
  assert.equal(got(a, 'nope').length, 6);
  assert.ok(got(a, 'nope').every((n) => n.why === 'owner'));
});

test('settings: rounds, round time, computer fill; the seat count never drops a seated person', () => {
  const r = room({ seats: 4 });
  const a = r.join('Ann', { token: 'tok-a' });
  const b = r.join('Bob', { token: 'tok-b' });
  const c = r.join('Cat', { token: 'tok-c' });
  r.run();
  r.owner.setCfg({ roundWins: 5, roundTime: 240, botsFill: true });
  r.run();
  const { seats, roundWins, roundTime, botsFill } = a.lobby.cfg;
  assert.deepEqual({ seats, roundWins, roundTime, botsFill }, { seats: 4, roundWins: 5, roundTime: 240, botsFill: true });
  assert.equal(r.host.rules.roundWins, 5);
  assert.equal(r.host.rules.roundTime, 240);
  // Four people on four seats: three seats would drop one, so it is refused.
  r.owner.setCfg({ seats: 3 });
  r.run();
  assert.equal(r.host.seats.length, 4);
  assert.deepEqual(got(r.owner, 'nope'), [{ why: 'cfg' }]);
  // Ann leaves: seat 2 (index 1) opens; three seats now keeps everyone, Bob and Cat move up.
  a.close();
  r.run();
  r.owner.setCfg({ seats: 3 });
  r.run();
  assert.equal(r.host.seats.length, 3);
  assert.deepEqual(r.host.lobby().seats.map((s) => s.name), ['Host', 'Bob', 'Cat']);
  assert.equal(b.seat, 1);
  assert.equal(c.seat, 2);
  r.owner.setCfg({ seats: 4 });
  r.run();
  assert.equal(kinds(r.host), 'human,human,human,open');
  // A malformed setting is refused by the checks and changes nothing.
  r.owner.conn.send({ t: 'cfg', roundWins: 4 });
  r.owner.conn.send({ t: 'cfg', seats: 9 });
  r.run();
  assert.equal(r.host.rules.roundWins, 5);
  assert.equal(r.host.seats.length, 4);
});

test('computer players: added on an open seat, removed again; never on a person\'s seat', () => {
  const r = room({ seats: 4 });
  const a = r.join('Ann');
  r.run();
  r.owner.setSeat(2, 'bot');
  r.run();
  assert.equal(kinds(r.host), 'human,human,bot,open');
  assert.ok(a.lobby.seats[2].color >= 0);
  r.owner.setSeat(1, 'bot');
  r.owner.setSeat(0, 'open');
  r.run();
  assert.equal(kinds(r.host), 'human,human,bot,open');
  assert.equal(got(r.owner, 'nope').length, 2);
  r.owner.setSeat(2, 'open');
  r.run();
  assert.equal(kinds(r.host), 'human,human,open,open');
});

test('kick: the seat is freed, he is told "kicked", and his token is refused afterwards', () => {
  const r = room({ seats: 3 });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  r.owner.kick(1);
  r.run();
  assert.deepEqual(got(a, 'closed'), [{ why: 'kicked' }]);
  assert.equal(kinds(r.host), 'human,open,open');
  assert.ok(r.owner.chatLines.some((l) => l.sys && /Ann was removed/.test(l.text)));
  assert.ok(!r.owner.chatLines.some((l) => /Ann left/.test(l.text)), 'not also "left"');
  const again = r.join('Ann', { token: 'tok-a' });
  r.run();
  assert.deepEqual(got(again, 'refused'), [{ why: 'kicked' }]);
  const other = r.join('Ann', { token: 'tok-new' });
  r.run();
  assert.equal(other.seat, 1, 'another token is let in');
  // The host cannot be removed.
  r.owner.kick(0);
  r.run();
  assert.equal(r.host.lobby().seats[0].kind, 'human');
  // Mid-match a removed player's seat goes to a computer player, not kept for him.
  r.owner.setCfg({ botsFill: true });
  other.setReady(true);
  r.run();
  r.owner.start();
  r.run();
  assert.equal(r.host.started, true);
  r.owner.kick(1);
  r.run();
  assert.equal(r.host.state.players[1].kind, 'bot');
  assert.equal(r.host.lobby().seats[1].hold, false);
});

test('start: refused until two seats are filled and everyone is ready; then every client gets "start"', () => {
  const r = room({ seats: 4, botsFill: false });
  r.owner.start();
  r.run();
  assert.equal(r.host.started, false, 'alone with no computer players');
  assert.equal(r.owner.lobby.why, 'players');
  assert.deepEqual(got(r.owner, 'nope'), [{ why: 'start' }]);
  const a = r.join('Ann');
  const b = r.join('Bob');
  r.run();
  assert.equal(r.owner.lobby.can, false);
  assert.equal(r.owner.lobby.why, 'ready');
  r.owner.start();
  r.run();
  assert.equal(r.host.started, false, 'not everyone is ready');
  a.setReady(true);
  r.run();
  r.owner.start();
  r.run();
  assert.equal(r.host.started, false, 'Bob is not ready');
  b.setReady(true);
  r.run();
  assert.equal(r.owner.lobby.can, true);
  r.owner.start();
  r.run();
  assert.equal(r.host.started, true);
  for (const c of [r.owner, a, b]) {
    assert.equal(got(c, 'start').length, 1);
    assert.equal(c.status, 'playing');
  }
  assert.equal(r.host.state.players.length, 3, 'no computer fill: the empty seat is left out');
  // With computer fill, the host may start alone.
  const r2 = room({ seats: 2, botsFill: true });
  assert.equal(r2.owner.lobby.can, true);
  r2.owner.start();
  r2.run();
  assert.equal(r2.host.started, true);
  assert.equal(r2.host.state.players[1].kind, 'bot');
});

test('after a match everyone is back in the lobby, ready marks cleared; fill seats open again', () => {
  const r = room({ seats: 4, botsFill: true, lobbyAfterMs: 3000 });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  a.setReady(true);
  r.run();
  r.owner.start();
  r.run(500);
  assert.equal(kinds(r.host), 'human,human,bot,bot');
  // The owner ends the match.
  r.owner.toLobby();
  r.run();
  assert.equal(r.host.started, false);
  for (const c of [r.owner, a]) {
    assert.equal(c.status, 'lobby');
    assert.equal(got(c, 'ended').length, 1);
  }
  assert.equal(a.lobby.seats[1].ready, false, 'ready cleared');
  assert.equal(kinds(r.host), 'human,human,open,open');
  // And by itself once a match is over (lobbyAfterMs).
  a.setReady(true);
  r.run();
  r.owner.start();
  r.run(200);
  r.host.state.phase = 'matchEnd';
  r.run(2000);
  assert.equal(r.host.started, true, 'not before lobbyAfterMs');
  r.run(1500);
  assert.equal(r.host.started, false);
  assert.equal(a.status, 'lobby');
  assert.equal(a.lobby.seats[1].ready, false);
});

test('a person who drops out of the lobby keeps the seat for a while and can take it back', () => {
  const r = room({ seats: 3 });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  a.conn.close(); // no goodbye: a dropped connection
  r.run();
  assert.equal(r.host.lobby().seats[1].kind, 'human');
  assert.equal(r.host.lobby().seats[1].conn, false);
  assert.ok(r.owner.chatLines.some((l) => /Ann lost connection/.test(l.text)));
  const back = r.join('Ann', { token: 'tok-a' });
  r.run();
  assert.equal(back.seat, 1);
  assert.equal(r.host.lobby().seats[1].conn, true);
  back.conn.close();
  r.run(LOBBY.GRACE_MS + 100);
  assert.equal(r.host.lobby().seats[1].kind, 'open', 'opened after the grace time');
});

test('rejoin: mid-match a computer player takes the seat within one step; the same token gets it back with its lives and wins', () => {
  const r = room({ seats: 3, botsFill: true, rules: { countdown: 0, roundTime: 600 } });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  a.setReady(true);
  r.run();
  r.owner.start();
  r.run(1000);
  const seat = a.seat;
  assert.equal(r.host.state.players[seat].kind, 'human');
  const tick0 = r.host.state.tick;
  a.conn.close();
  assert.equal(r.host.state.players[seat].kind, 'bot', 'a computer player at once');
  assert.equal(r.host.state.tick, tick0, 'within the same step');
  assert.equal(r.host.lobby().seats[seat].hold, true);
  assert.equal(r.host.lobby().seats[seat].name, 'Ann');
  r.run(500);
  // Give the seat something to keep.
  const pl = r.host.state.players[seat];
  pl.wins = 2;
  pl.lives = 1;
  // A different token does not get the seat: it watches.
  const stranger = r.join('Ann', { token: 'tok-zzz' });
  r.run();
  assert.equal(stranger.seat, -1);
  assert.equal(r.host.state.players[seat].kind, 'bot');
  const back = r.join('Ann', { token: 'tok-a' });
  back.update();
  assert.equal(back.seat, seat, 'the seat back at once');
  assert.equal(r.host.state.players[seat].kind, 'human');
  assert.equal(r.host.state.players[seat].wins, 2);
  assert.equal(r.host.state.players[seat].lives, 1);
  r.run(300);
  assert.equal(back.status, 'playing');
  assert.ok(back.view.ready);
  assert.equal(back.view.players[seat].wins, 2);
  // And plays.
  const u0 = r.host.state.players[seat].u.slice();
  back.walk([-u0[0], -u0[1] + 0.3, -u0[2]]);
  r.run(1000);
  const u1 = r.host.state.players[seat].u;
  assert.ok(Math.hypot(u1[0] - u0[0], u1[1] - u0[1], u1[2] - u0[2]) > 0.1, 'he walks');
  assert.ok(r.owner.chatLines.some((l) => /Ann lost connection · computer plays/.test(l.text)));
  assert.ok(r.owner.chatLines.some((l) => /Ann is back/.test(l.text)));
});

test('rejoin before the host noticed the drop: a quiet old connection gives way; a live one with the same token does not', () => {
  const r = room({ seats: 4, botsFill: true, rules: { countdown: 0, roundTime: 600 } });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  a.setReady(true);
  r.run();
  r.owner.start();
  r.run(500);
  const seat = a.seat;
  // A second page with the same token while Ann's page is alive (two tabs of one browser): it
  // does not take her seat; it watches.
  const twin = r.join('Ann', { token: 'tok-a' });
  r.run(200);
  assert.equal(twin.seat, -1);
  assert.equal(r.host.state.players[seat].kind, 'human');
  assert.equal(a.status, 'playing');
  twin.close();
  r.clients.splice(r.clients.indexOf(twin), 1);
  // Ann's link dies silently: her page stops being heard (no pings), the host has not noticed.
  r.clients.splice(r.clients.indexOf(a), 1);
  r.run(LOBBY.STALE_MS + 200);
  assert.equal(r.host.lobby().seats[seat].conn, true, 'the host still thinks she is there');
  const back = r.join('Ann', { token: 'tok-a' });
  r.run(100);
  assert.equal(back.seat, seat, 'she takes her seat over at once');
  assert.equal(r.host.state.players[seat].kind, 'human', 'never handed to a computer meanwhile');
  assert.equal(r.host.peers.size, 2, 'the dead connection is gone');
  assert.ok(r.owner.chatLines.some((l) => l.text === 'Ann is back'));
  // The host's own seat is never taken over, whatever the token.
  const imposter = r.join('Host', { token: 'tok-host' });
  r.run(LOBBY.STALE_MS + 200);
  assert.equal(imposter.seat, -1);
  assert.equal(r.owner.seat, 0);
});

test('chat: lines reach everyone, history reaches a late joiner, system lines, and the rate limit', () => {
  const r = room({ seats: 4 });
  const a = r.join('Ann', { token: 'tok-a' });
  r.run();
  assert.equal(r.owner.chat('hello  there'), 'sent');
  assert.equal(r.owner.chat('   '), 'empty');
  a.chat('hi <b>host</b>');
  r.run();
  const texts = (c) => c.chatLines.filter((l) => !l.sys).map((l) => `${l.name}: ${l.text}`);
  assert.deepEqual(texts(a), ['Host: hello there', 'Ann: hi <b>host</b>']);
  assert.deepEqual(texts(r.owner), texts(a));
  assert.ok(a.chatLines.find((l) => l.name === 'Ann').color >= 0);
  assert.ok(r.owner.chatLines.some((l) => l.sys && l.text === 'Ann joined'));
  // A late joiner gets the history.
  const b = r.join('Bob', { token: 'tok-b' });
  r.run();
  assert.deepEqual(texts(b), texts(a));
  assert.ok(b.chatLines.some((l) => l.sys && l.text === 'Bob joined'));
  // Leaving and being removed are told too.
  b.close();
  r.run();
  assert.ok(a.chatLines.some((l) => l.sys && l.text === 'Bob left'));
  // Rate limit: the sixth line in 10 s is refused, told only to the sender.
  r.run(10100); // Ann's first line has left the window
  for (let i = 0; i < 6; i++) a.chat(`line ${i}`);
  r.run();
  assert.equal(a.chatLines.filter((l) => /^line /.test(l.text)).length, 5);
  assert.deepEqual(got(a, 'nope'), [{ why: 'chat-fast' }]);
  assert.equal(got(r.owner, 'nope').length, 0);
  r.run(10000);
  a.chat('line 6');
  r.run();
  assert.ok(a.chatLines.some((l) => l.text === 'line 6'), 'the window slid');
  // Only the last CHAT_KEEP lines are kept.
  for (let i = 0; i < 80; i++) { r.owner.chat(`x${i}`); r.run(2100); }
  assert.equal(r.host.chat.length, CHAT_KEEP);
  const late = r.join('Cat');
  r.run();
  assert.equal(late.chatLines.length, CHAT_KEEP);
});

test('the host\'s page hidden: everyone is told, and so is someone who joins meanwhile', () => {
  const r = room();
  const a = r.join('Ann');
  r.run();
  r.host.setAway(true);
  r.run();
  assert.equal(a.hostAway, true);
  const b = r.join('Bob');
  r.run();
  assert.equal(b.hostAway, true);
  r.host.setAway(false);
  r.run();
  assert.equal(a.hostAway, false);
  assert.equal(b.hostAway, false);
});

test('closing the room tells everyone it was closed by the host', () => {
  const r = room();
  const a = r.join('Ann');
  r.run();
  r.host.close();
  r.run();
  assert.deepEqual(got(a, 'closed'), [{ why: 'host' }]);
});

test('every new message type: malformed and illegal versions are refused without throwing', () => {
  const good = [
    [{ t: 'ready', on: true }, { t: 'ready', on: true }],
    [{ t: 'color', c: 7 }, { t: 'color', c: 7 }],
    [{ t: 'chat', text: 'hi' }, { t: 'chat', text: 'hi' }],
    [{ t: 'leave', x: 1 }, { t: 'leave' }],
    [{ t: 'cfg', seats: 3, roundWins: 5, roundTime: 120, botsFill: false, evil: 1 }, { t: 'cfg', seats: 3, roundWins: 5, roundTime: 120, botsFill: false }],
    [{ t: 'cfg', botsFill: true }, { t: 'cfg', botsFill: true }],
    [{ t: 'seat', i: 2, kind: 'bot' }, { t: 'seat', i: 2, kind: 'bot' }],
    [{ t: 'kick', i: 1 }, { t: 'kick', i: 1 }],
    [{ t: 'start' }, { t: 'start' }],
    [{ t: 'toLobby' }, { t: 'toLobby' }],
    [{ t: 'hello', v: PROTOCOL, name: 'A', token: 'abc-123_X' }, { t: 'hello', v: PROTOCOL, name: 'A', spectate: false, token: 'abc-123_X' }],
  ];
  for (const [m, want] of good) assert.deepEqual(checkFromClient(m), want);
  const hostile = {};
  Object.defineProperty(hostile, 'text', { get() { throw new Error('boom'); } });
  const bad = [
    { t: 'ready' }, { t: 'ready', on: 'yes' }, { t: 'ready', on: 1 },
    { t: 'color' }, { t: 'color', c: 8 }, { t: 'color', c: -1 }, { t: 'color', c: 1.5 }, { t: 'color', c: '2' },
    { t: 'chat' }, { t: 'chat', text: 5 }, { t: 'chat', text: 'x'.repeat(1001) }, { t: 'chat', text: ['hi'] }, { t: 'chat', ...{}, get text() { throw new Error('x'); } },
    { t: 'cfg' }, { t: 'cfg', seats: 1 }, { t: 'cfg', seats: 9 }, { t: 'cfg', seats: 2.5 }, { t: 'cfg', roundWins: 2 }, { t: 'cfg', roundTime: 100 },
    { t: 'cfg', botsFill: 'no' }, { t: 'cfg', roundWins: '3' }, { t: 'cfg', seats: 3, roundWins: 7 },
    { t: 'seat' }, { t: 'seat', i: 1 }, { t: 'seat', i: 1, kind: 'human' }, { t: 'seat', i: -1, kind: 'bot' }, { t: 'seat', i: 8, kind: 'bot' },
    { t: 'seat', i: '1', kind: 'bot' },
    { t: 'kick' }, { t: 'kick', i: 9 }, { t: 'kick', i: 'all' }, { t: 'kick', i: NaN },
    { t: 'hello', v: PROTOCOL, token: 5 }, { t: 'hello', v: PROTOCOL, token: '<script>' }, { t: 'hello', v: PROTOCOL, token: 'x'.repeat(65) },
    { t: 'chat', text: hostile }, hostile,
  ];
  for (const m of bad) {
    let res;
    assert.doesNotThrow(() => { res = checkFromClient(m); });
    assert.equal(res, null, `accepted: ${(() => { try { return JSON.stringify(m); } catch { return 'hostile'; } })()}`);
  }
  // From the host.
  const line = { id: 3, seat: 1, name: 'Ann', color: 2, text: 'hi', sys: false };
  assert.deepEqual(checkFromHost({ t: 'chat', line: { ...line, html: '<b>' } }), { t: 'chat', line });
  assert.deepEqual(checkFromHost({ t: 'nope', why: 'color' }), { t: 'nope', why: 'color' });
  assert.deepEqual(checkFromHost({ t: 'away', on: true }), { t: 'away', on: true });
  assert.deepEqual(checkFromHost({ t: 'bye', why: 'kicked' }), { t: 'bye', why: 'kicked' });
  assert.deepEqual(checkFromHost({ t: 'bye', why: 'nonsense' }), { t: 'bye' });
  const badHost = [
    { t: 'chat' }, { t: 'chat', line: null }, { t: 'chat', line: { ...line, id: 0 } }, { t: 'chat', line: { ...line, text: '' } },
    { t: 'chat', line: { ...line, text: 5 } }, { t: 'nope', why: 'whatever' }, { t: 'nope' },
    { t: 'lobby', you: 0, seats: new Array(9).fill({ kind: 'open' }) }, { t: 'lobby', you: 8, seats: [] },
    { t: 'lobby', you: 0, seats: [{ kind: 'human', name: 7 }, 'x'] },
  ];
  for (const m of badHost) {
    let res;
    assert.doesNotThrow(() => { res = checkFromHost(m); });
    assert.equal(res, null, `accepted from the host: ${JSON.stringify(m)}`);
  }
  // A lobby with odd fields keeps only sane values.
  const l = checkFromHost({ t: 'lobby', you: 1, seats: [{ kind: 'human', name: 'A'.repeat(50), color: 99, ready: 'yes' }, { kind: 'bot', hold: 1 }], cfg: { seats: 50, roundWins: 4 }, why: 'evil', watchers: -3 });
  assert.equal(l.seats[0].name.length, 16);
  assert.equal(l.seats[0].color, -1);
  assert.equal(l.seats[0].ready, false);
  assert.equal(l.seats[1].hold, false);
  assert.equal(l.cfg.seats, 2);
  assert.equal(l.cfg.roundWins, 3);
  assert.equal(l.why, '');
  assert.equal(l.watchers, 0);
  // The host never throws on any of the bad messages either.
  const r = room();
  const [a, b] = memoryPair();
  r.host.accept(a);
  b.send({ t: 'hello', v: PROTOCOL, name: 'Z' });
  for (const m of [...bad, ...good.map((g) => g[0])]) { try { b.send(m); } catch { /* unsendable (hostile getter) */ } }
  r.run();
  assert.equal(r.host.stats.errors, 0);
  assert.equal(r.host.started, false);
});
