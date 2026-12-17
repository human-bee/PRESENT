import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { makeActivity } from '../shared/activity';
import { pollState, pollCommand } from '../shared/poll';
import { makeObject } from '../shared/room';
import { objectToShape } from '../shared/tldraw-adapter';
import { audienceSelection, AudienceTally } from '../src/activities/debate-audience';
import { scorecardSnapshot } from '../src/activities/debate-scorecard';

const motion = makeActivity('debate', 'operator', 'hearing', 'Should the bill require an independent audit?');
const point = { x: 0, y: 0 };
const initial = pollState('How should audits work?', ['Independent', 'Internal', 'Unsure']);
function ballot(id: string, state = initial) {
  return objectToShape({ ...makeObject('widget', 'operator', point, { state }), id });
}
function hearing(poll?: string) {
  const s = objectToShape({
    ...makeObject('widget', 'operator', point, { capability: 'activity-stage', activityId: motion.id }),
    id: motion.id,
  });
  if (poll) s.meta = { debateAudience: { poll, simulated: true, epoch: motion.epoch } };
  return s;
}

test('only an explicitly linked poll in this topic and page is counted', () => {
  const p1 = ballot('one'),
    p2 = ballot('two');
  const stage = hearing(p1.id);
  assert.equal(audienceSelection([hearing(), p1], motion)?.result, undefined);
  assert.equal(audienceSelection([stage, p1, p2], motion)?.result?.shapeId, p1.id);
  assert.equal(audienceSelection([stage, p2], motion)?.result, undefined);
  assert.equal(audienceSelection([stage, p1], { ...motion, epoch: motion.epoch + 1 })?.result, undefined);
  assert.equal(audienceSelection([stage, p1], { ...motion, id: 'other' }), undefined);
  assert.equal(audienceSelection([stage, p1, p2], motion)?.result?.total, 0);
  assert.deepEqual(audienceSelection([stage, p1, p2], motion)?.result?.shares, [0, 0, 0]);
});

test('changing a ballot updates the aggregate without exporting voter identities or changing judges', () => {
  const a = pollCommand(initial, { action: 'vote', choice: 'Independent' }, 'secret-id', 'Secret name');
  const b = pollCommand(a, { action: 'vote', choice: 'Internal' }, 'other-id');
  const c = pollCommand(b, { action: 'vote', choice: 'Internal' }, 'secret-id');
  const p = ballot('main', b),
    stage = hearing(p.id);
  const pair = audienceSelection([stage, p], motion)?.result;
  assert.deepEqual(pair?.shares, [50, 50, 0]);
  const updated = audienceSelection([stage, ballot('main', c)], motion)?.result;
  assert.deepEqual(updated?.counts, [0, 2, 0]);
  assert.deepEqual(updated?.shares, [0, 100, 0]);
  assert.equal(updated?.simulated, true);
  const scorecard = scorecardSnapshot(motion, updated);
  assert.deepEqual(scorecard.scores, scorecardSnapshot(motion).scores);
  assert.equal(scorecard.audiencePoll?.total, 2);
  assert.doesNotMatch(JSON.stringify(scorecard), /secret-id|Secret name|other-id|vote:/);
  const html = renderToStaticMarkup(createElement(AudienceTally, { result: updated }));
  assert.match(html, /Simulated audience/);
  assert.match(html, /100%/);
  assert.match(html, /Internal/);
  assert.match(html, /2 votes/);
});

test('the scorecard reports expiry and reopens from the original poll', () => {
  const p = ballot('one', { ...initial, endsAt: 100 });
  const s = hearing(p.id);
  const read = (t: number) => audienceSelection([s, p], motion, t);
  assert.equal(read(99)?.result?.closed, false);
  assert.equal(read(99)?.deadline, 100);
  assert.equal(read(100)?.result?.closed, true);
  assert.equal(read(100)?.deadline, undefined);
  const reopened = ballot(
    'one',
    pollCommand({ ...initial, endsAt: 100 }, { action: 'reopen' }, 'moderator', undefined, 120),
  );
  assert.equal(audienceSelection([s, reopened], motion, 121)?.result?.closed, false);
});

test('an eight-person split remains precise on the hearing and in the export', () => {
  let s = initial;
  for (const [index, vote] of [0, 0, 0, 0, 0, 1, 1, 2].entries()) {
    s = pollCommand(s, { action: 'vote', choice: initial.options[vote] }, 'viewer-' + index);
  }
  const p = ballot('ballot', s);
  const result = audienceSelection([hearing(p.id), p], motion)?.result;
  assert.deepEqual(scorecardSnapshot(motion, result).audiencePoll?.shares, [62.5, 25, 12.5]);
});
