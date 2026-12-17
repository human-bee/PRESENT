import assert from 'node:assert/strict';
import test from 'node:test';
import { applyActivityCommand, changeTopic } from '../server/activities/activity-mutations';
import { activityCommandSchema, activitySchema, makeActivity } from '../shared/activity';
import { journey, sourceFor, stageState } from '../src/activities/debate-instruments';

test('shared journey keeps independent edits, zero wait and topic boundaries', () => {
  const a = makeActivity('debate', 'm', 'a', 'How should we cross the river?');
  assert.deepEqual(journey(a), { walk: 4, ride: 2, wait: 3 });
  applyActivityCommand(a, { type: 'crossing', wait: 0 }, 'm', '1');
  applyActivityCommand(a, { type: 'crossing', walk: 9 }, 'j', '2');
  assert.deepEqual(activitySchema.parse(JSON.parse(JSON.stringify(a))).crossing, { walk: 9, ride: 2, wait: 0 });
  for (const invalid of [{ wait: 121 }, { ride: 0 }, { walk: -1 }, { wait: 0.6 }, {}]) {
    assert.equal(activityCommandSchema.safeParse({ type: 'crossing', ...invalid }).success, false);
  }
  assert.throws(() => applyActivityCommand(makeActivity('standup', 'm', 'b'), { type: 'crossing', wait: 6 }, 'm', '3'));
  changeTopic(a, 'Council voting district');
  assert.equal(journey(a), null);
});

test('claim correction invalidates the featured source without deleting the historical record', () => {
  const a = makeActivity('debate', 'm', 'a');
  const sideId = a.sides[0].id;
  applyActivityCommand(a, { type: 'claim', sideId, text: 'Four minutes', utteranceId: null }, 'm', 'one');
  const c = a.claims[0],
    claimId = c.id;
  applyActivityCommand(
    a,
    {
      type: 'claim-source',
      claimId,
      url: 'https://example.org/trip',
      quote: 'Four minutes by foot.',
    },
    'm',
    'two',
  );
  assert.equal(sourceFor(c)?.text, 'Four minutes by foot.');
  applyActivityCommand(
    a,
    {
      type: 'correct',
      claimId,
      text: 'Six minutes',
      sideId,
      reason: 'Includes waiting',
    },
    'm',
    'three',
  );
  applyActivityCommand(a, { type: 'review', claimId, review: 'disputed', reason: 'Check timetable' }, 'j', 'four');
  applyActivityCommand(a, { type: 'score', sideId, value: 7 }, 'j', 'five');
  assert.equal(sourceFor(c), null);
  assert.equal(c.manualSources?.length, 1);
  assert.equal(stageState(a, 'a')['data-for-score'], 7);
  assert.equal(stageState(a, 'a')['data-disputed'], 1);
});
import { hearingRounds } from '../src/activities/debate-rounds';
test('consecutive rebuttals pair, unassigned statements remain neutral and topic changes clear the ledger', () => {
  const a = makeActivity('debate', 'm', 'a');
  const add = (sideId: string | null, text: string) =>
    applyActivityCommand(a, { type: 'claim', sideId, text, utteranceId: null }, 'm', text);
  add(a.sides[0].id, 'One');
  add(a.sides[1].id, 'Two');
  add(null, 'Unclear');
  add(a.sides[1].id, 'Three');
  add(a.sides[1].id, 'Four');
  assert.deepEqual(
    hearingRounds(a).rounds.map((r) => r.entries.map((e) => e.side)),
    [[0, 1], [-1], [1], [1]],
  );
  changeTopic(a, 'Budget');
  assert.equal(hearingRounds(a).rounds.length, 0);
});
