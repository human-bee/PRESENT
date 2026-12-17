import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import type { TLRecord, TLDocument } from '@tldraw/tlschema';
import { LocalRoomRecords, closeRoomRecords, type Address } from '../server/room-records';
import { supabaseRecords } from '../server/room-records-cloud';
import { controls, importPendingAttempts, reserveVoiceSend, updateControls } from '../server/agents/thread-controls';
import { requestValue, normalizeRoomRecords, cardRequest, type Board } from '../shared/room-data';
import { initialSnapshot } from '../server/tldraw-persistence';
import { RoomStore } from '../server/room-store';

const room = 'a'.repeat(32);
const address: Address = { room, owner: 'principal', kind: 'thread', id: randomUUID() };
const root = () => mkdtempSync(join(tmpdir(), 'present-records-'));

test('one durable store isolates rooms and owners, rejects competing writes and purges idle reservations', async t => {
  const folder = root();
  let now = 1_000;
  let db = new LocalRoomRecords(folder, () => now);
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  const key = { ...address, kind: 'attempt' as const };
  const saved = { queue: ['only held'] };
  assert.equal(await db.put(address, null, saved), true);
  assert.equal(await db.put(key, null, true, 120_000), true);
  db.close();
  db = new LocalRoomRecords(folder, () => now);
  assert.deepEqual(await db.get(address), { version: 0, value: saved });
  assert.equal(await db.get({ ...address, owner: 'visitor' }), undefined);
  assert.equal(await db.get({ ...address, room: 'b'.repeat(32) }), undefined);
  assert.deepEqual(await Promise.all([db.put(address, 0, 'first'), db.put(address, 0, 'second')]), [true, false]);
  now += 119_999;
  assert.equal(await db.put(key, null, true, 120_000), false);
  now += 1;
  assert.equal(await db.get(key), undefined);
  assert.equal(await db.put(key, null, true, 120_000), true);
  now += 120_001;
  await db.sweep();
  const check = new DatabaseSync(join(folder, 'room-records.sqlite'), { readOnly: true });
  try {
    assert.equal(check.prepare('SELECT count(*) AS n FROM room_records').get()?.n, 1);
    assert.deepEqual(await db.get(address), { value: 'first', version: 1 });
  } finally { check.close(); }
});

test('existing thread settings and a pending hold import once, old retry hashes remain effective across restart', async t => {
  const previous = process.env.PRESENT_DATA_DIRECTORY, directory = root();
  process.env.PRESENT_DATA_DIRECTORY = directory;
  t.after(() => {
    closeRoomRecords();
    if (previous === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const input = { roomId: room, host: 'mini' as const, threadId: randomUUID() };
  const dir = join(directory, 'private-thread-controls', room, input.host);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, input.threadId + '.json');
  const queue = [{ id: randomUUID(), text: 'A private hold', createdAt: 103 }];
  const state = { revision: 9, options: { access: 'read-only' }, queue };
  writeFileSync(file, JSON.stringify(state));
  const send = { ...input, action: 'continue' as const, text: 'private initial message', requestId: randomUUID(), approved: true as const, cwd: '/fixture' };
  const digest = createHash('sha256').update(send.text).digest('hex');
  writeFileSync(file + '.voice', JSON.stringify([{ digest, until: Date.now() + 120_000 }]));
  await importPendingAttempts();
  const read = () => controls({ ...input, action: 'watch' }, []);
  assert.deepEqual(await read(), { ...state, models: [] });
  assert.ok(!existsSync(file) && !existsSync(file + '.voice'));
  closeRoomRecords();
  assert.equal(await reserveVoiceSend(send), false);
  assert.equal(await reserveVoiceSend({ ...send, host: 'macbook' }), true);
  assert.deepEqual((await read()).queue, queue);
  const result = await updateControls({ ...input, action: 'controls', revision: 9, change: { op: 'remove', id: queue[0].id } },
    { id: input.threadId, title: 'Original', host: 'mini', cwd: '/fixture', busy: false }, []);
  assert.equal(result.controls?.revision, 10);
  assert.deepEqual((await read()).queue, []);
  assert.equal(readFileSync(join(directory, 'room-records.sqlite')).includes(send.text), false);
});

test('private Supabase driver sends a single conditional write and never falls back when unavailable', async () => {
  const calls: any[] = [];
  const store = supabaseRecords({ PRESENT_SUPABASE_URL: 'https://fake.supabase.co', PRESENT_SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fixture' },
    async (url, init) => {
      assert.equal(String(url), 'https://fake.supabase.co/rest/v1/rpc/present_room_record');
      const args = JSON.parse(String(init?.body));
      calls.push(args);
      return args.operation === 'put' ? Response.json(false) : new Response('', { status: 503 });
    });
  assert.equal(await store.put(address, null, true, 120000), false);
  assert.deepEqual(calls, [{ operation: 'put', library: 'present-personal', address, expected: null, payload: true, lifetime_ms: 120000 }]);
  await assert.rejects(store.get(address), /could not complete/);
});

test('request copies share one record without losing geometry or merging conflicting content', t => {
  const folder = root(), requestId = randomUUID(), key = 'request:' + requestId;
  const row = { text: 'Original prompt', status: 'saved', at: 88 };
  const board = (id: string, x: number): Board => ({
    id: ('shape:' + id) as Board['id'], typeName: 'shape', type: 'custom', x, y: 100,
    index: (x === 0 ? 'a1' : 'a2') as Board['index'], parentId: 'page:page' as Board['parentId'], rotation: 0,
    opacity: 1, isLocked: false, props: { w: 320, h: 410, name: 'FeatureRequests', customComponent: id, state: {} },
    meta: { [key]: row, requestConstellation: true },
  });
  const a = board('a', 0), b = board('b', 500);
  const snapshot = initialSnapshot();
  const original = snapshot.documents[0].state as TLDocument;
  const different = { ...b, meta: { [key]: { ...row, text: 'Do not overwrite' } } };
  assert.deepEqual(normalizeRoomRecords(original, [a, different]), []);
  for (const state of [a, b]) snapshot.documents.push({ state, lastChangedClock: 0 });
  writeFileSync(join(folder, room + '.json'), JSON.stringify(snapshot));
  let store = new RoomStore({ directory: folder });
  t.after(() => { store.close(); rmSync(folder, { recursive: true, force: true }); });
  const records = store.getCanvasRecords(room);
  assert.deepEqual(store.savedRecordDigests(room, [key]), {});
  store.flush();
  const digest = store.savedRecordDigests(room, [key])[key];
  assert.equal(digest, createHash('sha256').update(JSON.stringify(row)).digest('hex'));
  store.close();
  store = new RoomStore({ directory: folder });
  assert.deepEqual(store.getCanvasRecords(room), records);
  const byId = new Map<string, TLRecord>(records.map(r => [r.id, r]));
  const doc = byId.get(original.id) as TLDocument;
  assert.deepEqual(doc.meta[key], row);
  for (const src of [a,b]) {
    const saved = byId.get(src.id) as Board;
    assert.deepEqual(saved, { ...src, meta: { ...src.meta, [key]: true } });
    assert.deepEqual(requestValue(doc, saved, requestId), row);
    const card = { ...saved, props: { ...saved.props, name: 'FeatureRequestItem', state: { boardId: src.id, requestId } } };
    assert.deepEqual(cardRequest(byId, card), { id: requestId, ...row });
  }
});
