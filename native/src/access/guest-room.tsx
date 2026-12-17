import { useEffect, useState } from 'react';
import { useValue } from 'tldraw';
import type { RoomGrant } from '../../shared/room-access';
import { Canvas } from '../canvas';
import { useRoom } from '../room-client';
import { useCompactControls } from '../use-compact-controls';
import { useMedia } from '../media/use-media';
import { CanvasMediaProvider } from '../media/media-context';
import { RoomAudio, TrackVideo } from '../media/media-elements';
import { ViewControls } from '../view/view-controls';
import { useViewerControls } from './viewer';
import { watchRoomAccess } from './watch-access';
import { RoomAccessError } from './client';
import './guests.css';

export function GuestAccess({ initialGrant, token }: { initialGrant?: RoomGrant; token: string }) {
  const [grant, setGrant] = useState(initialGrant);
  const [name, setName] = useState(() => {
    try { return initialGrant && sessionStorage.getItem('present:guest:' + initialGrant.userId) || ''; }
    catch { return ''; }
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [ended, setEnded] = useState(false);
  useEffect(() => {
    if (!grant) return;
    return watchRoomAccess(grant, () => { setGrant(undefined); setEnded(true); }, {
      createEvents: () => new EventSource('/api/private-guests/events'),
      async check(_, signal) {
        const response = await fetch('/api/profile', { signal, cache: 'no-store' });
        if (response.status === 403 || (response.ok && (await response.json()).grant?.userId !== grant.userId)) {
          throw new RoomAccessError(403, 'Access ended.');
        }
      },
    });
  }, [grant]);
  async function join() {
    if (busy || !token) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/private-guests/join', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'join', token }) });
      const result = await response.json();
      if (!response.ok || !result.grant) throw Error(result.error || 'Unable to join this room.');
      try { sessionStorage.setItem('present:guest:' + result.grant.userId, name.trim()); } catch { /* Memory only. */ }
      setGrant(result.grant);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try the guest link again.'); }
    finally { setBusy(false); }
  }
  if (grant) return <GuestCanvas grant={grant} name={name.trim() || 'Guest'}/>;
  return <main className="access-entry guest-entry"><section className="access-card">
    <img src="/orbit.svg" alt="PRESENT"/>
    <h1>{ended ? 'Access ended' : token ? 'Join the room' : 'Invitation required'}</h1>
    {ended || !token ? <p>Ask the host for a new guest link.</p> : <>
      <p>This single-use link gives your current Tailscale account access until the host revokes it. The host will see your Tailscale login.</p>
      <form onSubmit={e => { e.preventDefault(); void join(); }}>
        <label>Display name<input maxLength={48} placeholder="Guest" value={name} onChange={e => setName(e.target.value)}/></label>
        <button disabled={busy}>{busy ? 'Joining…' : 'Join room'}</button>
      </form>
    </>}
    {error && <p role="alert">{error}</p>}
  </section></main>;
}

// Guests share the native editor and the call. No owner tools, device link,
// local draft store or assistant session are mounted in this view.
function GuestCanvas({ grant, name }: { grant: RoomGrant; name: string }) {
  const viewer = grant.role === 'viewer';
  useViewerControls(viewer);
  const { compact, roomRoot } = useCompactControls(true);
  const room = useRoom(grant.roomId, name, grant, true);
  const media = useMedia(grant.roomId, room.selfId, name);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const dark = useValue('guest theme', () => room.editor?.user.getIsDarkMode() ?? false, [room.editor]);
  const focus = useValue('guest focus', () => room.editor?.getInstanceState().isFocusMode ?? false, [room.editor]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 4500);
    return () => clearTimeout(timer);
  }, [message]);
  return <div ref={roomRoot} className="present-room guest-room" data-viewer={viewer || undefined} data-theme={dark ? 'dark' : 'light'}
    data-focus-mode={focus || undefined} data-compact={compact || undefined}>
    <CanvasMediaProvider media={viewer ? { participants: media.participants, status: media.status } : media}>
      <Canvas compact={compact} focusMode={focus} sync={room.sync} viewChannel={room.viewChannel}
        roomId={grant.roomId} selfId={room.selfId} onMount={room.setEditor} act={room.actWidget} onError={setMessage}/>
    </CanvasMediaProvider>
    <RoomAudio participants={media.participants}/>
    {room.editor && <ViewControls local={false} editor={room.editor} roomId={grant.roomId} channel={room.viewChannel}
      selfId={room.selfId} connected={room.connected} open={open} setOpen={setOpen} notify={setMessage}/>}
    <div className="guest-bar overlay">
      <span className="guest-role" role="status">{!room.connected ? 'Connecting…' : viewer ? 'View only' : 'Editor'}</span>
      {media.status === 'connected' ? <>
        {!viewer && <>
          <button aria-label={media.mic ? 'Mute' : 'Turn mic on'} aria-pressed={media.mic} onClick={() => void media.toggleMic()}>{media.mic ? 'Mute' : 'Mic off'}</button>
          <button aria-label={media.camera ? 'Turn camera off' : 'Turn camera on'} aria-pressed={media.camera} onClick={() => void media.toggleCamera()}>{media.camera ? 'Camera on' : 'Camera off'}</button>
        </>}
        <button onClick={() => media.disconnect()}>Leave call</button>
      </> : <button disabled={!room.connected || media.status === 'connecting'} onClick={() => void media.connect()}>
        {media.status === 'connecting' ? 'Joining…' : viewer ? 'Listen to call' : 'Join call'}
      </button>}
    </div>
    <div className="guest-cameras">{media.participants.map(p => p.camera && p.stream &&
      <div key={p.id} title={p.name}><TrackVideo stream={p.stream} mirrored={p.isLocal}/></div>)}</div>
    {(message || media.error) && <div role="status" className="guest-notice">{message || media.error}</div>}
  </div>;
}
