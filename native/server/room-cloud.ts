import type { RoomSnapshot } from '@tldraw/sync-core';
import { z } from 'zod';
import { RoomError, validRoomId } from './tldraw-errors';

export const ROOM_MEDIA_BUCKET = 'present-native-room-media';
export const roomAssetName = /^[a-f0-9]{64}\.(png|jpg|gif|webp|avif|mp4|webm|mov)$/;
export const MAX_ROOM_ASSET_BYTES = 25 * 1024 * 1024;

const table = '/rest/v1/present_room_saves';
const versionsTable = '/rest/v1/present_room_versions';
const summaryFields = 'room_id,title,saved_at,document_clock,content_hash';
const summary = z.object({
  room_id: z.string().refine(validRoomId),
  title: z.string().min(1).max(120),
  saved_at: z.string().refine(value => Number.isFinite(Date.parse(value))),
  document_clock: z.number().int().nonnegative(),
  content_hash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type CloudRoomSummary = z.infer<typeof summary>;
export type CloudRoom = CloudRoomSummary & { snapshot: RoomSnapshot };
export type RoomCloud = {
  list(signal: AbortSignal): Promise<CloudRoomSummary[]>;
  head(roomId: string, signal: AbortSignal): Promise<CloudRoomSummary | undefined>;
  versions(roomId: string, signal: AbortSignal): Promise<CloudRoomSummary[]>;
  read(roomId: string, signal: AbortSignal, version?: string): Promise<CloudRoom | undefined>;
  write(row: CloudRoom, previous: string | undefined, signal: AbortSignal): Promise<CloudRoomSummary>;
  writeAsset(name: string, bytes: Uint8Array, signal: AbortSignal): Promise<void>;
  readAsset(name: string, signal: AbortSignal): Promise<Uint8Array>;
};

function configuredKey(key: string) {
  if (key.startsWith('sb_secret_')) return true;
  try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role === 'service_role'; }
  catch { return false; }
}

export function roomCloudTransport(env: NodeJS.ProcessEnv, http: typeof fetch) {
  const url = env.PRESENT_SUPABASE_URL?.trim(), key = env.PRESENT_SUPABASE_SERVICE_ROLE_KEY?.trim();
  const library = env.PRESENT_ROOM_LIBRARY ?? 'present-personal';
  if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url) || !key || !configuredKey(key) ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(library)) return;
  const origin = new URL(url).origin;
  const auth = { apikey: key, ...(key.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${key}` }) };
  const unavailable = () => new RoomError('Could not reach the Supabase room library. Try again in a moment.', 503);
  async function send(path: string, signal: AbortSignal, init: RequestInit = {}) {
    try {
      return await http(origin + path, {
        ...init, redirect: 'error', headers: { ...auth, ...init.headers },
        signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]),
      });
    } catch { throw unavailable(); }
  }
  return { send, library, unavailable };
}

export function createRoomCloud(env: NodeJS.ProcessEnv = process.env, http: typeof fetch = fetch): RoomCloud | undefined {
  const transport = roomCloudTransport(env, http);
  if (!transport) return;
  const { send, library, unavailable } = transport;
  const path = (select: string, roomId?: string, hash?: string, resource = table) => `${resource}?${new URLSearchParams({
    select, library_id: `eq.${library}`,
    ...(roomId ? { room_id: `eq.${roomId}` } : { order: 'saved_at.desc,room_id.asc' }),
    ...(hash && { content_hash: `eq.${hash}` }),
  })}`;
  async function rows<T>(response: Response, parser: z.ZodType<T>) {
    if (!response.ok) throw unavailable();
    const parsed = parser.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new RoomError('Supabase returned an invalid room entry.', 502);
    return parsed.data;
  }
  const summaries = z.array(summary);
  const lookup = summary.extend({ snapshot: z.object({
    documents: z.array(z.object({ state: z.record(z.string(), z.unknown()), lastChangedClock: z.number().int().nonnegative() })).max(6000),
    schema: z.record(z.string(), z.unknown()),
    clock: z.number().int().nonnegative().optional(),
    documentClock: z.number().int().nonnegative().optional(),
  }).passthrough() });
  const objectPath = (name: string) => {
    if (!roomAssetName.test(name)) throw new RoomError('Invalid saved media name.', 422);
    return `${ROOM_MEDIA_BUCKET}/${library}/${name}`;
  };
  return {
    async list(signal) {
      const rooms: CloudRoomSummary[] = [];
      for (let offset = 0; ; offset += 250) {
        const response = await send(`${path(summaryFields)}&limit=250&offset=${offset}`, signal);
        const page = await rows(response, summaries);
        rooms.push(...page);
        if (page.length < 250) return rooms;
      }
    },
    async head(roomId, signal) {
      return (await rows(await send(path(summaryFields, roomId), signal), summaries))[0];
    },
    async versions(roomId, signal) {
      const base = path(summaryFields, roomId, undefined, versionsTable);
      const versions: CloudRoomSummary[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await rows(await send(`${base}&order=saved_at.desc,content_hash.asc&limit=100&offset=${offset}`, signal), summaries);
        versions.push(...page);
        if (page.length < 100) return versions;
      }
    },
    async read(roomId, signal, version) {
      const endpoint = path(`${summaryFields},snapshot`, roomId, version, version ? versionsTable : table);
      const [row] = await rows(await send(endpoint, signal), z.array(lookup));
      return row && { ...row, snapshot: row.snapshot as unknown as RoomSnapshot };
    },
    async write(row, previous, signal) {
      const where = previous === undefined ? `${table}?select=${summaryFields}` : path(summaryFields, row.room_id, previous);
      const response = await send(where, signal, {
        method: previous === undefined ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ ...row, library_id: library }),
      });
      if (response.status === 409) throw new RoomError('Another device saved this room. Refresh Previous rooms and try again.', 409);
      const [saved] = await rows(response, summaries);
      if (!saved) throw new RoomError('Another device saved this room. Refresh Previous rooms and try again.', 409);
      if (saved.room_id !== row.room_id || saved.content_hash !== row.content_hash)
        throw new RoomError('Supabase did not confirm this room save.', 502);
      return saved;
    },
    async writeAsset(name, bytes, signal) {
      const response = await send(`/storage/v1/object/${objectPath(name)}`, signal, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
        body: bytes as BodyInit,
      });
      if (response.ok || response.status === 409) return;
      const error = await response.json().catch(() => null);
      if (response.status === 400 && ['Duplicate', 'ResourceAlreadyExists'].includes(error?.error ?? error?.code)) return;
      throw unavailable();
    },
    async readAsset(name, signal) {
      const response = await send(`/storage/v1/object/authenticated/${objectPath(name)}`, signal);
      if (!response.ok || !response.body) throw new RoomError('Saved media could not be restored from Supabase.', 502);
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_ROOM_ASSET_BYTES) throw new RoomError('A saved media file exceeds the upload limit.', 413);
          chunks.push(value);
        }
        return Buffer.concat(chunks, size);
      } finally { await reader.cancel().catch(() => {}); }
    },
  };
}
