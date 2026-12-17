import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asPart,
  gameKinds,
  gameTints,
  isGameArt,
  overlaps,
  placement,
  type Frame,
  type GameKind,
  type Part,
} from '../shared/assembly';
import { gameSizes } from '../shared/game-layout';
import { objectToShape } from '../shared/tldraw-adapter';
import { makeObject } from '../shared/room';

function part(kind: GameKind, step: number, patch: Partial<Part> = {}): Part {
  return {
    key: 'p-' + step,
    step,
    scene: 'game',
    kind,
    title: 'Piece ' + step,
    body: '',
    label: '',
    owner: '',
    state: '',
    links: [],
    symbol: '',
    hp: 0,
    maxHp: 0,
    roll: 0,
    sides: 0,
    done: false,
    ...patch,
  };
}
function read(value: Part) {
  return asPart(
    objectToShape(makeObject('widget', 'test', { x: 0, y: 0 }, { capability: 'assembly', part: value })),
  );
}
const room = 'a'.repeat(32),
  asset = 'e'.repeat(64);
const image = '/api/game-art/' + room + '/' + room + '.webp';

test('all game roles survive native round-trip with stable room-local artwork', () => {
  for (const [i, kind] of gameKinds.entries()) {
    const value = part(kind, i + 1, {
      art: image,
      tint: gameTints[i % gameTints.length],
      hp: 143,
      maxHp: 200,
      sides: 100,
      roll: 74,
    });
    assert.deepEqual(read(value), value);
  }
  for (const art of [
    image,
    image.replace('webp', 'png'),
    '/api/assets/' + asset + '.jpg',
    '/api/assets/' + '1'.repeat(48) + '/' + asset + '.webp',
  ])
    assert.ok(isGameArt(art));
  for (const art of [
    'https://example.com/' + image,
    '//host',
    image + '?x=1',
    image + '.js',
    '/api/game-art/../icon.png',
    image.replace('webp', 'svg'),
    '/api/assets/' + asset + '.mov',
    'data:image/png;base64,AA==',
  ]) {
    assert.equal(isGameArt(art), false);
    assert.equal(read(part('clue', 1, { art })), undefined);
  }
  assert.equal(read(part('item', 1, { kind: 'issue' })), undefined);
  assert.equal(read(part('zone', 1, { scene: 'standup' })), undefined);
  assert.equal(read(part('hero', 1, { hp: 201 })), undefined);
  assert.equal(read(part('roll', 1, { sides: 101 })), undefined);
});

function deal(kinds: GameKind[], obstacles: Frame[] = []) {
  const prior: Part[] = [],
    taken: Frame[] = [...obstacles];
  for (const kind of kinds) {
    const p = part(kind, prior.length + 1);
    const frame = placement(p, prior, taken);
    assert.deepEqual({ w: frame.w, h: frame.h }, gameSizes[kind]);
    for (const b of taken) assert.ok(!overlaps(frame, b), 'placement must leave an inset');
    taken.push({ ...frame, key: p.key });
    prior.push(p);
  }
  return taken.slice(obstacles.length);
}

test('fifteen individual pieces fit tightly around one central illustration', () => {
  const roles: GameKind[] = [
    'motion',
    'zone',
    'hero',
    'hero',
    'goal',
    'zone',
    'zone',
    'item',
    'clue',
    'roll',
    'event',
    'item',
    'clue',
    'meter',
    'item',
  ];
  const boxes = deal(roles);
  assert.deepEqual(deal(roles), boxes);
  const left = Math.min(...boxes.map((b) => b.x)),
    right = Math.max(...boxes.map((b) => b.x + b.w));
  const top = Math.min(...boxes.map((b) => b.y)),
    bottom = Math.max(...boxes.map((b) => b.y + b.h));
  assert.ok(right - left < 1900 && bottom - top < 1040);
  const [board] = boxes;
  assert.ok(Math.abs((left + right) / 2 - (board.x + board.w / 2)) < 40);
  assert.ok(Math.abs((top + bottom) / 2 - (board.y + board.h / 2)) < 40);
  assert.ok(boxes[1].y < board.y && boxes[2].x < board.x);
});

test('late banner, fixed drawings and overflow all keep previous bounds intact', () => {
  const obstacles = [
    { x: -144, y: -182, w: 720, h: 310 },
    { x: 624, y: 88, w: 155, h: 477 },
    { x: 440, y: 452, w: 995, h: 227 },
  ];
  const initial = structuredClone(obstacles);
  const crowded: GameKind[] = Array.from({ length: 46 }, (_, i) => gameKinds[(i % 8) + 1]);
  deal(['zone', 'hero', 'motion', ...crowded], obstacles);
  assert.deepEqual(obstacles, initial);
});

test('a moved, resized banner anchors new pieces, even with unrelated shapes in the room', () => {
  const motion = part('motion', 1);
  const anchor = Object.freeze({ key: motion.key, x: -5100, y: 2740, w: 1340, h: 695 });
  const foreign = Object.freeze({ x: 3, y: 45, w: 680, h: 300 });
  const frames = [foreign, anchor];
  assert.deepEqual(placement(motion, [motion], frames), anchor);
  const zone = placement(part('zone', 2), [motion], frames);
  assert.ok(zone.y + zone.h < anchor.y && zone.x > anchor.x && zone.x + zone.w < anchor.x + anchor.w);
  assert.ok(!overlaps(anchor, zone));
});

test('a linked item stays near its primary zone or owner rather than a distant generic rail', () => {
  const motion = part('motion', 1),
    zone = part('zone', 2),
    item = part('item', 3);
  const anchor = { ...gameSizes.motion, x: 40, y: 50, key: motion.key };
  const north = { ...placement(zone, [motion], [anchor]), key: zone.key };
  const nearest = (piece: Part) => placement(piece, [motion, zone], [north, anchor]);
  const ordinary = nearest(item),
    linked = nearest({ ...item, links: [zone.key] }),
    owned = nearest({ ...item, owner: zone.title });
  assert.deepEqual(linked, owned);
  assert.ok(ordinary.y > anchor.y && linked.y < anchor.y);
  assert.ok(!overlaps(linked, north));
});

test('standup and existing adventure retain their original geometry', () => {
  assert.deepEqual(placement(part('motion', 1, { scene: 'standup' }), [], []), {
    x: 0,
    y: 0,
    w: 1812,
    h: 136,
  });
  assert.deepEqual(placement(part('motion', 1, { scene: 'crawl' }), [], []), { x: 0, y: 0, w: 958, h: 120 });
  assert.ok(read(part('hero', 1, { scene: 'crawl' })));
});
