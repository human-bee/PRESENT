import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAppendTranscript } from '../server/agents/transcript';
import type { CloudRoom, RoomCloud } from '../server/room-cloud';
import { createRoomLibrary } from '../server/room-library';
import { RoomStore } from '../server/room-store';
import { makeObject } from '../shared/room';
import { canvasCheckpoint } from '../shared/room-library';
import { readTranscript } from '../shared/transcript';

const roomId = 'a'.repeat(32);
const previousRoomId = 'b'.repeat(32);
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lQAAAABJRU5ErkJggg==', 'base64');
const filename = `${createHash('sha256').update(image).digest('hex')}.png`;
const signal = new AbortController().signal;

function fixture(directory: string, cloud?: RoomCloud) {
  const store = new RoomStore({ directory: join(directory, 'tldraw') });
  const assets = join(directory, 'assets');
  const library = createRoomLibrary({
    has: store.hasSavedRoom.bind(store), list: store.listSavedRooms.bind(store),
    snapshot: store.getRoomSnapshot.bind(store), restore: store.restoreSavedRoom.bind(store),
  }, cloud, assets);
  return { store, assets, library };
}

test('a cloud save restores the same room, captions and local media on an empty server', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'present-room-library-'));
  const saved = new Map<string, CloudRoom>();
  const versions = new Map<string, CloudRoom>();
  const assets = new Map<string, Uint8Array>();
  let writes = 0;
  let failUpload = false;
  const cloud: RoomCloud = {
    async list() { return [...saved.values()]; },
    async head(id) { return saved.get(id); },
    async versions(id) { return [...versions.values()].filter(row => row.room_id === id); },
    async read(id, _signal, version) { return version ? versions.get(version) : saved.get(id); },
    async write(row, previous) {
      assert.equal(previous, saved.get(row.room_id)?.content_hash);
      writes++;
      versions.set(row.content_hash, structuredClone(row));
      saved.set(row.room_id, JSON.parse(JSON.stringify(row)));
      return row;
    },
    async writeAsset(name, bytes) {
      if (failUpload) throw new Error('Storage fixture offline.');
      assets.set(name, bytes);
    },
    async readAsset(name) { return assets.get(name) ?? new Uint8Array(); },
  };
  const original = fixture(join(directory, 'original'), cloud);
  const restored = fixture(join(directory, 'restored'), cloud);
  t.after(() => {
    original.store.close();
    restored.store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  original.store.applyOperation(previousRoomId, { type: 'rename', title: 'Earlier native room' }, 'tester');
  original.store.applyOperation(roomId, { type: 'rename', title: 'A saved room' }, 'tester');
  mkdirSync(original.assets, { recursive: true });
  writeFileSync(join(original.assets, filename), image);
  original.store.applyOperation(roomId, { type: 'put', object: makeObject('image', 'tester',
    { x: 24, y: 24 }, { src: `/api/assets/${filename}`, mimeType: 'image/png', imageWidth: 1, imageHeight: 1 }) }, 'tester');
  createAppendTranscript(original.store.transactCanvas.bind(original.store))(roomId, 'tester', 'fixture-session',
    { id: 'caption', role: 'user', text: 'This saved caption stays with the room.' });
  original.store.flush();
  const expected = createHash('sha256').update(canvasCheckpoint(original.store.getCanvasRecords(roomId))).digest('hex');
  const success = await original.library.save(roomId, signal, expected);
  assert.equal(success.title, 'A saved room');
  assert.ok(success.savedAt);
  await original.library.save(roomId, signal, expected);
  assert.equal(writes, 1);
  assert.deepEqual((await original.library.list(signal)).rooms.map(({ roomId, savedAt }) => [roomId, Boolean(savedAt)]),
    [[roomId, true], [previousRoomId, false]]);
  assert.deepEqual(await restored.library.list(signal), {
    cloud: 'ready', rooms: [{ ...success, local: false }],
  });
  assert.deepEqual(await restored.library.open(roomId, signal), { roomId });
  assert.equal(restored.store.getRoom(roomId).title, 'A saved room');
  assert.equal(readTranscript(restored.store.getCanvasRecords(roomId))[0].text, 'This saved caption stays with the room.');
  assert.deepEqual(readFileSync(join(restored.assets, filename)), image);
  assert.deepEqual(restored.store.getCanvasRecords(roomId), original.store.getCanvasRecords(roomId));

  restored.store.applyOperation(roomId, { type: 'rename', title: 'A local edit' }, 'tester');
  await restored.library.open(roomId, signal);
  assert.equal(restored.store.getRoom(roomId).title, 'A local edit');
  assert.equal((await original.library.open(previousRoomId, signal)).roomId, previousRoomId);
  await restored.library.save(roomId, signal);
  assert.equal(writes, 2);
  const history = await restored.library.versions(roomId, signal);
  assert.equal(history.length, 2);
  const opened = await restored.library.open(roomId, signal, history[0].hash);
  assert.notEqual(opened.roomId, roomId);
  assert.equal(restored.store.getRoom(opened.roomId).title, 'A saved room · Restored');
  assert.equal(restored.store.getRoom(roomId).title, 'A local edit');
  assert.equal(readTranscript(restored.store.getCanvasRecords(opened.roomId))[0].text, 'This saved caption stays with the room.');
  await assert.rejects(restored.library.open(previousRoomId, signal, history[0].hash), /could not be verified/);
  await assert.rejects(original.library.save(roomId, signal), /newer revision/);
  restored.store.applyOperation(roomId, { type: 'rename', title: 'An unconfirmed cloud save' }, 'tester');
  failUpload = true;
  await assert.rejects(restored.library.save(roomId, signal), /offline/);
  assert.equal(saved.get(roomId)?.title, 'A local edit');
});
