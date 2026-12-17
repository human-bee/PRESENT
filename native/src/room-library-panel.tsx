import { useEffect, useState } from 'react';
import { canvasCheckpoint, type RoomList, type RoomListEntry, type RoomVersion } from '../shared/room-library';
import type { Editor } from 'tldraw';
import { navigateToRoom } from './identity';
import { Icon } from './icons';

async function roomLibraryRequest<T>(action = '', payload?: { roomId: string; expectedCanvas?: string; version?: string }, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/room-library${action}`, {
    signal,
    ...(payload && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The room library could not finish the request.');
  return result as T;
}

export async function saveRoomToSupabase(roomId: string, records: Iterable<{ id: string; typeName: string }>) {
  const bytes = new TextEncoder().encode(canvasCheckpoint(records));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const expectedCanvas = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return roomLibraryRequest<RoomListEntry>('/save', { roomId, expectedCanvas });
}
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function RoomLibraryPanel({ currentRoomId, close }: { currentRoomId: string; close: () => void }) {
  const [library, setLibrary] = useState<RoomList>();
  const [openRoomId, setOpenRoomId] = useState('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    void roomLibraryRequest<RoomList>('', undefined, abort.signal).then(setLibrary).catch(error => {
      if (!abort.signal.aborted) setError(error.message);
    });
    return () => abort.abort();
  }, []);
  async function open(room: RoomListEntry) {
    if (openRoomId) return;
    setOpenRoomId(room.roomId);
    setError('');
    try {
      const result = await roomLibraryRequest<{ roomId: string }>('/open', { roomId: room.roomId });
      if (result.roomId !== room.roomId) throw new Error('The saved room link could not be verified.');
      navigateToRoom(room.roomId);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'This room could not be opened.');
      setOpenRoomId('');
    }
  }
  const rooms = library?.rooms.filter(room => room.title.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  return (
    <section className="popover connections-panel overlay" aria-label="Previous rooms">
      <header className="connections-heading">
        <h2>Previous rooms</h2>
        <button type="button" aria-label="Close previous rooms" onClick={close}><Icon name="close" size={16}/></button>
      </header>
      {!library && !error && <p role="status">Loading previous rooms…</p>}
      {library?.cloud === 'unavailable' && <p role="status">Supabase is temporarily unavailable. You can still open rooms saved on this computer.</p>}
      {library?.cloud === 'unconfigured' && <p>These rooms are saved on this computer.</p>}
      {error && <p role="alert">{error}</p>}
      {library && library.rooms.length > 6 && <label className="connection-form">Find a room<input value={query} onChange={event => setQuery(event.target.value)} type="search"/></label>}
      {library && !rooms.length && <p>{query ? 'No rooms match this search.' : 'Your rooms will appear here after you make changes or save them.'}</p>}
      {rooms.length > 0 && <ul className="connection-app-list room-library-list">
        {rooms.map(room => <li key={room.roomId}>
          <div>
            <strong>{room.title}</strong>
            <small>
              {room.savedAt ? 'Saved to Supabase' : 'Saved on this computer'} · <time dateTime={room.savedAt ?? room.updatedAt}>{date.format(new Date(room.savedAt ?? room.updatedAt))}</time>
            </small>
          </div>
          {room.roomId === currentRoomId ? <small>Current room</small>
            : <button type="button" disabled={Boolean(openRoomId)} aria-label={`Open ${room.title}`} onClick={() => void open(room)}>
              {openRoomId === room.roomId ? 'Opening…' : 'Open'}
            </button>}
        </li>)}
      </ul>}
    </section>
  );
}

export function VersionHistory({ roomId, editor, connected, close }: {
  roomId: string; editor: Editor | null; connected: boolean; close: () => void;
}) {
  const [versions, setVersions] = useState<RoomVersion[]>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState('');
  const [saved, setSaved] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    void roomLibraryRequest<{ versions: RoomVersion[] }>(
      `/versions?roomId=${encodeURIComponent(roomId)}`, undefined, abort.signal,
    ).then(result => {
      if (!abort.signal.aborted) setVersions(result.versions);
    }).catch(error => {
      if (!abort.signal.aborted) setError(error.message);
    });
    return () => abort.abort();
  }, [roomId, refresh]);
  async function update(version?: RoomVersion) {
    if (!editor || !connected || working) return;
    setWorking(version?.hash ?? 'save');
    setError('');
    setSaved(false);
    try {
      if (version) {
        const restored = await roomLibraryRequest<{ roomId: string }>('/restore', { roomId, version: version.hash });
        if (!/^[a-f0-9]{32}$/.test(restored.roomId) || restored.roomId === roomId)
          throw new Error('This copy could not be verified.');
        navigateToRoom(restored.roomId);
        return;
      }
      await saveRoomToSupabase(roomId, Object.values(editor.store.getStoreSnapshot('document').store));
      setSaved(true);
      setRefresh(value => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The version could not be saved.');
    } finally { setWorking(''); }
  }
  return <section className="popover connections-panel overlay version-history" aria-label="Version history">
    <header className="connections-heading">
      <h2>Version history</h2>
      <button type="button" aria-label="Close version history" onClick={close}><Icon name="close" size={17}/></button>
    </header>
    <section className="connection-section">
      <p>Save the synced board, media, activities and captions to Supabase. Restoring opens a new room and keeps this one intact.</p>
      <button type="button" className="connection-primary" disabled={!connected || !!working || !editor}
        onClick={() => void update()}>{working === 'save' ? 'Saving…' : 'Save version'}</button>
      {saved && <small role="status">Current version saved.</small>}
    </section>
    {error && <p role="alert">{error}</p>}
    {!versions && !error && <p role="status">Loading versions…</p>}
    {versions?.length === 0 && <p>No versions saved yet.</p>}
    {versions && versions.length > 0 && <ul className="connection-app-list room-library-list">
      {versions.map(version => <li key={version.hash}>
        <div><strong>{version.title}</strong>
          <small>{new Date(version.savedAt).toLocaleString()} · Revision {version.revision}</small>
        </div>
        <button type="button" disabled={!!working || !connected} onClick={() => void update(version)}>
          {working === version.hash ? 'Opening…' : 'Restore as copy'}
        </button>
      </li>)}
    </ul>}
  </section>;
}
