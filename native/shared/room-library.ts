export type RoomVersion = {
  hash: string;
  title: string;
  savedAt: string;
  revision: number;
};

export type RoomListEntry = {
  roomId: string;
  title: string;
  updatedAt: string;
  savedAt: string | null;
  local: boolean;
};

export type RoomList = {
  rooms: RoomListEntry[];
  cloud: 'ready' | 'unconfigured' | 'unavailable';
};

export function canonicalRoomJson(value: unknown) {
  return JSON.stringify(value, (_key, child) =>
    child && typeof child === 'object' && !Array.isArray(child)
      ? Object.fromEntries(Object.keys(child).sort().map(key => [key, child[key]])) : child);
}

export function canvasCheckpoint(records: Iterable<{ id: string; typeName: string }>) {
  const visible = [...records].filter(record => ['shape', 'binding', 'asset', 'page'].includes(record.typeName));
  return canonicalRoomJson(visible.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
