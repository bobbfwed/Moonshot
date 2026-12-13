// Tests for the decisions about who hosts a room when its host goes (src/net/succession.js, 0.0.08):
// whether the heir takes over after checking the host's address, which addresses a guest may try,
// what an attempt's result means, when an heir still looking may take over, the host left alone,
// and the addresses Rejoin tries. Each branch on its own. Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { afterProbe, AFTER_PROBE, addressesToTry, attemptOutcome, heirMayTakeOver, lonelyChoice, rejoinAddresses, keepLastRoom } from '../src/net/succession.js';
import { answerKnock, proofIsRight, macOf, randomHex, GID_RE, KEY_RE, NONCE_RE } from '../src/net/knock.js';

const HOST = 'moonshot-v1-ABCDE', ANN = 'moonshot-v1-j-ann0', BOB = 'moonshot-v1-j-bob0';

test('the heir takes over only when nobody is registered at the host\'s address', () => {
  assert.equal(afterProbe('no-room'), AFTER_PROBE.TAKE_OVER);
  assert.equal(afterProbe('not-room'), AFTER_PROBE.TAKE_OVER, 'someone answers there but cannot prove he is the room: nobody of his is there');
  assert.equal(afterProbe('welcome'), AFTER_PROBE.GUEST, 'let in (after a right proof): his own link was what dropped');
  // The old host may be alive: no take-over, he keeps looking as a guest.
  for (const r of ['no-route', 'timeout', 'broker-unreachable', 'full', 'version', 'kicked', 'other', 'quiet', 'not-host', 'closed', '', undefined]) {
    assert.equal(afterProbe(r), AFTER_PROBE.LOOK, String(r));
  }
});

test('a guest who lost his host tries the announced next address, then the host\'s: never anything else', () => {
  assert.deepEqual(addressesToTry({ hostAddr: HOST, nextAddr: ANN, myAddr: BOB }), [ANN, HOST]);
  assert.deepEqual(addressesToTry({ hostAddr: HOST, nextAddr: '', myAddr: BOB }), [HOST], 'no heir announced');
  assert.deepEqual(addressesToTry({ hostAddr: HOST, nextAddr: ANN, myAddr: ANN }), [HOST], 'not his own (he is the heir)');
  assert.deepEqual(addressesToTry({ hostAddr: ANN, nextAddr: ANN, myAddr: BOB }), [ANN], 'each once');
  assert.deepEqual(addressesToTry({ hostAddr: HOST, nextAddr: 'moonshot-v1-ABCDE-g1 ; evil', myAddr: BOB }), [HOST], 'only well-formed');
  assert.deepEqual(addressesToTry({ hostAddr: '', nextAddr: '', myAddr: BOB }), []);
  assert.deepEqual(addressesToTry(), []);
});

test('what one attempt means: in, refused for good, or try again', () => {
  assert.equal(attemptOutcome('welcome'), 'ok');
  for (const r of ['full', 'version', 'kicked']) assert.equal(attemptOutcome(r), 'fail', r);
  // "Not hosting yet" is not a host: try again (elsewhere, or later).
  for (const r of ['not-host', 'not-room', 'no-room', 'no-route', 'timeout', 'quiet', 'closed', 'broker-unreachable', 'other']) assert.equal(attemptOutcome(r), 'retry', r);
});

test('an heir still looking takes over only with his checkpoint, as the heir, when the host\'s address reports nobody there', () => {
  assert.equal(heirMayTakeOver({ hasCheckpoint: true, isHeir: true, hostResult: 'no-room' }), true);
  assert.equal(heirMayTakeOver({ hasCheckpoint: true, isHeir: true, hostResult: 'not-room' }), true, 'a stranger at the host\'s address');
  assert.equal(heirMayTakeOver({ hasCheckpoint: false, isHeir: true, hostResult: 'no-room' }), false);
  assert.equal(heirMayTakeOver({ hasCheckpoint: true, isHeir: false, hostResult: 'no-room' }), false);
  for (const r of ['no-route', 'timeout', 'quiet', 'not-host', 'welcome', 'other']) assert.equal(heirMayTakeOver({ hasCheckpoint: true, isHeir: true, hostResult: r }), false, r);
  assert.equal(heirMayTakeOver(), false);
});

test('a host left alone follows only his own announced heir, and only when that heir answers as a host', () => {
  assert.equal(lonelyChoice({ announced: ANN, looked: ANN, result: 'welcome' }), 'move');
  assert.equal(lonelyChoice({ announced: ANN, looked: ANN, result: 'not-host' }), 'stay', 'the heir has not taken over');
  assert.equal(lonelyChoice({ announced: ANN, looked: ANN, result: 'no-room' }), 'stay');
  assert.equal(lonelyChoice({ announced: ANN, looked: BOB, result: 'welcome' }), 'stay', 'never an address he did not announce');
  assert.equal(lonelyChoice({ announced: '', looked: '', result: 'welcome' }), 'stay');
  assert.equal(lonelyChoice({ announced: 'nonsense', looked: 'nonsense', result: 'welcome' }), 'stay');
});

test('Rejoin tries the last announced host and next addresses, then the room\'s code', () => {
  assert.deepEqual(rejoinAddresses({ publicAddr: HOST, host: ANN, next: BOB }), [ANN, BOB, HOST]);
  assert.deepEqual(rejoinAddresses({ publicAddr: HOST, host: HOST, next: ANN }), [HOST, ANN]);
  assert.deepEqual(rejoinAddresses({ publicAddr: HOST }), [HOST]);
  assert.deepEqual(rejoinAddresses({ publicAddr: HOST, host: '<script>', next: 7 }), [HOST]);
});

test('the knock: a proof only from a host that knows the key and holds the address dialled; checked by the knocker', () => {
  const gid = randomHex(8), key = randomHex(16), nonce = randomHex(16);
  assert.match(gid, GID_RE); assert.match(key, KEY_RE); assert.match(nonce, NONCE_RE);
  assert.notEqual(randomHex(16), randomHex(16));
  const keys = new Map([[gid, { key }]]);
  const knock = { t: 'knock', gid, nonce, addr: HOST };
  const answer = answerKnock({ knock, keys, addresses: [HOST, ANN] });
  assert.equal(answer.t, 'proof');
  assert.equal(proofIsRight({ key, nonce, addr: HOST, mac: answer.mac }), true);
  // The proof binds the key, the nonce and the address: change any and it is wrong.
  assert.equal(proofIsRight({ key: randomHex(16), nonce, addr: HOST, mac: answer.mac }), false, 'another key');
  assert.equal(proofIsRight({ key, nonce: randomHex(16), addr: HOST, mac: answer.mac }), false, 'another nonce (a replay)');
  assert.equal(proofIsRight({ key, nonce, addr: BOB, mac: answer.mac }), false, 'another address (passed on by a page in the middle)');
  assert.equal(proofIsRight({ key, nonce, addr: HOST, mac: 'nope' }), false);
  assert.equal(proofIsRight({ key: '', nonce, addr: HOST, mac: macOf('', nonce, HOST) }), false, 'no key, no proof');
  // Not the room: an unknown gid, or an address this host does not hold now.
  assert.deepEqual(answerKnock({ knock: { ...knock, gid: randomHex(8) }, keys, addresses: [HOST] }), { t: 'not-room' });
  assert.deepEqual(answerKnock({ knock: { ...knock, addr: BOB }, keys, addresses: [HOST] }), { t: 'not-room' });
  assert.deepEqual(answerKnock({ knock, keys, addresses: [] }), { t: 'not-room' });
  assert.deepEqual(answerKnock({ knock: null, keys, addresses: [HOST] }), { t: 'not-room' });
});

test('the last-room record (Rejoin) survives Leave, but not a room that is over for this player (0.0.10)', () => {
  assert.equal(keepLastRoom({ reason: 'leave', isHost: false }), true, 'a guest pressing Leave');
  assert.equal(keepLastRoom({ reason: 'leave', isHost: true, handedOver: true }), true, 'a host whose heir took the room');
  assert.equal(keepLastRoom({ reason: 'leave', isHost: true, handedOver: false }), false, 'a host leaving a room with nobody else: it closes');
  assert.equal(keepLastRoom({ reason: 'kicked', isHost: false }), false, 'removed by the host');
  assert.equal(keepLastRoom({ reason: 'closed', isHost: false }), false, 'the room closed');
  assert.equal(keepLastRoom({ reason: 'lost', isHost: false }), false, 'the room could not be found again');
  assert.equal(keepLastRoom({ reason: 'no-room', isHost: false }), false, 'Rejoin found no such room');
  assert.equal(keepLastRoom({ reason: 'kicked', isHost: true, handedOver: true }), false, 'only Leave keeps it');
  assert.equal(keepLastRoom({}), false);
  assert.equal(keepLastRoom(), false);
});
