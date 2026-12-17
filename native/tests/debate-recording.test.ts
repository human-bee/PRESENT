import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyActivityCommand, changeTopic } from '../server/activities/activity-mutations';
import { makeActivity } from '../shared/activity';
import { recordingTime, recordingCues, LocalRecording } from '../src/activities/debate-recording';

test('local audio control starts detached and does not alter or export room data', () => {
  const activity = makeActivity('debate', 'sam', 'd1');
  const original = structuredClone(activity);
  const markup = renderToStaticMarkup(createElement(LocalRecording, { activity }));
  assert.match(markup, /Local recording/);
  assert.match(markup, /Only here/);
  assert.match(markup, /accept="audio\/\*"/);
  assert.doesNotMatch(markup, /src=|autoplay|blob:/i);
  assert.deepEqual(activity, original);
});

test('cue identity survives a correction and respects debate boundaries', () => {
  const activity = makeActivity('debate', 'sam', 'd1');
  applyActivityCommand(activity, { type: 'say', text: 'Four minutes' }, 'sam', 'one');
  const utteranceId = activity.utterances[0].id;
  applyActivityCommand(activity, { type: 'claim', text: 'Four minutes', sideId: null, utteranceId }, 'sam', 'two');
  const claimId = activity.claims[0].id;
  const before = recordingCues(activity);
  assert.deepEqual(
    before.map((x) => x.id),
    [claimId, utteranceId],
  );
  applyActivityCommand(
    activity,
    { type: 'correct', text: 'Five minutes', claimId, sideId: null, reason: 'Delay' },
    'sam',
    'three',
  );
  const after = recordingCues(activity);
  assert.equal(after[0].id, before[0].id);
  assert.notEqual(after[0].label, before[0].label);
  assert.match(after[1].label, /Four minutes/);
  changeTopic(activity, 'Housing options');
  assert.deepEqual(recordingCues(activity), []);
});

test('time display handles the first frame and long recordings', () => {
  assert.equal(recordingTime(0), '0:00');
  assert.equal(recordingTime(3605.4), '60:05');
  assert.equal(recordingTime(Infinity), '–:––');
});
