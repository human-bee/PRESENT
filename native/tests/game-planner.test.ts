import test from 'node:test';
import assert from 'node:assert/strict';
import { PageRecordType, type TLRecord } from '@tldraw/tlschema';
import { getIndexAbove } from '@tldraw/utils';
import { collection, overlaps, type Part } from '../shared/assembly';
import { presentSchema } from '../shared/tldraw-schema';
import { project, changeSet } from '../server/activities/assembly';
type Batch = Parameters<typeof project>[1];
type Change = Batch['changes'][number];
function edit(kind: Change['kind'], key: string, update: Partial<Change> = {}): Change {
  return {
    key,
    kind,
    title: key,
    state: '',
    label: '',
    symbol: '',
    links: [],
    owner: '',
    body: '',
    health: null,
    maxHealth: null,
    tint: null,
    sides: 0,
    done: null,
    ...update,
  };
}
function room() {
  const records: TLRecord[] = [PageRecordType.create({ name: 'Table', index: getIndexAbove() })];
  const pieces = () => collection(records);
  const snapshot = () => pieces().map((p) => p.part);
  const find = (key: string, scene: Part['scene'] = 'game') => {
    const o = pieces().find((p) => p.part.key === key && p.part.scene === scene);
    assert.ok(o, key);
    return o;
  };
  let index = 0;
  function apply(changes: Change[], opts: Partial<Batch> = {}, seen = snapshot()) {
    const entry = { id: 'turn-' + ++index, role: 'user', text: 'Test' };
    const result = project(
      records,
      { scene: 'game', intent: 'apply', changes, here: '', issue: '', artPrompt: '', ...opts },
      entry,
      seen,
    );
    for (const row of result.creates ?? []) {
      if (row.typeName === 'shape') records.push(presentSchema.types.shape.validate(row));
    }
    for (const p of result.updates ?? []) {
      const i = records.findIndex((r) => r.id === p.id),
        row = records[i];
      assert.equal(row.typeName, 'shape');
      records[i] = presentSchema.types.shape.validate({ ...row, ...p, props: { ...row.props, ...p.props } });
    }
    return (result.creates?.length ?? 0) + (result.updates?.length ?? 0);
  }
  return { apply, find, snapshot, pieces };
}

test('the wire requires an explicit intent and accepts an unconstrained premise', () => {
  const wire = {
    scene: 'game',
    intent: 'apply',
    artPrompt: 'Sand and moonlight',
    here: '',
    issue: '',
    changes: [edit('motion', 'board')],
  };
  assert(changeSet.safeParse(wire).success);
  assert(!changeSet.safeParse({ ...wire, intent: 'reset' }).success);
  const q = room();
  assert.equal(q.apply(wire.changes, { intent: 'hold' }), 0);
  assert.equal(q.apply(wire.changes, { scene: 'none' }), 0);
  assert.equal(q.apply([edit('task', 'other'), edit('issue', 'remote'), edit('room', 'old')]), 0);
  assert.equal(q.snapshot().length, 0);
});
test('independent worlds reuse keys without inheriting each other’s state or overlapping', () => {
  const q = room();
  q.apply([edit('motion', 'board'), edit('hero', 'A', { health: 4 }), edit('room', 'one')], {
    scene: 'crawl',
    here: 'one',
  });
  const before = q.snapshot();
  q.apply([edit('hero', 'a', { health: 1 }), edit('zone', 'one'), edit('motion', 'board')], { here: 'one' });
  assert.deepEqual(
    q.snapshot().filter((p) => p.scene === 'crawl'),
    before,
  );
  assert.equal(q.find('a').part.hp, 1);
  assert.equal(q.find('a', 'crawl').part.hp, 4);
  const frames = q
    .pieces()
    .map(({ shape }) => ({ x: shape.x, y: shape.y, w: shape.props.w, h: shape.props.h }));
  frames.forEach((frame, i) => {
    assert(!frames.slice(i + 1).some((b) => overlaps(frame, b)));
  });
});
test('movement is atomic, individual movement is distinct, and a hold never travels', () => {
  const q = room();
  q.apply(
    [edit('motion', 'board'), edit('zone', 'one'), edit('zone', 'two'), edit('hero', 'a'), edit('hero', 'b')],
    { here: 'one' },
  );
  assert.equal(q.apply([edit('zone', 'three')], { here: 'two', intent: 'hold' }), 0);
  assert.deepEqual(q.find('a').part.links, ['one']);
  q.apply([edit('hero', 'b', { links: ['two', 'missing'] })]);
  assert.deepEqual(q.find('b').part.links, ['two']);
  assert.deepEqual(q.find('a').part.links, ['one']);
  assert.equal(q.find('one').part.state, 'Here');
  q.find('a').shape.isLocked = true;
  assert.equal(q.apply([], { here: 'two' }), 0);
  q.find('a').shape.isLocked = false;
  q.apply([], { here: 'two' });
  assert.deepEqual(q.find('a').part.links, ['two']);
  assert.equal(q.find('two').part.state, 'Here');
  assert.equal(q.find('one').part.state, 'Explored');
});
test('same-named scores stay independent; corrections retain the original shape, tint, geometry and ceiling', () => {
  const q = room();
  q.apply([
    edit('hero', 'a'),
    edit('hero', 'b'),
    edit('meter', 'score-a', { title: 'Points', links: ['a'], health: 9, maxHealth: 12, tint: 'teal' }),
    edit('meter', 'score-b', { title: 'Points', links: ['b'], health: 3 }),
  ]);
  const row = q.find('score-a');
  row.shape.x += 123;
  q.apply([edit('meter', 'score-a', { title: 'Points', links: ['a'], health: 5 })]);
  const { shape, part } = q.find('score-a');
  assert.deepEqual(
    [part.hp, part.maxHp, part.tint, shape.id, shape.x],
    [5, 12, 'teal', row.shape.id, row.shape.x],
  );
  assert.equal(q.find('score-b').part.hp, 3);
});
test('human roll and edits win over an in-flight plan; new artwork merges alongside the next update', () => {
  const q = room();
  q.apply([edit('motion', 'board'), edit('roll', 'die', { sides: 8 }), edit('clue', 'mark')]);
  const seen = q.snapshot();
  function patch(k: string, delta: Partial<Part>) {
    const { shape, part } = q.find(k);
    shape.props.data = { capability: 'assembly', part: { ...part, ...delta } };
  }
  const art = '/api/assets/' + 'a'.repeat(64) + '.webp';
  patch('board', { art });
  patch('die', { roll: 7, done: true });
  patch('mark', { done: true });
  q.apply(
    [
      edit('motion', 'new-key', { title: 'Found', done: true }),
      edit('clue', 'mark', { done: false }),
      edit('roll', 'die', { sides: 20 }),
    ],
    {},
    seen,
  );
  assert.equal(q.find('board').part.art, art);
  assert(q.find('board').part.done);
  assert(q.find('mark').part.done);
  assert.equal(q.apply([edit('roll', 'another-die', { sides: 20 })]), 0);
  assert.equal(q.find('die').part.roll, 7);
  assert.equal(q.find('die').part.sides, 8);
  assert.equal(q.snapshot().length, 3);
});
test('transfers, clues and victory remain linked to the original objective', () => {
  const q = room();
  q.apply([
    edit('motion', 'board'),
    edit('goal', 'target'),
    edit('hero', 'a'),
    edit('hero', 'b'),
    edit('item', 'token', { owner: 'a', links: ['a'] }),
  ]);
  const id = q.find('target').shape.id;
  q.apply([
    edit('item', 'token', { owner: 'b', links: ['b'] }),
    edit('clue', 'sign', { links: ['token', 'target'] }),
  ]);
  assert.deepEqual(q.find('token').part.links, ['b']);
  q.apply([edit('goal', 'target', { done: true }), edit('motion', 'board', { done: true, state: 'Won' })]);
  assert.equal(q.find('target').shape.id, id);
  assert.equal(q.find('board').part.state, 'Won');
  assert(q.find('target').part.done);
  assert.deepEqual(q.find('sign').part.links, ['token', 'target']);
});
