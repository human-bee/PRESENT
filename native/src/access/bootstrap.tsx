import { useEffect, useState } from 'react';
import { App } from '../app';
import { Playbook } from '../playbook/playbook';
import type { RoomGrant } from '../../shared/room-access';
import { GuestAccess } from './guest-room';
import { JoinRoom, roomAccessClient, takeRoomInvite } from './room-access';
import { recognizeDevice } from '../view/device-link';
import { setPrivateRoom, setSignedParticipant } from '../identity';
import { watchRoomAccess } from './watch-access';
import { missingProductionLicense } from './license-readiness';
import './room-access.css';
const initialInvite = takeRoomInvite();
export function AccessApp() {
  const [profile, setProfile] = useState<'local' | 'invite' | 'guest'>(), [grant, setGrant] = useState<RoomGrant>();
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const admit = (value: RoomGrant) => {
    const path = `/r/${value.roomId}`;
    const focus = location.pathname === path ? new URLSearchParams(location.search).get('focus') : null;
    setSignedParticipant(value.userId);
    history.replaceState({}, '', `${path}${focus ? `?focus=${encodeURIComponent(focus)}` : ''}`);
    setGrant(value); setError('');
  };
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch('/api/profile'); if (!response.ok) throw new Error('Unable to load the room profile.');
        const result = await response.json();
        if (!active) return;
        if (result.profile === 'guest') {
          if (location.pathname !== '/r/' + result.roomId) throw new Error('Use the exact room link from your host.');
          setProfile('guest'); setGrant(result.grant); return;
        }
        if (!['local', 'invite'].includes(result.profile)) throw new Error('Invalid server profile.');
        setPrivateRoom(result.profile === 'local' ? result.privateRoom : undefined);
        recognizeDevice(location.pathname, result.profile === 'local' ? response.headers.get('X-Present-Device') : null);
        setProfile(result.profile);
        const id = /^\/r\/([a-f0-9]{48})$/.exec(location.pathname)?.[1];
        if (result.profile === 'invite' && id && !initialInvite) {
          const value = await roomAccessClient.get(id);
          if (active) admit(value);
        }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : 'Room unavailable.'); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!grant || profile !== 'invite') return;
    return watchRoomAccess(grant, () => { setGrant(undefined); setSignedParticipant(undefined); setError('Your room access has ended. Ask the owner for help.'); });
  }, [grant, profile]);
  if (missingProductionLicense(import.meta.env.PROD, location.hostname, import.meta.env.VITE_TLDRAW_LICENSE_KEY)) return <main className="access-entry" data-testid="canvas-license-missing"><div className="access-card"><img src="/mark.svg" alt=""/><h1>PRESENT is online.</h1><p role="alert">Canvas setup is incomplete: this deployment needs a valid tldraw license.</p><p>The operator must configure <code>VITE_TLDRAW_LICENSE_KEY</code> and rebuild the app before this room can open.</p><a href="https://tldraw.dev/community/license" target="_blank" rel="noreferrer">License setup</a></div></main>;
  if (loading) return <main className="access-entry" role="status">Opening PRESENT…</main>;
  if (profile === 'guest') return <GuestAccess initialGrant={grant} token={initialInvite}/>;
  if (profile === 'local') return location.pathname === '/playbook' ? <Playbook/> : <App/>;
  if (profile === 'invite' && grant) return <App key={grant.roomId} accessGrant={grant} onAccessLeave={() => { setGrant(undefined); history.replaceState({}, '', '/'); }} onRoomOpen={async roomId => admit(await roomAccessClient.get(roomId))}/>;
  return <main className="access-entry"><div className="access-card"><img src="/mark.svg" alt=""/><h1>Make room.</h1><p>A shared canvas for your people.</p>{error && <p role="alert">{error}</p>}{profile === 'invite' ? <JoinRoom initialInvite={initialInvite} onJoined={admit}/> : <button onClick={() => location.reload()}>Try again</button>}</div></main>;
}
