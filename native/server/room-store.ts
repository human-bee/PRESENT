import { normalizeRoomRecords } from '../shared/room-data';
import { traceRequest } from './agents/request-trace';
import { dataPath } from './data-path';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { writeDurableFile } from './durable-file';
import { join } from 'node:path';
import { TLSocketRoom, type RoomSnapshot, type TLSyncStorageTransaction } from '@tldraw/sync-core';
import type { TLRecord } from '@tldraw/tlschema';
import type { JsonObject } from '@tldraw/utils';
import { operationSchema, type RoomState } from '../shared/room';
import { DOCUMENT_ID, recordsToRoom } from '../shared/tldraw-adapter';
import { presentSchema } from '../shared/tldraw-schema';
import type { RoomListEntry } from '../shared/room-library';
import { RoomError, validRoomId } from './tldraw-errors';
import { applyDtoOperation, applyNativeMutation, deleteShapeTree, type NativeMutation } from './tldraw-operations';
import { MAX_SNAPSHOT_BYTES, readRoomSnapshot } from './tldraw-persistence';
import { BoundedSyncStorage, finiteJson, validateRecords } from './tldraw-storage';
export { RoomError, validRoomId } from './tldraw-errors';
export type { NativeMutation } from './tldraw-operations';

type Listener = (room: RoomState, requestId?: string) => void;
type Entry = { native: TLSocketRoom<TLRecord>; storage: BoundedSyncStorage; listeners: Set<Listener>; dirty: boolean; publishedClock: number; savedClock: number; expiryClock: number; nextExpiry: number; projection?: RoomState };
type Options = { directory?: string; legacyDirectory?: string; now?: () => number; debounceMs?: number; maxRooms?: number };
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const copy = <T>(value: T): T => structuredClone(value);

function openNativeSnapshot(snapshot: RoomSnapshot) {
  const storage = new BoundedSyncStorage({ snapshot });
  const native = new TLSocketRoom<TLRecord>({ storage, schema: presentSchema, clientTimeout: 30_000 });
  try {
    const records = storage.getSnapshot().documents.map(document => document.state as TLRecord);
    validateRecords(records);
    for (const record of records)
      (presentSchema.types[record.typeName] as { validate(value: unknown): TLRecord }).validate(record);
    return { native, storage };
  } catch (error) {
    native.close();
    throw error;
  }
}

export function snapshotTitle(snapshot: RoomSnapshot) {
  const document = object(snapshot.documents.find(({ state }) => state.typeName === 'document')?.state);
  return typeof document.name === 'string' ? document.name.trim().slice(0, 120) || 'Untitled room' : 'Untitled room';
}

/** Each room owns one TLSocketRoom. RoomState is a read-only projection of its records. */
export class RoomStore {
  private rooms = new Map<string, Entry>();
  private timer?: ReturnType<typeof setTimeout>;
  private directory: string;
  private legacyDirectory: string;
  private now: () => number;
  private debounceMs: number;
  private maxRooms: number;
  private history = new Map<string, { stamp: number; summary: RoomListEntry | null }>();
  constructor(options: Options = {}) {
    this.directory = options.directory ?? dataPath('tldraw');
    this.legacyDirectory = options.legacyDirectory ?? (options.directory ? join(options.directory, 'legacy') : dataPath('rooms'));
    this.now = options.now ?? Date.now;
    this.debounceMs = options.debounceMs ?? 150;
    this.maxRooms = options.maxRooms ?? 1000;
  }
  private load(id: string): Entry {
    if (!validRoomId(id)) throw new RoomError('Invalid room link.');
    const current = this.rooms.get(id);
    if (current) return current;
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const files = readdirSync(this.directory).filter(name => /^[a-f0-9]{24,64}\.json$/.test(name));
    const known = new Set([...files.map(name => name.slice(0, -5)), ...this.rooms.keys()]);
    if (this.rooms.size >= this.maxRooms || (!known.has(id) && known.size >= this.maxRooms)) throw new RoomError('This server has reached its room limit.', 503);
    const snapshot = readRoomSnapshot(this.directory, this.legacyDirectory, id);
    let opened: ReturnType<typeof openNativeSnapshot>;
    try {
      opened = openNativeSnapshot(snapshot);
    } catch { throw new RoomError('This native room could not be restored. Its saved files have been preserved.', 500); }
    const { native, storage } = opened;
    const existed = existsSync(join(this.directory, `${id}.json`));
    const entry: Entry = { native, storage, listeners: new Set(), dirty: !existed, publishedClock: storage.getClock(), savedClock: existed ? snapshot.documentClock ?? snapshot.clock ?? -1 : -1, expiryClock: -1, nextExpiry: 0 };
    storage.onChange(() => this.changed(id, entry));
    this.rooms.set(id, entry);
    storage.transaction(tx => {
      const doc = tx.get(DOCUMENT_ID);
      if (doc?.typeName !== 'document') return;
      for (const record of normalizeRoomRecords(doc, tx.values())) tx.set(record.id, record);
    });
    this.changed(id, entry);
    this.expire(id, entry);
    if (entry.dirty) this.scheduleSave();
    return entry;
  }
  hasSavedRoom(id: string) {
    return validRoomId(id) && (this.rooms.has(id) || existsSync(join(this.directory, `${id}.json`)) ||
      existsSync(join(this.legacyDirectory, `${id}.json`)));
  }
  listSavedRooms(): RoomListEntry[] {
    const candidates = new Map<string, number>();
    for (const directory of [this.directory, this.legacyDirectory]) {
      if (!existsSync(directory)) continue;
      for (const file of readdirSync(directory)) {
        if (!file.endsWith('.json') || !validRoomId(file.slice(0, -5))) continue;
        const roomId = file.slice(0, -5);
        if (!candidates.has(roomId)) candidates.set(roomId, statSync(join(directory, file)).mtimeMs);
      }
    }
    for (const [id, entry] of this.rooms) if (entry.dirty) candidates.set(id, this.now());
    const rows: RoomListEntry[] = [];
    for (const [roomId, stamp] of candidates) {
      let receipt = this.history.get(roomId);
      const entry = this.rooms.get(roomId);
      if (!receipt || receipt.stamp !== stamp || entry?.dirty) {
        try {
          const snapshot = entry?.storage.getSnapshot() ?? readRoomSnapshot(this.directory, this.legacyDirectory, roomId);
          const title = snapshotTitle(snapshot);
          const document = object(snapshot.documents.find(({ state }) => state.typeName === 'document')?.state);
          const metadata = object(object(document.meta).present);
          const hasContent = title !== 'Untitled room' || snapshot.documents.some(({ state }) => state.typeName === 'shape') ||
            ['transcript', 'events'].some(key => Array.isArray(metadata[key]) && metadata[key].length > 0);
          receipt = { stamp, summary: hasContent ? { roomId, title, local: true, savedAt: null, updatedAt: new Date(stamp).toISOString() } : null };
          this.history.set(roomId, receipt);
        } catch {
          // An older unreadable snapshot stays on disk and cannot hide the other rooms.
          continue;
        }
      }
      if (receipt.summary) rows.push(receipt.summary);
    }
    return rows;
  }
  restoreSavedRoom(id: string, snapshot: RoomSnapshot): void {
    if (!validRoomId(id)) throw new RoomError('Invalid room link.');
    if (this.hasSavedRoom(id)) return;
    const encoded = JSON.stringify(snapshot);
    if (Buffer.byteLength(encoded) > MAX_SNAPSHOT_BYTES || !Array.isArray(snapshot.documents) ||
        !Number.isSafeInteger(snapshot.documentClock ?? snapshot.clock) || (snapshot.documentClock ?? snapshot.clock ?? -1) < 0)
      throw new RoomError('The saved snapshot is invalid.', 422);
    const ids = new Set<string>(snapshot.documents.map(({ state }) => state.id));
    if (ids.size !== snapshot.documents.length || !ids.has(DOCUMENT_ID))
      throw new RoomError('The saved snapshot is missing its native document.', 422);
    let canonical: RoomSnapshot;
    try {
      const opened = openNativeSnapshot(snapshot);
      try { canonical = opened.storage.getSnapshot(); }
      finally { opened.native.close(); }
    } catch { throw new RoomError('The saved room is incompatible with this editor.', 422); }
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (readdirSync(this.directory).filter(name => /^[a-f0-9]{24,64}\.json$/.test(name)).length >= this.maxRooms)
      throw new RoomError('This server has reached its room limit.', 503);
    writeDurableFile(join(this.directory, `${id}.json`), JSON.stringify(canonical));
  }
  getTldrawRoom(id: string) { return this.load(id).native; }
  // A compact readback for acknowledged writes. Never count an optimistic
  // client edit (or a still-dirty server transaction) as a durable save.
  savedRecordDigests(id: string, keys: string[]) {
    const entry = this.load(id);
    if (entry.savedClock !== entry.storage.getClock()) return {};
    const digests: Record<string, string> = {};
    entry.storage.transaction(tx => {
      const doc = tx.get(DOCUMENT_ID);
      if (doc?.typeName !== 'document') return;
      for (const key of keys) {
        const value = doc.meta[key];
        if (value !== undefined) digests[key] = createHash('sha256').update(JSON.stringify(value)).digest('hex');
      }
    });
    return digests;
  }
  getRoomSnapshot(id: string): RoomSnapshot { return copy(this.load(id).storage.getSnapshot()); }
  getCanvasRecords(id: string): TLRecord[] { return this.getRoomSnapshot(id).documents.map(document => document.state as TLRecord); }
  getRoom(id: string): RoomState {
    const entry = this.load(id);
    this.expire(id, entry);
    if (!entry.projection) entry.projection = recordsToRoom(id, entry.storage.getSnapshot().documents.map(document => document.state as TLRecord), entry.native.getCurrentDocumentClock());
    return copy(entry.projection);
  }
  subscribeRoom(id: string, listener: Listener) {
    const entry = this.load(id); entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }
  private transact(id: string, input: unknown, actor: string, text: string, callback: (transaction: TLSyncStorageTransaction<TLRecord>) => void, requestId?: string, causalRequestId?: string): RoomState {
    if (!actor || actor.length > 100 || (requestId !== undefined && !/^[\w:.-]{1,100}$/.test(requestId))) throw new RoomError('Invalid operation identity.');
    const encoded = finiteJson(input);
    if (Buffer.byteLength(encoded) > 256_000) throw new RoomError('This operation is too large.', 413);
    const digest = createHash('sha256').update(encoded).digest('hex'), entry = this.load(id);
    this.expire(id, entry);
    let replayed = false;
    entry.storage.transaction(transaction => {
      const original = transaction.get(DOCUMENT_ID);
      if (original?.typeName !== 'document') throw new RoomError('Missing native document.', 500);
      const present = object(original.meta.present);
      const requests = new Map<string, string>(Array.isArray(present.requests) ? present.requests.filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string')) : []);
      if (requestId && requests.has(requestId)) {
        if (requests.get(requestId) !== digest) throw new RoomError('Request ID already belongs to a different operation.', 409);
        replayed = true; return;
      }
      callback(transaction);
      const document = transaction.get(DOCUMENT_ID);
      if (document?.typeName !== 'document') throw new RoomError('Missing native document.', 500);
      if (requestId) requests.set(requestId, digest);
      const events = [...(Array.isArray(present.events) ? present.events : []), { id: randomUUID(), actor, at: this.now(), text }].slice(-80);
      transaction.set(document.id, { ...document, meta: { ...document.meta, present: { ...object(document.meta.present), events, requests: [...requests].slice(-500) } as JsonObject } });
    }, { id: requestId });
    this.changed(id, entry, requestId);
    if (actor !== 'scene:preview') traceRequest('transaction_committed', { clock: entry.storage.getClock(), transactionId: requestId, replayed }, id, causalRequestId ?? requestId);
    return this.getRoom(id);
  }
  applyOperation(id: string, input: unknown, actor: string, options: { requestId?: string; causalRequestId?: string } = {}): RoomState {
    const parsed = operationSchema.safeParse(input);
    if (!parsed.success) throw new RoomError('Invalid room operation.');
    const operation = parsed.data;
    const descriptions = { put: 'Added an object', patch: 'Updated an object', increment: 'Updated widget state', remove: 'Removed an object', rename: 'Renamed the room' };
    return this.transact(id, operation, actor, descriptions[operation.type], transaction => applyDtoOperation(transaction, operation, actor, this.now()), options.requestId, options.causalRequestId);
  }
  mutateCanvas(id: string, mutation: NativeMutation, actor: string, options: { requestId?: string; causalRequestId?: string } = {}): RoomState {
    return this.transact(id, mutation, actor, 'Updated the canvas', transaction => applyNativeMutation(transaction, mutation), options.requestId, options.causalRequestId);
  }
  transactCanvas(id: string, input: unknown, actor: string, build: (records: TLRecord[]) => NativeMutation, options: { requestId?: string; causalRequestId?: string } = {}): RoomState {
    return this.transact(id, input, actor, 'Updated the canvas', transaction => applyNativeMutation(transaction, build(copy([...transaction.values()]))), options.requestId, options.causalRequestId);
  }
  private changed(id: string, entry: Entry, requestId?: string) {
    const clock = entry.storage.getClock();
    if (clock === entry.publishedClock) return;
    entry.publishedClock = clock; entry.dirty = true; entry.projection = undefined; this.scheduleSave();
    if (!entry.listeners.size) return;
    const state = entry.projection = recordsToRoom(id, entry.storage.getSnapshot().documents.map(document => document.state as TLRecord), clock);
    for (const listener of entry.listeners) try { listener(copy(state), requestId); } catch { /* A closed subscriber cannot roll back accepted work. */ }
  }
  private expire(id: string, entry: Entry) {
    const now = this.now();
    if (entry.expiryClock === entry.storage.getClock() && now < entry.nextExpiry) return;
    let nextExpiry = Infinity;
    entry.storage.transaction(transaction => {
      for (const record of transaction.values()) {
        if (record.typeName !== 'shape') continue;
        const metadata = record.type === 'present-widget' ? record.props : object(record.meta.present);
        if (metadata.pinned === true || typeof metadata.expiresAt !== 'number') continue;
        if (metadata.expiresAt <= now) deleteShapeTree(transaction, record.id);
        else nextExpiry = Math.min(nextExpiry, metadata.expiresAt);
      }
    });
    entry.expiryClock = entry.storage.getClock(); entry.nextExpiry = nextExpiry;
    this.changed(id, entry);
  }
  sweepExpired() { for (const [id, entry] of this.rooms) this.expire(id, entry); }
  private scheduleSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try { this.flush(); } catch { console.error('Native room save failed; pending changes will be retried.'); this.scheduleSave(); }
    }, this.debounceMs);
    this.timer.unref();
  }
  flush() {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    for (const [id, entry] of this.rooms) {
      if (!entry.dirty && entry.savedClock === entry.storage.getClock()) continue;
      writeDurableFile(join(this.directory, `${id}.json`), JSON.stringify(entry.storage.getSnapshot()));
      entry.dirty = false; entry.savedClock = entry.storage.getClock();
    }
  }
  close() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined; this.flush();
    for (const entry of this.rooms.values()) entry.native.close();
    this.rooms.clear();
  }
}

const store = new RoomStore();
export const getRoom = (id: string) => store.getRoom(id);
export const getTldrawRoom = (id: string) => store.getTldrawRoom(id);
export const getRoomSnapshot = (id: string) => store.getRoomSnapshot(id);
export const savedRecordDigests = (id: string, keys: string[]) => store.savedRecordDigests(id, keys);
export const savedRooms = () => store.listSavedRooms();
export const hasSavedRoom = (id: string) => store.hasSavedRoom(id);
export const restoreSavedRoom = (id: string, snapshot: RoomSnapshot) => store.restoreSavedRoom(id, snapshot);
export const getCanvasRecords = (id: string) => store.getCanvasRecords(id);
export const applyOperation = (id: string, operation: unknown, actor: string, options?: { requestId?: string; causalRequestId?: string }) => store.applyOperation(id, operation, actor, options);
export const mutateCanvas = (id: string, mutation: NativeMutation, actor: string, options?: { requestId?: string; causalRequestId?: string }) => store.mutateCanvas(id, mutation, actor, options);
export const transactCanvas = (id: string, input: unknown, actor: string, build: (records: TLRecord[]) => NativeMutation, options?: { requestId?: string; causalRequestId?: string }) => store.transactCanvas(id, input, actor, build, options);
export const subscribeRoom = (id: string, listener: Listener) => store.subscribeRoom(id, listener);
export const sweepExpired = () => store.sweepExpired();
export const closeRoomStore = () => store.close();
export const flushRoomStore = () => store.flush();
