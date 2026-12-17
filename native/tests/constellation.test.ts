import assert from 'node:assert/strict';
import test from 'node:test';
import { makeActivity, makeClaim } from '../shared/activity';
import { family, freshFamily, layout, slot } from '../shared/constellation';
import { pollCommand, pollState } from '../shared/poll';
import { makeObject } from '../shared/room';
import { objectToShape } from '../shared/tldraw-adapter';
import { presentSchema, type PresentWidgetShape as Widget } from '../shared/tldraw-schema';
import { audienceSelection, audienceSupport } from '../src/activities/debate-audience';
import { scorecardSnapshot } from '../src/activities/debate-scorecard';

function piece(id: string, data: Record<string, unknown>, kind: 'widget' | 'timer' = 'widget') {
  const s = objectToShape({ ...makeObject(kind, 'host', { x: -80, y: 64 }, data), id });
  assert.equal(s.type, 'present-widget');
  return s;
}

function scene() {
  const a = makeActivity('debate', 'host', 'hearing', 'Should the last train run later?');
  const stage = piece(a.id, { capability: 'activity-stage', activityId: a.id });
  const timer = piece('clock', { durationMs: 300000, remainingMs: 75000, endsAt: null }, 'timer');
  const poll = piece('ballot', { state: pollState(a.topic, ['Extend hours', 'Keep hours', 'Undecided']) });
  stage.meta.debateAudience = { poll: poll.id, epoch: a.epoch, simulated: true };
  const items = [stage, timer, poll];
  a.questions = [{ id: 'q', text: 'What changes?', epoch: a.epoch, utteranceId: 'line', at: 1 }];
  for (const [i, text] of ['Later connections', 'Staffing costs', 'Less traffic', 'Open point'].entries()) {
    const claim = makeClaim(`argument-${i}`, {
      text,
      sideId: i === 3 ? null : a.sides[i % 2].id,
      origin: 'participant',
      utteranceId: null,
      speakerId: 'author',
    });
    claim.questionId = 'q';
    a.claims.push(claim);
  }
  // Model the partial props/meta merge used by the editor, then validate native records.
  function arrange(intent?: Parameters<typeof layout>[3]) {
    const plan = layout(items, stage, a, intent);
    items.push(...plan.creates);
    for (const u of plan.updates) {
      const s = items.find((it) => it.id === u.id);
      assert.ok(s);
      s.x = u.x ?? s.x;
      s.y = u.y ?? s.y;
      Object.assign(s.props, u.props);
      Object.assign(s.meta, u.meta);
    }
    for (const s of items) presentSchema.types.shape.validate(s);
    return plan;
  }
  const activate = () => arrange({ activate: freshFamily(items, stage, a) });
  return { a, stage, timer, poll, items, arrange, activate };
}

const box = (s: Widget) => [s.x, s.y, s.props.w, s.props.h];
const empty = { creates: [], updates: [] };

test('each argument and host question gets one native reference, with repeat layouts becoming no-ops', () => {
  const { a, items, stage, activate, arrange } = scene();
  const brief = piece('diagram', {
    capability: 'debate-research',
    state: { activityId: a.id, claimId: a.claims[0].id },
  });
  const clip = piece('source', {
    capability: 'debate-source',
    briefId: brief.id,
    order: 1,
    source: { url: 'https://example.org/rail' },
  });
  const unrelated = piece('other', { capability: 'debate-source', briefId: 'shape:other', order: 1 });
  items.push(brief, clip, unrelated);
  assert.deepEqual(arrange(), empty);
  const plan = activate();
  assert.deepEqual(plan.creates.map((s) => slot(s)?.key).sort(), [...a.claims.map((c) => c.id), 'q'].sort());
  assert.equal(new Set(items.map((s) => s.id)).size, items.length);
  assert.equal(slot(brief)?.kind, 'diagram');
  assert.equal(slot(clip)?.kind, 'source');
  assert.equal(slot(unrelated), undefined);
  assert.equal(family(stage)?.activity, a.id);
  assert.deepEqual(arrange(), empty);
  for (const s of [brief, clip, ...plan.creates]) {
    arrange({ focus: s.id });
    assert.equal(slot(s)?.mode, 'full');
    assert.deepEqual(arrange(), empty);
  }
});

test('manual moves and resizes survive focus changes, a new argument and a return to the overview', () => {
  const { a, items, stage, timer, activate, arrange } = scene();
  const claim = activate().creates[0];
  claim.x -= 780;
  claim.y += 42;
  claim.props.w += 68;
  claim.props.h += 40;
  const moved = box(claim);
  const originalClock = box(timer);
  const before = structuredClone(timer.props.data);
  arrange({ focus: claim.id });
  assert.equal(slot(claim)?.manual, true);
  assert.equal(slot(claim)?.mode, 'full');
  assert.equal(slot(timer)?.mode, 'mini');
  a.claims.push({ ...a.claims[0], id: 'new-argument', text: 'Weekend ridership' });
  assert.equal(arrange().creates.length, 1);
  assert.equal(family(stage)?.focus, claim.id);
  arrange({ focus: timer.id });
  assert.equal(slot(timer)?.mode, 'full');
  assert.equal(slot(claim)?.mode, 'mini');
  arrange({ focus: '' });
  assert.deepEqual(box(claim), moved);
  assert.deepEqual(box(timer), originalClock);
  assert.deepEqual(timer.props.data, before);
  assert.deepEqual(
    items.filter((s) => s.props.kind === 'timer').map((s) => s.id),
    ['shape:clock'],
  );
  assert.deepEqual(arrange(), empty);
});

test('clock compact mode persists across a focus cycle without selecting an additional timer', () => {
  const { a, stage, timer, items, poll, activate, arrange } = scene();
  const other = piece('second-clock', {}, 'timer');
  items.push(other);
  assert.equal(freshFamily(items, stage, a).timer, '');
  other.parentId = 'page:elsewhere' as Widget['parentId'];
  activate();
  other.parentId = stage.parentId;
  arrange({ toggle: timer.id });
  const compact = box(timer);
  assert.equal(slot(timer)?.mode, 'mini');
  arrange({ focus: poll.id });
  arrange({ focus: '' });
  assert.deepEqual(box(timer), compact);
  assert.equal(family(stage)?.timer, timer.id);
  assert.equal(slot(other), undefined);
  arrange({ toggle: timer.id });
  assert.equal(slot(timer)?.mode, 'normal');
});

test('ordinary updates respect deleted shapes and Gather restores the same identity', () => {
  const { items, stage, activate, arrange } = scene();
  const removed = activate().creates[0];
  items.splice(items.indexOf(removed), 1);
  assert.equal(arrange().creates.length, 0);
  stage.isLocked = true;
  assert.deepEqual(arrange({ reset: true }), empty);
  stage.isLocked = false;
  assert.deepEqual(
    arrange({ reset: true }).creates.map((s) => s.id),
    [removed.id],
  );
  assert.deepEqual(arrange(), empty);
});

test('linked votes update every argument on that side, count undecided and leave judge points intact', () => {
  const { a, items, poll, activate, arrange } = scene();
  a.sides[0].manualScore = 8;
  a.sides[1].manualScore = 9;
  const judges = scorecardSnapshot(a).scores;
  activate();
  let state = pollState(a.topic, ['Extend hours', 'Keep hours', 'Undecided']);
  const read = () => audienceSelection(items, a)?.result;
  function wave(indices: number[]) {
    indices.forEach((i, voter) => {
      state = pollCommand(state, { action: 'vote', choice: state.options[i] }, `private-${voter}`);
    });
    poll.props.data.state = state;
    assert.deepEqual(arrange(), empty);
    return read();
  }
  assert.deepEqual(read()?.sideOptions, ['Extend hours', 'Keep hours']);
  assert.deepEqual(wave([0, 1, 2, 2])?.shares, [25, 25, 50]);
  assert.deepEqual(wave([0, 1, 2, 2, 0, 1, 0])?.counts, [3, 2, 2]);
  const result = wave([0, 1, 0, 2, 0, 1, 0, 0]);
  assert.deepEqual(result?.counts, [5, 2, 1]);
  const yes = { percent: 62.5, votes: 5, total: 8, simulated: true };
  const no = { percent: 25, votes: 2, total: 8, simulated: true };
  assert.deepEqual(audienceSupport(a, a.sides[0].id, result), yes);
  assert.deepEqual(audienceSupport(a, a.sides[1].id, result), no);
  assert.equal(audienceSupport(a, null, result), undefined);
  const card = scorecardSnapshot(a, result);
  assert.deepEqual(
    card.sideSupportByClaim?.map((c) => c.sideSupport),
    [yes, no, yes, null],
  );
  assert.deepEqual(card.scores, judges);
  assert.doesNotMatch(JSON.stringify(card), /private-|vote:/);
  poll.props.data.state = pollCommand(
    state,
    { action: 'edit', options: ['Undecided', 'Keep hours', 'Extend hours'] },
    'host',
  );
  assert.deepEqual(read()?.counts, [1, 2, 5]);
  assert.deepEqual(scorecardSnapshot(a, read()).sideSupportByClaim, card.sideSupportByClaim);
});

test('unlinked, replaced or previous-topic ballots cannot transfer support to another motion', () => {
  const { a, stage, items, activate } = scene();
  const current = () => audienceSelection(items, a)?.result;
  assert.equal(audienceSupport(a, a.sides[0].id, current()), undefined);
  activate();
  assert.ok(audienceSupport(a, a.sides[0].id, current()));
  const replacement = piece('replacement', { state: pollState() });
  items.push(replacement);
  stage.meta.debateAudience = { poll: replacement.id, epoch: a.epoch, simulated: false };
  assert.equal(audienceSupport(a, a.sides[0].id, current()), undefined);
  a.epoch++;
  assert.equal(current(), undefined);
  assert.deepEqual(scorecardSnapshot(a, current()).claims, []);
});
