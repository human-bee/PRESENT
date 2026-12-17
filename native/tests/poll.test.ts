import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomStore } from '../server/room-store';
import { pollState, pollCommand, isPollState, pollSummary, CROSSING_POLL } from '../shared/poll';
import { createStarter } from '../src/widgets/presets';

const ballot = () => pollState(CROSSING_POLL.question, CROSSING_POLL.options);

test('Poll supports human and agent changes without double counting or guessing', () => {
  const s = ballot();
  const first = pollCommand(s, { action: 'vote', choice: 'the ferry' }, 'alice', 'Alice');
  assert.equal(first['vote:alice'], 1);
  const both = pollCommand(first, { action: 'vote', choice: '1' }, 'bob', 'Bob');
  const next = pollCommand(both, { action: 'vote', choice: 'bicycle' }, 'alice', 'Alice');
  assert.deepEqual(pollSummary(next), { ...CROSSING_POLL, total: 2, counts: [1, 0, 1], closed: false });
  const last = pollCommand(next, { action: 'retract' }, 'alice');
  assert.equal(pollSummary(last).total, 1);
  assert.ok(!('voter:alice' in last));
  assert.throws(() => pollCommand(last, { action: 'vote', choice: 'bridge' }, 'alice'), /Specify one/);
  assert.throws(() => pollCommand(last, { action: 'vote', choice: 'plane' }, 'alice'), /Specify one/);
  assert.throws(() => pollCommand(last, { action: 'vote', choice: '1' }, ''), /Identify/);
  assert.equal(pollSummary(s).total, 0);
});

test('Poll labels remain attached to votes through edits and reordering', () => {
  const s = pollCommand(ballot(), { action: 'vote', choice: 'ferry' }, 'alice');
  const next = pollCommand(
    s,
    { action: 'edit', options: ['Electric ferry', 'Bike tunnel'], question: 'Try which route?' },
    'bob',
  );
  assert.deepEqual(pollSummary(next).counts, [1, 0]);
  assert.equal(pollSummary(next).question, 'Try which route?');
  assert.throws(() => pollCommand(next, { action: 'edit', options: ['Bus', 'Walk'] }, 'bob'), /voted choice/);
  assert.throws(() => pollState('Question', ['Bus', ' bus ']), /different/);
  assert.throws(() => pollState('Question', ['Bus']), /2 to 6/);
  assert.throws(
    () => pollState('Question', ['Bus', 'Walk', 'Cycle', 'Run', 'Skate', 'Fly', 'Swim']),
    /2 to 6/,
  );
  assert.equal(isPollState({ poll: true, options: null }), false);
});

test('Poll enforces deadlines, close and reset without relying on an active browser', () => {
  const timed = pollCommand(ballot(), { action: 'edit', minutes: 1 }, 'm', undefined, 1000);
  const s = pollCommand(timed, { action: 'vote', choice: 'ferry' }, 'a', 'A', 60999);
  assert.equal(pollSummary(s, 61000).closed, true);
  assert.throws(() => pollCommand(s, { action: 'vote', choice: '1' }, 'a', 'A', 61000), /closed/);
  const reopened = pollCommand(s, { action: 'reopen' }, 'm');
  assert.equal(pollSummary(reopened).total, 1);
  assert.equal(pollSummary(reopened).closed, false);
  const closed = pollCommand(reopened, { action: 'close' }, 'm');
  assert.throws(() => pollCommand(closed, { action: 'retract' }, 'a'), /closed/);
  const fresh = pollCommand(closed, { action: 'reset' }, 'm');
  assert.deepEqual(pollSummary(fresh), { ...CROSSING_POLL, total: 0, counts: [0, 0, 0], closed: false });
});

test('Room transaction merges concurrent votes and refuses stale definitions and forged vote patches', () => {
  const directory = mkdtempSync(join(tmpdir(), 'present-vote-'));
  const store = new RoomStore({ directory, debounceMs: 100_000 });
  try {
    const room = 'd'.repeat(32),
      object = createStarter('poll', 'lea', { x: 0, y: 0 });
    store.applyOperation(room, { type: 'put', object }, 'lea');
    const send = (actor: string, state: unknown) =>
      store.applyOperation(room, { type: 'patch', id: object.id, patch: { data: { state } } }, actor);
    const vote = (choice: string) => ({ pollIntent: { action: 'vote', choice }, version: 0 });
    send('lea', vote('1'));
    send('jo', vote('2'));
    send('lea', vote('3'));
    const read = () => store.getRoom(room).objects[0].data.state as Record<string, unknown>;
    assert.deepEqual(pollSummary(read()).counts, [0, 1, 1]);
    assert.throws(() => send('jo', { 'vote:lea': 1 }), /poll action/);
    assert.throws(
      () => store.applyOperation(room, { type: 'increment', key: 'vote:lea', by: -1, id: object.id }, 'jo'),
      /poll controls/,
    );
    send('jo', { pollIntent: { action: 'close' }, version: 0 });
    assert.throws(() => send('lea', vote('1')), /changed/);
    assert.throws(() => send('lea', { ...vote('1'), version: 1 }), /closed/);
    assert.deepEqual(pollSummary(read()).counts, [0, 1, 1]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
