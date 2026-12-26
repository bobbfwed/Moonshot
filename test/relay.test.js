// Tests for the relays, which carry the traffic of two players who cannot reach each other directly
// (often two on one wifi): the logins in src/net/relay.js, when our own relay counts as answering, and
// which helper servers a link gets. No network is used here. Run with: node --test
// Ported from "No Receipt No Mercy" test/relay.test.js.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { RELAY, SPARE_RELAY } from '../src/net/relay.js';
import {
  RelayCheck, relayCheck, relayProblem, relayServer, OWN_RELAY, SPARE,
  RELAY_WAIT_MS, ANSWER_LASTS_MS, NO_ANSWER_LASTS_MS, FRESH_MS, DOUBT_MS,
} from '../src/net/relaycheck.js';
import { PUBLIC_ICE_SERVERS, STUN_SERVERS, iceServers, hostOnline, joinOnline } from '../src/net/transports.js';

const urls = (list) => list.flatMap((s) => s.urls);
const relayHosts = (list) => new Set(urls(list).filter((u) => u.startsWith('turn')).map((u) => u.split(':')[1]));
/** Lets everything that is waiting for a promise go on (the timers are mocked, setImmediate is not). */
const settle = () => new Promise((r) => { setImmediate(r); });

/** Pretend time; the clock and the timers move together. */
function pretendTime(t) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.after(() => mock.timers.reset());
}
function setup(over = {}) {
  const s = { up: true, asked: 0 };
  s.relay = new RelayCheck({ ask: () => { s.asked++; return Promise.resolve(s.up); }, now: () => Date.now(), offline: () => false, ...over });
  return s;
}

test('both relays are filled in: same-wifi play depends on them', () => {
  // If someone blanks or half-fills src/net/relay.js this says so, rather than the game quietly going
  // back to the free relays that are often down.
  for (const [relay, server] of [[RELAY, OWN_RELAY], [SPARE_RELAY, SPARE]]) {
    assert.equal(relayProblem(relay), null);
    assert.ok(server.urls.length >= 1 && server.urls.every((u) => /^turns?:/.test(u)));
  }
});

test('while our own relay answers it is the only one, otherwise the spare and the public ones are used', () => {
  assert.deepEqual(iceServers(true), [OWN_RELAY, ...STUN_SERVERS]);
  assert.equal(relayHosts(iceServers(true)).size, 1);
  assert.ok(urls(iceServers(true)).length < 5, 'browsers take longer from five helper servers on');
  assert.deepEqual(iceServers(false), [SPARE, ...PUBLIC_ICE_SERVERS]);
  assert.ok(!relayHosts(iceServers(false)).has([...relayHosts(iceServers(true))][0]));
  for (const yes of [true, false]) assert.ok(urls(iceServers(yes)).some((u) => u.startsWith('stun:')));
});

test('a half-filled relay is left out', () => {
  // Browsers refuse a relay without a user name and password, and every other server along with it.
  const login = { username: 'a', credential: 'b' };
  assert.equal(relayProblem({ urls: [], username: '', credential: '' }), 'empty');
  assert.match(relayProblem({ ...login, urls: ['turn:a.example:80'], username: '' }), /user name/);
  assert.match(relayProblem({ ...login, urls: ['turn:a.example:80'], credential: ' ' }), /password/);
  assert.match(relayProblem({ ...login, urls: ['stun:a.example:80'] }), /turn:/);
  assert.match(relayProblem({ ...login, urls: [] }), /addresses/);
  assert.equal(relayProblem({ ...login, urls: 'turns:a.example:443?transport=tcp' }), null);
  assert.equal(relayServer({ ...login, urls: ['turn:a.example:80'], credential: '' }), null);
  assert.deepEqual(iceServers(true, null), iceServers(false));
  assert.deepEqual(iceServers(false, null, null), PUBLIC_ICE_SERVERS);
});

test('the relay counts only once it has answered, and is asked again in the background', async (t) => {
  pretendTime(t);
  const s = setup();
  assert.equal(s.relay.answers(), false);
  await settle();
  assert.equal(s.relay.answers(), true);
  assert.equal(s.asked, 1);
  mock.timers.tick(ANSWER_LASTS_MS);
  assert.equal(s.relay.answers(), true, 'the old answer, while it is asked');
  assert.equal(s.asked, 2);
});

test('a relay that stops answering is left, without anybody waiting for it, and comes back by itself', async (t) => {
  pretendTime(t);
  const s = setup();
  await s.relay.ready();
  s.up = false;
  mock.timers.tick(FRESH_MS);
  await s.relay.ready(); // whoever joins wants to know it fresh
  assert.equal(s.relay.answers(), false);
  await s.relay.ready();
  s.relay.look();
  assert.equal(s.asked, 2);
  s.up = true;
  mock.timers.tick(NO_ANSWER_LASTS_MS);
  s.relay.look();
  await settle();
  assert.equal(s.relay.answers(), true);
});

test('hosting and joining wait a second and a half at most, and only once', async (t) => {
  pretendTime(t);
  let answer;
  const { relay } = setup({ ask: () => new Promise((r) => { answer = r; }) });
  let done = false;
  relay.ready().then(() => { done = true; });
  mock.timers.tick(RELAY_WAIT_MS - 1);
  await settle();
  assert.equal(done, false);
  mock.timers.tick(1);
  await settle();
  assert.equal(done, true);
  assert.equal(relay.answers(), false);
  done = false;
  relay.ready().then(() => { done = true; });
  mock.timers.tick(0);
  await settle();
  assert.equal(done, true, 'not a second time for the same question');
  answer(true);
  await settle();
  assert.equal(relay.answers(), true);
});

test('after a failed link the next tries take the spare relays; another network starts anew', async (t) => {
  pretendTime(t);
  const s = setup();
  await s.relay.ready();
  s.relay.linkFailed();
  await s.relay.ready();
  assert.equal(s.relay.answers(), false);
  mock.timers.tick(DOUBT_MS);
  s.relay.look();
  await settle();
  assert.equal(s.relay.answers(), true);

  const open = [];
  const { relay } = setup({ ask: () => new Promise((r) => { open.push(r); }) });
  relay.look();
  relay.networkChanged();
  open[0](true);
  await settle();
  assert.equal(relay.answers(), false, 'an answer from the network before does not count');
  open[1](true);
  await settle();
  assert.equal(relay.answers(), true);
});

test('nothing is asked offline or without a relay, and a check that fails counts as no answer', async () => {
  for (const over of [{ offline: () => true }, { ask: null }, { ask: () => Promise.reject(new Error('refused')) }]) {
    const s = setup(over);
    await s.relay.ready();
    assert.equal(s.relay.answers(), false);
    assert.equal(s.asked, 0);
  }
});

test('a link gets the list of the moment, also in a room that is open for days', async (t) => {
  let options;
  let link;
  globalThis.Peer = class {
    constructor(...a) { options = a.at(-1); }
    on(event, fn) { if (event === 'open') setImmediate(fn); }
    connect() { return link; }
    destroy() {}
  };
  t.after(() => { delete globalThis.Peer; relayCheck.last = null; });
  // (Node has no WebRTC, so the page's own check never says yes here: the answer is put in by hand.)
  const say = (yes) => { relayCheck.last = { yes, at: Date.now(), until: Date.now() + 1e9 }; };
  say(true);
  const room = await hostOnline('ABCDE', () => {}, { heartbeat: false });
  assert.deepEqual(options.config.iceServers, iceServers(true));
  say(false);
  assert.deepEqual(options.config.iceServers, iceServers(false));
  options.config.iceServers = []; // PeerJS writes the list back in Safari
  assert.deepEqual(options.config.iceServers, iceServers(false));
  room.close();

  // A join that found no way: only if the host answered does that say something about the relay.
  for (const answered of [false, true]) {
    say(true);
    link = { on() {}, close() {}, peerConnection: { remoteDescription: answered ? {} : null } };
    await assert.rejects(joinOnline('ABCDE', { timeoutMs: 30 }), { kind: answered ? 'no-route' : 'no-room' });
    assert.equal(relayCheck.answers(), !answered);
  }

  // Hosting and joining by code wait for a fresh answer; a hand-over, which joins by address, does not.
  let waited = 0;
  t.mock.method(relayCheck, 'ready', async () => { waited++; });
  link = { on() {}, close() {}, peerConnection: null };
  await assert.rejects(joinOnline('ABCDE', { timeoutMs: 30, addr: 'moonshot-v1-j-0011223344556677' }));
  assert.equal(waited, 0);
  await assert.rejects(joinOnline('ABCDE', { timeoutMs: 30 }));
  assert.equal(waited, 1);
});
