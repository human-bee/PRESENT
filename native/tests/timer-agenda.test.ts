import assert from 'node:assert/strict';
import test from 'node:test';
import { changeTimer, editTimer, readTimer, timerStatus } from '../shared/timer';

const rows = [
  { label: 'Opening', speaker: 'Riley', seconds: 60 },
  { label: 'Review', speaker: 'Morgan', seconds: 90 },
  { label: 'Close', seconds: 60 },
];
const initial = editTimer(readTimer({}), { command: 'agenda', agenda: rows }, 100);
const started = changeTimer(initial, 'start', 1000);

test('late listeners agree on phase boundaries without a client tick event', () => {
  assert.equal(timerStatus(started, 60_999).phase?.speaker, 'Riley');
  assert.equal(timerStatus(started, 61_000).phase?.speaker, 'Morgan');
  assert.equal(timerStatus(started, 61_000).next?.label, 'Close');
  assert.equal(timerStatus(started, 151_001).phase?.remainingMs, 59_999);
  assert.equal(timerStatus(started, 211_000).phase, undefined);
  assert.equal(timerStatus(changeTimer(started, 'pause', 81_000), 900_000).phase?.remainingMs, 70_000);
});
test('a transfer moves a boundary without changing the remaining time or deadline', () => {
  const shifted = editTimer(started, { command: 'transfer', seconds: 30 }, 11_000);
  assert.equal(shifted.endsAt, started.endsAt);
  assert.equal(timerStatus(shifted, 11_000).phase?.remainingMs, 80_000);
  assert.equal(shifted.agenda?.[1].seconds, 60);
  assert.equal(rows[1].seconds, 90);
  const jump = editTimer(shifted, { command: 'next' }, 11_000);
  assert.equal(jump.endsAt, 131_000);
  assert.equal(timerStatus(jump, 11_000).phase?.label, 'Review');
  assert.equal(timerStatus(changeTimer(jump, 'reset', 20_000), 99_999).phase?.label, 'Opening');
});
test('set, extend and shorten adjust the active phase without resetting the rest', () => {
  const revised = editTimer(started, { command: 'set', seconds: 45 }, 81_000);
  assert.equal(revised.endsAt, 186_000);
  assert.equal(revised.durationMs, 165_000);
  assert.equal(timerStatus(revised, 81_000).phase?.remainingMs, 45_000);
  const longer = editTimer(revised, { command: 'extend', seconds: 10 }, 86_000);
  assert.equal(longer.endsAt, 196_000);
  const shorter = editTimer(changeTimer(longer, 'pause', 86_000), { command: 'shorten', seconds: 10 }, 91_000);
  assert.equal(shorter.endsAt, null);
  assert.equal(timerStatus(shorter, 99_000).phase?.remainingMs, 40_000);
  const plain = editTimer(readTimer({}), { command: 'set', seconds: 20 }, 0);
  assert.deepEqual(plain, { durationMs: 20000, remainingMs: 20000, endsAt: null });
});
test('reject malformed agenda, impossible transfers and implausible durations', () => {
  assert.equal(readTimer({ durationMs: 10_000, agenda: rows }).agenda, undefined);
  assert.throws(() => editTimer(started, { command: 'agenda', agenda: [{ label: '', seconds: 0 }] }, 1000));
  assert.throws(() => editTimer(started, { command: 'next' }, 151_000));
  assert.throws(() => editTimer(started, { command: 'transfer', seconds: 90 }, 1000));
  assert.throws(() => editTimer(started, { command: 'extend', seconds: 86_400 }, 1000));
  assert.throws(() => editTimer(started, { command: 'shorten', seconds: 10 }, 51_000));
});
