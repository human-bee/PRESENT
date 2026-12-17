import { useEffect, useRef, useState } from 'react';
import { Icon } from '../icons';
import './guests.css';

type Role = 'viewer' | 'editor';
type Guest = { id: string; role: Role; login?: string; createdAt: number; link?: string };
type List = { guests: Guest[]; created?: string; media?: string };
const dashboard = 'https://console.tailscale.com/admin/machines';

async function guests(input?: object): Promise<List> {
  const response = await fetch('/api/private-guests', input ? {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  } : { cache: 'no-store' });
  const result = await response.json();
  if (!response.ok || !Array.isArray(result.guests)) throw Error(result.error || 'Guest access is unavailable.');
  return result;
}

export function GuestInvites({ link, close }: { link: string; close(): void }) {
  const [role, setRole] = useState<Role>('viewer');
  const [rows, setRows] = useState<Guest[]>([]);
  const [message, setMessage] = useState(''), [fallback, setFallback] = useState('');
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  useEffect(() => {
    let active = true;
    async function refresh() {
      if (document.hidden || busy) return;
      const next = ++version.current;
      try {
        const result = await guests();
        if (active && next === version.current) setRows(result.guests);
      } catch { if (active && next === version.current) setMessage('Couldn’t refresh access. Reopen Invite to retry.'); }
    }
    void refresh();
    const interval = setInterval(refresh, 5000);
    return () => { active = false; clearInterval(interval); };
  }, [busy]);
  async function copy(url: string) {
    setFallback('');
    try { await navigator.clipboard.writeText(url); setMessage(url === link ? 'Room link copied.' : 'Guest link copied. Share it with one person.'); }
    catch { setFallback(url); setMessage('Select and copy this link.'); }
  }
  async function change(id?: string) {
    if (busy) return;
    version.current++;
    setBusy(true); setMessage(''); setFallback('');
    try {
      const result = await guests(id ? { action: 'revoke', id } : { action: 'invite', role });
      setRows(result.guests);
      if (id) setMessage(result.media === 'pending' ? 'Room access revoked. Call removal is pending.' :
        result.media === 'failed' ? 'Room access revoked. Call removal failed.' : 'Room access revoked.');
      else {
        const url = result.guests.find(row => row.id === result.created)?.link;
        if (url) await copy(url);
        else setMessage('Refresh Invite to check the new link.');
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Couldn’t change guest access.'); }
    finally { setBusy(false); }
  }
  return <aside className="access-panel guest-invites overlay" aria-label="Room panel">
    <header><h2>Invite</h2><button type="button" aria-label="Close room panel" onClick={close}>×</button></header>
    <section>
      <div className="guest-line"><strong>Room link</strong><button type="button" onClick={() => void copy(link)}>Copy room link</button></div>
      <p>For people who already have access.</p>
    </section>
    <section>
      <h3>Invite a guest</h3>
      <p>First time? Open <a href={dashboard} target="_blank" rel="noreferrer">Tailscale ↗</a> and share Mini-Bee using a single-use invite. Once they accept, send the guest link.</p>
      <div className="guest-roles" role="group" aria-label="Guest permission">
        <button type="button" aria-pressed={role === 'viewer'} onClick={() => setRole('viewer')}>Viewer</button>
        <button type="button" aria-pressed={role === 'editor'} onClick={() => setRole('editor')}>Editor</button>
      </div>
      <p>{role === 'viewer' ? 'Can explore every page and listen to calls.' : 'Can edit every page and use their mic and camera.'} Shared history is visible. Codex and your personal layout stay private.</p>
      <button type="button" className="make-guest" disabled={busy} onClick={() => void change()}><Icon name="plus" size={16}/>Create &amp; copy guest link</button>
      <p>One Tailscale account per link. Access lasts until revoked.</p>
      {message && <div className="guest-result" role="status">{message}</div>}
      {fallback && <input readOnly onFocus={e => e.target.select()} value={fallback} aria-label="Copy invitation"/>}
    </section>
    {!!rows.length && <section>
      <h3>Guest access</h3>
      <ul>{rows.map(row => <li key={row.id}>
        <span><strong>{row.login || 'Waiting to join'}</strong><small>{row.role === 'editor' ? 'Editor' : 'Viewer'} · {row.login ? 'Joined' : 'Link ' + row.id.slice(0, 5)}</small></span>
        {row.link && <button type="button" onClick={() => void copy(row.link!)}>Copy</button>}
        <button type="button" disabled={busy} onClick={() => void change(row.id)}>Revoke</button>
      </li>)}</ul>
      <p>Revoking ends room access. To remove the machine share too, use <a href={dashboard} target="_blank" rel="noreferrer">Tailscale ↗</a>.</p>
    </section>}
  </aside>;
}
