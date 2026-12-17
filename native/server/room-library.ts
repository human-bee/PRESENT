import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RoomSnapshot } from '@tldraw/sync-core';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { canvasCheckpoint, canonicalRoomJson, type RoomList, type RoomListEntry, type RoomVersion } from '../shared/room-library';
import { dataPath } from './data-path';
import { writeDurableFile } from './durable-file';
import { json } from './http';
import { createRoomCloud, MAX_ROOM_ASSET_BYTES, roomAssetName, type CloudRoomSummary, type RoomCloud } from './room-cloud';
import { getRoomSnapshot, hasSavedRoom, restoreSavedRoom, savedRooms, snapshotTitle } from './room-store';
import { RoomError, validRoomId } from './tldraw-errors';
import { roomOSSchema } from '../shared/activity';
import { MAX_SNAPSHOT_BYTES } from './tldraw-persistence';

type LocalRooms = {
  has: (id: string) => boolean;
  list: () => RoomListEntry[];
  snapshot: (id: string) => RoomSnapshot;
  restore: (id: string, snapshot: RoomSnapshot) => void;
};
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const snapshotHash = (snapshot: RoomSnapshot) => digest(canonicalRoomJson(snapshot));
const assetPrefix = '/api/assets/';
function requiredAssets(snapshot: RoomSnapshot) {
  const names = new Set<string>();
  const pending: unknown[] = [snapshot.documents];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === 'string' && item.startsWith(assetPrefix)) {
      const name = item.slice(assetPrefix.length);
      if (roomAssetName.test(name)) names.add(name);
    } else if (item && typeof item === 'object') {
      for (const value of Object.values(item)) pending.push(value);
    }
  }
  return names;
}
const metadata = (row: CloudRoomSummary, local: boolean): RoomListEntry => ({
  roomId: row.room_id, title: row.title, updatedAt: row.saved_at, savedAt: row.saved_at, local,
});

function checkMedia(name: string, bytes: Uint8Array) {
  if (!bytes.length || bytes.length > MAX_ROOM_ASSET_BYTES || digest(bytes) !== name.split('.')[0])
    throw new RoomError('A referenced image or video could not be verified.', 422);
}

// A version opens as an independent room. A saved permission to execute a job
// belongs to the original room and cannot authorize work in a copy.
function prepareRestoredCopy(snapshot: RoomSnapshot) {
  const document = snapshot.documents.find(item => item.state.typeName === 'document')?.state;
  if (!document) throw new RoomError('The saved document is missing.', 422);
  const record = document as unknown as { name: string; meta: { present?: Record<string, unknown> } };
  record.name = `${snapshotTitle(snapshot).slice(0, 108)} · Restored`;
  const metadata = record.meta?.present;
  if (!metadata) return;
  metadata.requests = [];
  if (!metadata.roomOS) return;
  const os = roomOSSchema.parse(metadata.roomOS);
  for (const activity of os.activities) {
    for (const commitment of activity.meeting.commitments) {
      commitment.authorizedAt = null;
      commitment.authorizedBy = null;
      commitment.authorizedDependencies = [];
      commitment.authorization = '';
      if (['dispatching', 'running'].includes(commitment.status)) commitment.status = 'interrupted';
    }
    for (const blocker of activity.meeting.blockers) blocker.proof = '';
  }
  metadata.roomOS = os;
}

export function createRoomLibrary(local: LocalRooms, cloud: RoomCloud | undefined, assetDirectory: string) {
  const operations = new Set<string>();
  function requireCloud() {
    if (!cloud) throw new RoomError('Supabase room saves are not configured here. This room is saved locally.', 503);
    return cloud;
  }
  function readLocalAsset(name: string) {
    const file = join(assetDirectory, name);
    if (!existsSync(file)) throw new RoomError('An image or video in this room is missing. The cloud save was not replaced.', 409);
    const info = lstatSync(file);
    if (!info.isFile() || info.size > MAX_ROOM_ASSET_BYTES) throw new RoomError('A room image or video could not be read.', 422);
    const bytes = readFileSync(file);
    checkMedia(name, bytes);
    return bytes;
  }
  async function exclusive<T>(id: string, action: () => Promise<T>) {
    if (operations.has(id)) throw new RoomError('A save or restore is already running for this room.', 409);
    operations.add(id);
    try { return await action(); } finally { operations.delete(id); }
  }
  return {
    async list(signal: AbortSignal): Promise<RoomList> {
      const rooms = new Map(local.list().map(row => [row.roomId, row]));
      let status: RoomList['cloud'] = cloud ? 'ready' : 'unconfigured';
      if (cloud) {
        try {
          for (const row of await cloud.list(signal)) {
            const existing = rooms.get(row.room_id);
            rooms.set(row.room_id, existing ? { ...existing, savedAt: row.saved_at } : metadata(row, local.has(row.room_id)));
          }
        } catch { status = 'unavailable'; }
      }
      return { rooms: [...rooms.values()].sort((a, b) =>
        Math.max(Date.parse(b.updatedAt), Date.parse(b.savedAt ?? b.updatedAt)) -
        Math.max(Date.parse(a.updatedAt), Date.parse(a.savedAt ?? a.updatedAt))), cloud: status };
    },
    async save(id: string, signal: AbortSignal, expectedCanvas?: string): Promise<RoomListEntry> {
      if (!local.has(id)) throw new RoomError('Open this room before saving it.', 404);
      const remote = requireCloud();
      return exclusive(id, async () => {
        let snapshot = local.snapshot(id);
        if (expectedCanvas) {
          const matches = (value: RoomSnapshot) => digest(canvasCheckpoint(value.documents.map(document => document.state))) === expectedCanvas;
          const deadline = Date.now() + 1500;
          while (!matches(snapshot) && Date.now() < deadline) {
            await pause(75, undefined, { signal });
            snapshot = local.snapshot(id);
          }
          if (!matches(snapshot)) throw new RoomError('The canvas is still syncing. Save again in a moment.', 409);
        }
        const clock = snapshot.documentClock ?? snapshot.clock;
        if (Buffer.byteLength(JSON.stringify(snapshot)) > MAX_SNAPSHOT_BYTES || clock === undefined || !Number.isSafeInteger(clock) || clock < 0)
          throw new RoomError('The current room snapshot is too large or invalid.', 413);
        const hash = snapshotHash(snapshot);
        const previous = await remote.head(id, signal);
        if (previous?.content_hash === hash) return metadata(previous, true);
        if (previous && previous.document_clock >= clock)
          throw new RoomError('Supabase has a different copy of this room at the same or a newer revision. The existing cloud copy was kept.', 409);
        for (const name of requiredAssets(snapshot)) await remote.writeAsset(name, readLocalAsset(name), signal);
        signal.throwIfAborted();
        const saved = await remote.write({
          room_id: id, title: snapshotTitle(snapshot), snapshot, document_clock: clock,
          content_hash: hash, saved_at: new Date().toISOString(),
        }, previous?.content_hash, signal);
        return metadata(saved, true);
      });
    },
    async versions(id: string, signal: AbortSignal): Promise<RoomVersion[]> {
      const rows = await requireCloud().versions(id, signal);
      return rows.filter(row => row.room_id === id).map(row => ({
        hash: row.content_hash, title: row.title, savedAt: row.saved_at, revision: row.document_clock,
      }));
    },
    async open(id: string, signal: AbortSignal, version?: string): Promise<{ roomId: string }> {
      if (!version && local.has(id)) return { roomId: id };
      const remote = requireCloud();
      return exclusive(id, async () => {
        const row = await remote.read(id, signal, version);
        if (!row) throw new RoomError('This saved room could not be found.', 404);
        if (row.room_id !== id || (version && version !== row.content_hash) || Buffer.byteLength(JSON.stringify(row.snapshot)) > MAX_SNAPSHOT_BYTES ||
            snapshotHash(row.snapshot) !== row.content_hash)
          throw new RoomError('The Supabase room snapshot could not be verified.', 422);
        mkdirSync(assetDirectory, { recursive: true, mode: 0o700 });
        for (const name of requiredAssets(row.snapshot)) {
          const path = join(assetDirectory, name);
          if (existsSync(path)) { readLocalAsset(name); continue; }
          const bytes = await remote.readAsset(name, signal);
          checkMedia(name, bytes);
          // Media names are immutable content hashes, including when another room installs them first.
          if (existsSync(path)) { readLocalAsset(name); continue; }
          const existing = readdirSync(assetDirectory).filter(name => roomAssetName.test(name));
          const size = existing.reduce((total, entry) => total + lstatSync(join(assetDirectory, entry)).size, 0);
          if (existing.length >= 1000 || size + bytes.length > 512 * 1024 * 1024)
            throw new RoomError('Local asset storage is full.', 507);
          writeDurableFile(path, bytes);
        }
        signal.throwIfAborted();
        const target = version ? randomBytes(16).toString('hex') : id;
        const snapshot = structuredClone(row.snapshot);
        if (version) prepareRestoredCopy(snapshot);
        local.restore(target, snapshot);
        return { roomId: target };
      });
    },
  };
}

export function createRoomLibraryHandler(origin: string, library = createRoomLibrary(
  { has: hasSavedRoom, list: savedRooms, snapshot: getRoomSnapshot, restore: restoreSavedRoom },
  createRoomCloud(), dataPath('assets'),
)) {
  const base = '/api/room-library';
  return async (req: IncomingMessage, res: ServerResponse) => {
    const { pathname, searchParams } = new URL(req.url ?? '/', origin);
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return false;
    if (req.headers['sec-fetch-site'] === 'cross-site' || (req.method !== 'GET' && req.headers.origin !== origin)) {
      json(res, 403, { error: 'Open Previous rooms from this local preview.' });
      return true;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    const signal = controller.signal;
    try {
      if (req.method === 'GET' && pathname === base) json(res, 200, await library.list(signal));
      else if (req.method === 'GET' && pathname === `${base}/versions`) {
        const id = searchParams.get('roomId');
        if (!id || !validRoomId(id)) throw new RoomError('Invalid room link.');
        json(res, 200, { versions: await library.versions(id, signal) });
      } else if (req.method === 'POST' && [`${base}/save`, `${base}/open`, `${base}/restore`].includes(pathname)) {
        if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
          throw new RoomError('Use JSON for room library requests.', 415);
        const parts: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          const part = Buffer.from(chunk);
          bytes += part.length;
          if (bytes > 1000) throw new RoomError('The room library request is too large.', 413);
          parts.push(part);
        }
        let body: { roomId?: unknown; expectedCanvas?: unknown; version?: unknown };
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new RoomError('Invalid room library request.'); }
        if (!body || typeof body.roomId !== 'string' || !validRoomId(body.roomId)) throw new RoomError('Invalid room link.');
        const expected = body.expectedCanvas;
        if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)))
          throw new RoomError('The current canvas could not be verified.');
        if (pathname.endsWith('/restore')) {
          if (typeof body.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version))
            throw new RoomError('Choose an existing version.');
          json(res, 201, await library.open(body.roomId, signal, body.version));
        } else if (pathname.endsWith('/save')) json(res, 200, await library.save(body.roomId, signal, expected));
        else json(res, 200, await library.open(body.roomId, signal));
      } else json(res, 404, { error: 'Unknown room library action.' });
    } catch (error) {
      if (!signal.aborted)
        json(res, error instanceof RoomError ? error.status : 500, {
          error: error instanceof RoomError ? error.message : 'The room library could not finish the request.',
        });
    } finally { res.removeListener('close', abort); }
    return true;
  };
}
