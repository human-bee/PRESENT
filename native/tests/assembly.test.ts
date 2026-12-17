import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PageRecordType, type TLRecord } from '@tldraw/tlschema';
import { getIndexAbove } from '@tldraw/utils';
import { project, readIssue } from '../server/activities/assembly';
import { codexLinear } from '../server/connections/codex-linear';
import { updateConnections } from '../server/connections/store';
import { collection, overlaps } from '../shared/assembly';
import { makeObject } from '../shared/room';
import { objectToShape } from '../shared/tldraw-adapter';
import { presentSchema } from '../shared/tldraw-schema';

type Batch = Parameters<typeof project>[1];
type Edit = Batch['changes'][number];
function edit(kind: Edit['kind'], key: string, patch: Partial<Edit> = {}): Edit {
  return {
    kind,
    key,
    title: key,
    body: '',
    label: '',
    owner: '',
    state: '',
    symbol: '',
    links: [],
    done: false,
    health: 0,
    sides: 0,
    ...patch,
  };
}

function board(scene: Batch['scene']) {
  const page = PageRecordType.create({ name: 'Trial', index: getIndexAbove() });
  const records: TLRecord[] = [page];
  const snapshot = () => collection(records).map((r) => r.part);
  const get = (key: string) => {
    const row = collection(records).find((r) => r.part.key === key);
    assert.ok(row, 'Missing ' + key);
    return row;
  };
  let turn = 0;
  function apply(changes: Edit[], here = '', seen = snapshot(), ticket?: Parameters<typeof project>[4]) {
    const entry = { id: 'caption-' + ++turn, role: 'user', text: 'Fixture' };
    const { creates = [], updates = [] } = project(
      records,
      { scene, here, changes, issue: ticket?.number ?? '' },
      entry,
      seen,
      ticket,
    );
    records.push(...creates);
    for (const patch of updates) {
      const index = records.findIndex((s) => s.id === patch.id);
      const old = records[index];
      assert.ok(
        old?.typeName === 'shape' && old.type === 'present-widget' && patch.type === 'present-widget',
      );
      records[index] = presentSchema.types.shape.validate({
        ...old,
        ...patch,
        props: { ...old.props, ...patch.props },
      });
    }
    for (const r of creates) if (r.typeName === 'shape') presentSchema.types.shape.validate(r);
    return creates.length + updates.length;
  }
  return { get, records, snapshot, apply, page };
}

test('silence, unsupported scenes and empty titles leave a blank room empty', () => {
  for (const scene of ['none', 'standup', 'crawl'] as const) {
    const b = board(scene);
    assert.equal(b.apply([]), 0);
    assert.equal(b.apply([edit('motion', 'topic', { title: '   ' })]), 0);
    assert.deepEqual(b.snapshot(), []);
  }
  assert.equal(board('none').apply([edit('motion', 'foreign')]), 0);
});

test('a standup projects linked native shapes and reassigns work without changing geometry', () => {
  const b = board('standup');
  b.apply([
    edit('motion', 'design'),
    edit('person', 'remi'),
    edit('task', 'review', { owner: 'Remi', links: ['remi', 'review', 'remi'] }),
  ]);
  assert.deepEqual(
    b.snapshot().map((p) => [p.kind, p.step]),
    [
      ['motion', 1],
      ['person', 2],
      ['task', 3],
    ],
  );
  const { part, shape } = b.get('review');
  assert.deepEqual(part.links, ['remi']);
  assert.equal(part.source, 'caption-1');
  shape.x += 120;
  shape.props.w += 32;
  b.apply([edit('task', 'review', { owner: 'Casey', done: true })]);
  const updated = b.get('review');
  assert.deepEqual(
    [updated.shape.id, updated.shape.x, updated.shape.props.w],
    [shape.id, shape.x, shape.props.w],
  );
  assert.deepEqual(
    [updated.part.owner, updated.part.done, updated.part.source, updated.part.step],
    ['Casey', true, 'caption-2', 3],
  );
  assert.equal(b.snapshot().length, 3);
});

test('one map follows the party back to the same room, preserving HP ceiling and other heroes', () => {
  const b = board('crawl');
  b.apply(
    [edit('room', 'cove'), edit('hero', 'mira', { health: 7 }), edit('hero', 'sol', { health: 4 })],
    'cove',
  );
  const ids = b.snapshot().map((p) => b.get(p.key).shape.id);
  b.apply([edit('room', 'arch', { links: ['cove'] }), edit('hero', 'mira', { health: 5 })], 'arch');
  assert.equal(b.get('cove').part.state, 'Explored');
  assert.deepEqual(b.get('mira').part.links, ['arch']);
  assert.deepEqual([b.get('mira').part.hp, b.get('mira').part.maxHp, b.get('sol').part.hp], [5, 7, 4]);
  b.apply([edit('hero', 'mira', { health: 6 })], 'cove');
  assert.deepEqual(
    b
      .snapshot()
      .filter((p) => p.state === 'Here')
      .map((p) => p.key),
    ['cove'],
  );
  assert.equal(b.snapshot().filter((p) => p.kind === 'room').length, 2);
  assert.equal(b.snapshot().filter((p) => p.kind === 'map').length, 1);
  assert.deepEqual(
    b
      .snapshot()
      .slice(0, 4)
      .map((p) => b.get(p.key).shape.id),
    ids,
  );
  assert.deepEqual([b.get('mira').part.hp, b.get('mira').part.maxHp], [6, 7]);
  for (const key of ['sol', 'mira']) assert.deepEqual(b.get(key).part.links, ['cove']);
});

test('stale responses cannot overwrite new or changed work, revive deletions or bypass locks', () => {
  const b = board('standup'),
    item = edit('task', 'prepare');
  b.apply([item]);
  assert.equal(b.apply([{ ...item, owner: 'Stale' }], '', []), 0);
  const old = b.snapshot();
  b.apply([{ ...item, done: true }]);
  assert.equal(b.apply([item], '', old), 0);
  assert.equal(b.get('prepare').part.done, true);
  b.get('prepare').shape.isLocked = true;
  assert.equal(b.apply([item]), 0);
  const seen = b.snapshot();
  b.records.splice(1);
  assert.equal(b.apply([item], '', seen), 0);
  assert.deepEqual(b.snapshot(), []);
});

test('conflicting kinds and untrusted issue output cannot overwrite existing work', () => {
  const b = board('standup');
  b.apply([edit('task', 'work-2', { title: 'Keep my work' })]);
  assert.equal(b.apply([edit('hero', 'new'), edit('issue', 'made-up')]), 0);
  assert.equal(b.apply([edit('decision', 'work-2', { title: 'Wrong type' })]), 0);
  assert.equal(b.apply([], '', b.snapshot(), { number: 'WORK-2', status: 'Open' }), 0);
  assert.equal(b.get('work-2').part.title, 'Keep my work');
});

test('both layouts avoid existing canvas content and separate all new shapes', () => {
  for (const scene of ['standup', 'crawl'] as const) {
    const b = board(scene);
    const native = objectToShape(
      { ...makeObject('widget', 'participant', { x: 0, y: 0 }), w: 375, h: 210 },
      { parentId: b.page.id },
    );
    b.records.push(native);
    const types: Edit['kind'][] =
      scene === 'standup'
        ? ['motion', 'person', 'person', 'person', 'person', 'task', 'task', 'blocker', 'event', 'decision']
        : [
            'motion',
            'room',
            'hero',
            'hero',
            'goal',
            'room',
            'room',
            'room',
            'roll',
            'npc',
            'item',
            'item',
            'item',
          ];
    types.forEach((kind, i) => {
      b.apply([edit(kind, 'key' + i)]);
    });
    const frames = b.records.flatMap((s) =>
      s.typeName === 'shape' && s.type === 'present-widget'
        ? [{ x: s.x, y: s.y, w: s.props.w, h: s.props.h }]
        : [],
    );
    assert.equal(frames.length, types.length + 1 + Number(scene === 'crawl'));
    frames.forEach((f, i) => {
      assert.equal(
        frames.slice(0, i).some((g) => overlaps(f, g)),
        false,
        scene + ' collision at ' + i,
      );
    });
  }
});

test('Linear requires explicit permission, a matching spoken issue and a connected room', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'present-assembly-'));
  const prev = process.env.PRESENT_DATA_DIRECTORY,
    mode = process.env.PRESENT_ACCESS_MODE;
  process.env.PRESENT_DATA_DIRECTORY = root;
  process.env.PRESENT_ACCESS_MODE = 'local';
  t.after(() => {
    if (prev === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = prev;
    if (mode === undefined) delete process.env.PRESENT_ACCESS_MODE;
    else process.env.PRESENT_ACCESS_MODE = mode;
    rmSync(root, { recursive: true, force: true });
  });
  const room = '1'.repeat(32);
  updateConnections((s) => {
    s.codexLinear = [{ roomId: room, accountRef: '0'.repeat(64), label: 'Test' }];
  });
  const lookup = t.mock.method(codexLinear, 'lookup', async () => {
    throw Error('Unexpected provider call');
  });
  const signal = new AbortController().signal;
  const tool={issue:'WORK-4',intent:'apply',scene:'standup'} as const;
  for(const text of ['Show Linear WORK-8','Open Linear NETWORK-4','Show Linear WORK-45']){
    assert.equal(await readIssue(room,text,tool,signal),undefined);
  }
  for(const text of ['Never show Linear WORK-4','Please do not open Linear WORK-4','Linear WORK-4 is due today']){
    assert.equal(await readIssue(room,text,{...tool,intent:'hold'},signal),undefined);
    assert.equal(await readIssue(room,text,{...tool,issue:''},signal),undefined);
  }
  assert.equal(await readIssue('2'.repeat(32),'Show Linear WORK-4',tool,signal),undefined);
  assert.equal(lookup.mock.callCount(), 0);
});

test('a locked current room cannot strand the group in two places', () => {
  const b = board('crawl');
  b.apply([edit('room', 'well'), edit('hero', 'blue', { health: 3 })], 'well');
  b.get('well').shape.isLocked = true;
  const before = b.snapshot();
  assert.equal(b.apply([edit('room', 'grove')], 'grove'), 0);
  assert.deepEqual(b.snapshot(), before);
});
