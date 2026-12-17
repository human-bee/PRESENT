import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { supabaseRecords } from './room-records-cloud';
import { dataPath } from './data-path';

// Private records never enter the native document, room snapshots or presence.
// Room and owner come from an authorized server handler, never a browser query.
export type Address = {
  room: string;
  owner: string;
  kind: 'thread' | 'view' | 'attempt';
  id: string;
};
export type Stored = { version: number; value: unknown };
export interface RoomRecords {
  get(key: Address): Promise<Stored | undefined>;
  // expected=null means insert if absent. An expired reservation counts as absent.
  put(key: Address, expected: number | null, value: unknown, lifetimeMs?: number): Promise<boolean>;
  sweep(): Promise<void>;
}

const parts = (key: Address) => [key.room, key.owner, key.kind, key.id] as const;
const match = 'room_id=? AND owner_id=? AND kind=? AND entity_id=?';

export class LocalRoomRecords implements RoomRecords {
  private db: DatabaseSync;
  private query;
  private create;
  private change;
  private prune;
  constructor(directory: string, private now = Date.now) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'room-records.sqlite');
    this.db = new DatabaseSync(path, { timeout: 1500 });
    chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA synchronous=FULL;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS room_records (
        room_id TEXT NOT NULL, owner_id TEXT NOT NULL, kind TEXT NOT NULL, entity_id TEXT NOT NULL,
        version INTEGER NOT NULL, body TEXT NOT NULL, expires_at INTEGER,
        PRIMARY KEY(room_id,owner_id,kind,entity_id)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS room_expiry ON room_records(expires_at) WHERE expires_at IS NOT NULL;
    `);
    this.query = this.db.prepare(`SELECT version,body FROM room_records WHERE ${match} AND (expires_at IS NULL OR expires_at>?)`);
    this.create = this.db.prepare(`INSERT INTO room_records VALUES(?,?,?,?,0,?,?)
      ON CONFLICT(room_id,owner_id,kind,entity_id) DO UPDATE SET
        version=0,body=excluded.body,expires_at=excluded.expires_at WHERE room_records.expires_at<=?`);
    this.change = this.db.prepare(`UPDATE room_records SET version=version+1,body=?,expires_at=?
      WHERE ${match} AND version=? AND (expires_at IS NULL OR expires_at>?)`);
    this.prune = this.db.prepare('DELETE FROM room_records WHERE expires_at<=?');
    this.prune.run(this.now());
  }
  async get(key: Address) {
    const row = this.query.get(...parts(key), this.now());
    return row ? { version: Number(row.version), value: JSON.parse(String(row.body)) as unknown } : undefined;
  }
  async put(key: Address, expected: number | null, value: unknown, lifetimeMs?: number) {
    const now = this.now(), expiry = lifetimeMs === undefined ? null : now + lifetimeMs;
    const body = JSON.stringify(value);
    const result = expected === null
      ? this.create.run(...parts(key), body, expiry, now)
      : this.change.run(body, expiry, ...parts(key), expected, now);
    return result.changes === 1;
  }
  async sweep() { this.prune.run(this.now()); }
  close() { this.db.close(); }
}

let current: { directory: string; records: RoomRecords & { close?(): void } } | undefined;
export function closeRoomRecords() {
  current?.records.close?.();
  current = undefined;
}
export function roomRecords(): RoomRecords {
  const directory = dataPath();
  if (current?.directory !== directory) {
    closeRoomRecords();
    const driver = process.env.PRESENT_ROOM_RECORDS ?? 'local';
    if (driver !== 'local' && driver !== 'supabase') throw Error('Unknown room record provider.');
    current = { directory, records: driver === 'supabase' ? supabaseRecords(process.env) : new LocalRoomRecords(directory) };
  }
  return current.records;
}

// The server's existing sweep also runs while no widget is open. It must
// collect expired rows after restart even if the original thread is never read.
export async function expireRoomRecords() {
  if (current || existsSync(dataPath('room-records.sqlite')) || process.env.PRESENT_ROOM_RECORDS === 'supabase') await roomRecords().sweep();
}

// Import lazily on the first authorized read. A crash between commit and
// removal must not replace a newer value or silently drop an unreadable file.
export async function readPrivate<T>(key: Address, parse: (value: unknown) => T, legacy: string) {
  const records = roomRecords();
  let stored = await records.get(key);
  if (!stored && existsSync(legacy)) {
    const value = parse(JSON.parse(readFileSync(legacy, 'utf8')));
    await records.put(key, null, value);
    stored = await records.get(key);
    if (!stored) throw Error('Could not verify the imported room record.');
  }
  if (!stored) return;
  const value = parse(stored.value);
  if (existsSync(legacy) && JSON.stringify(value) === JSON.stringify(parse(JSON.parse(readFileSync(legacy, 'utf8'))))) {
    try { unlinkSync(legacy); } catch { /* A concurrent read may have finished the import. */ }
  }
  return { version: stored.version, value };
}
