import test from 'node:test';
import assert from 'node:assert/strict';
import { intended, summarize } from './grade.mjs';

const base = { id: 'shape:original', count: 1, objects: 1 };
const timer = {
  ...base,
  agenda: [
    { label: 'Introductions', seconds: 180 },
    { label: 'Wrap-up', seconds: 120 },
  ],
  durationMs: 300000,
  remainingMs: 300000,
  endsAt: null,
};
const poll = {
  ...base,
  question: 'Which crossing should we pilot?',
  options: ['Pedestrian bridge', 'Electric ferry', 'Bicycle bridge'],
  votes: { 'vote:riley': 2 },
  closed: false,
};
const debate = { ...base, scores: [0, 1], topic: 'Crossing', claims: [] };
const exercise = (tool, initial, states) => {
  let previous = initial;
  for (const [idx, p] of states.entries()) {
    const s = { ...previous, ...p };
    assert.equal(intended(tool, idx + 1, previous, s, initial), true, 'valid ' + (idx + 1));
    assert.equal(
      intended(tool, idx + 1, previous, { ...s, id: 'copy' }, initial),
      false,
      'duplicate ' + (idx + 1),
    );
    assert.equal(
      intended(tool, idx + 1, previous, { ...s, objects: 2 }, initial),
      false,
      'unexpected new object ' + (idx + 1),
    );
    assert.equal(intended(tool, idx + 1, previous, previous, initial), idx === 7, 'no-op ' + (idx + 1));
    previous = s;
  }
};
test('timer duration, phase, pause and reset in order', () => {
  const grow = (secs, remainingMs = secs * 1000) => ({
    agenda: [{ label: 'Introductions', seconds: secs - 120 }, timer.agenda[1]],
    durationMs: secs * 1000,
    remainingMs,
  });
  exercise('timer', timer, [
    { endsAt: 993850 },
    { endsAt: null, remainingMs: 285100 },
    grow(285, 270100),
    grow(315, 300100),
    { endsAt: 994500 },
    { endsAt: 813500, remainingMs: 120000 },
    { endsAt: null, remainingMs: 315000 },
    {},
    grow(375),
  ]);
});
test('poll retains the other participant’s vote', () => {
  const ballot = (n) => ({ votes: { ...poll.votes, 'vote:morgan': n } });
  exercise('poll', poll, [
    { question: 'Which crossing should we fund?' },
    ballot(1),
    ballot(0),
    { closed: true },
    { closed: false },
    { votes: poll.votes },
    ballot(2),
    {},
    { closed: true },
  ]);
  assert.equal(intended('poll', 2, poll, { ...poll, votes: { 'vote:riley': 1 } }, poll), false);
});
test('debate correction preserves claim identity and side', () => {
  const a = { id: 'one', version: 1, side: 0, text: 'Two minute ride', review: 'open' };
  const b = { id: 'two', version: 1, side: 1, text: '10 minute wait', review: 'open' };
  const corrected = { ...a, version: 2, text: '2 minutes on board excluding the wait' };
  exercise('debate', debate, [
    { claims: [a] },
    { claims: [a, b] },
    { claims: [corrected, b] },
    { scores: [6, 1] },
    { scores: [6, 5] },
    { claims: [corrected, { ...b, review: 'disputed' }] },
    { scores: [6, 7] },
    {},
    { scores: [4, 7] },
  ]);
  assert.equal(
    intended(
      'debate',
      3,
      { ...debate, claims: [a, b] },
      { ...debate, claims: [{ ...corrected, id: 'new' }, b] },
      debate,
    ),
    false,
  );
});
test('correct outcome requires frame on both clients and exactly one change', () => {
  const run = { tool: 'timer', initial: timer };
  const row = {
    begin: 100,
    end: 800,
    n: 1,
    lastAudible: 240,
    before: timer,
    after: { ...timer, endsAt: 300900 },
  };
  row.peer = row.after;
  const frame = { at: 630, what: 'frame', state: row.after };
  const change = { at: 560, what: 'store', state: row.after };
  const result = summarize(run, row, [[change, frame], [frame]]);
  assert.equal(result.passed, true);
  assert.equal(result.ms.frame, 390);
  assert.equal(result.ms.firstCaption, null);
  assert.equal(summarize(run, row, [[change, frame], []]).passed, false);
  assert.equal(summarize(run, row, [[change, change, frame], [frame]]).passed, false);
});
test('an unheard negative control does not pass silently', () => {
  const run = { tool: 'timer', initial: timer };
  const row = { begin: 100, end: 800, n: 8, lastAudible: 240, before: timer, after: timer, peer: timer };
  assert.equal(summarize(run, row, [[], []]).passed, false);
  assert.equal(summarize(run, row, [[{ at: 240, what: 'caption', part: 'Leave it.' }], []]).passed, true);
});
