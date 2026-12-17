import { useEffect, useRef, useState } from 'react';
import type { Editor, TLPageId, TLShapeId } from 'tldraw';
import { personalViewSchema, type PersonalView, type ViewReply } from '../../shared/personal-view';
import { followCamera, readPins, type Pin, type PinMode } from './viewport';
import { deviceTag, linkKey, saveLink, viewPost } from './device-link';

type Modes = Partial<Record<TLShapeId, PinMode>>;
type Layout = PersonalView['layout'];
function readLocal(key: string) {
  try { return personalViewSchema.safeParse(JSON.parse(localStorage.getItem(key) || 'null')).data; } catch { return; }
}
function viewOf(editor: Editor) {
  const { x, y, z } = editor.getCamera(), { w, h } = editor.getViewportScreenBounds();
  return { x, y, z, w, h, page: editor.getCurrentPageId(), focus: editor.getInstanceState().isFocusMode };
}
function resume(editor: Editor, view: PersonalView['camera']) {
  if (!editor.getPage(view.page as TLPageId)) return;
  const steps = editor.getCameraOptions().zoomSteps, base = editor.getBaseZoom();
  const camera = followCamera(view, view, editor.getViewportScreenBounds(), 1, base * steps[0], base * steps.at(-1)!);
  if (!camera) return;
  if (editor.getCurrentPageId() !== view.page) editor.setCurrentPage(view.page as TLPageId);
  editor.updateInstanceState({ isFocusMode: view.focus });
  editor.setCamera(camera);
}

export function usePersonalView(editor: Editor, roomId: string, selfId: string, connected: boolean,
  local: boolean, following: boolean) {
  const account = local && deviceTag(roomId);
  const base = 'present:personal-view:' + roomId;
  const storage = base + (account ? ':' + account : local ? '' : ':' + selfId);
  const preference = storage + ':sync';
  const [saved] = useState(() => {
    const existing = readLocal(storage);
    if (existing || !account) return existing;
    // The owner-only gateway used one local namespace before account recognition.
    // Let the first owner retain it on this device without uploading it.
    try {
      const migration = base + ':migrated';
      if (localStorage.getItem(migration)) return;
      const prior = readLocal(base);
      if (prior) {
        localStorage.setItem(storage, JSON.stringify(prior));
        localStorage.setItem(migration, '1');
      }
      return prior;
    } catch { return; }
  });
  const [personal, setPersonal] = useState<Pin[]>(() => {
    if (saved) return readPins(saved.layout.pins);
    try { return readPins(JSON.parse(sessionStorage.getItem('present:pins:' + roomId + ':' + selfId) || '[]')); }
    catch { return []; }
  });
  const [modes, setModes] = useState<Modes>(() => saved?.layout.modes ?? {});
  const [sizes, setSizes] = useState<Record<string, number>>(() => saved?.layout.sizes ?? {});
  const [key, setKey] = useState(() => {
    if (!account) return local ? linkKey(roomId) : '';
    try { return localStorage.getItem(preference) === 'yes' ? 'account' : ''; } catch { return ''; }
  });
  const [status, setStatus] = useState('');
  const data = useRef({ layout: { pins: personal, sizes, modes } as Layout, following });
  data.current.following = following;
  const record = useRef<() => void>(() => {});
  const restore = useRef<() => void>(() => {});
  const loaded = useRef(false);
  useEffect(() => {
    const selectedModes = Object.fromEntries(personal.flatMap(p => modes[p.id] && modes[p.id] !== 'full' ? [[p.id, modes[p.id]!]] : []));
    const next: Layout = { pins: personal, sizes, modes: selectedModes };
    if (JSON.stringify(next) === JSON.stringify(data.current.layout)) return;
    data.current.layout = next;
    record.current();
  }, [personal, sizes, modes]);

  useEffect(() => {
    if (!connected) return;
    const deepLink = new URLSearchParams(location.search).has('focus');
    if (!loaded.current && saved && !deepLink) resume(editor, saved.camera);
    loaded.current = true;
    let camera = viewOf(editor), remoteCamera: PersonalView['camera'] = camera;
    let closed = false, revision = -1, dirtyLayout = false, dirtyCamera = false, busy = false;
    let delay: number | undefined;
    const persist = () => {
      try { localStorage.setItem(storage, JSON.stringify({ layout: data.current.layout, camera })); }
      catch { setStatus('This browser could not save the layout.'); }
    };
    const apply = (reply: ViewReply, includeCamera: boolean) => {
      if (closed || !reply.view || reply.revision === undefined) return;
      const { view } = reply;
      remoteCamera = view.camera;
      if (!dirtyLayout && revision !== reply.revision) {
        const pins = readPins(view.layout.pins).filter(p => editor.getShape(p.id));
        data.current.layout = { pins, sizes: view.layout.sizes, modes: view.layout.modes };
        setPersonal(pins); setSizes(view.layout.sizes); setModes(view.layout.modes);
      }
      revision = reply.revision;
      if (includeCamera && !data.current.following && !dirtyCamera && !deepLink) {
        resume(editor, remoteCamera);
        camera = viewOf(editor);
        dirtyCamera = false;
      }
      persist();
      setStatus(reply.conflict ? 'Pins changed on another device. The newer layout was kept.' : '');
    };
    const sync = async (includeCamera = false, flush = false) => {
      if (!key || busy || closed) return;
      busy = true;
      const sending = revision >= 0 && (dirtyLayout || dirtyCamera);
      const layout = sending && dirtyLayout ? data.current.layout : undefined;
      const position = sending && dirtyCamera ? camera : undefined;
      if (sending) { dirtyCamera = false; dirtyLayout = false; }
      try {
        const result = await viewPost(roomId, sending ? { action: 'save', key, revision, layout, camera: position }
          : { action: 'load', key }, flush);
        apply(result, includeCamera && !sending);
      } catch {
        if (closed) return;
        dirtyLayout ||= !!layout; dirtyCamera ||= !!position;
        setStatus('Saved here. Waiting to sync with your other devices.');
      } finally { busy = false; }
    };
    const queue = () => {
      clearTimeout(delay);
      delay = window.setTimeout(() => { persist(); void sync(); }, 320);
    };
    record.current = () => { dirtyLayout = true; persist(); queue(); };
    restore.current = () => { if (!data.current.following) resume(editor, remoteCamera); };
    const listen = editor.store.listen(() => {
      if (data.current.following || closed) return;
      const next = viewOf(editor);
      if (!next.w || !next.h || JSON.stringify(next) === JSON.stringify(camera)) return;
      camera = next; dirtyCamera = true; queue();
    }, { scope: 'session' });
    const flush = () => { persist(); if (dirtyCamera || dirtyLayout) void sync(false, true); };
    const wake = () => { if (document.hidden) flush(); else void sync(true); };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', wake);
    persist();
    void sync(true);
    const poll = key ? window.setInterval(() => { if (!document.hidden) void sync(); }, 3500) : undefined;
    return () => {
      closed = true; clearInterval(poll); clearTimeout(delay); listen();
      record.current = () => {};
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [connected, editor, roomId, storage, saved, key]);

  const toggleLayout = async (enabled: boolean) => {
    setBusy(true);
    try {
      if (enabled) {
        await viewPost(roomId, { action: 'enable', key: 'account', view: { layout: data.current.layout, camera: viewOf(editor) } });
        localStorage.setItem(preference, 'yes');
        setKey('account');
      } else {
        setKey('');
        localStorage.removeItem(preference);
      }
      setStatus('');
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Unable to update layout sync.');
    } finally { setBusy(false); }
  };
  const [paired, setPaired] = useState(false);
  const [code, setCode] = useState('');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const pair = async (action: 'offer' | 'join' | 'leave') => {
    setBusy(true);
    try {
      if (sessionStorage.getItem('present:voice-session:' + roomId)) throw new Error('Stop listening before changing device links.');
      if (action === 'leave') {
        saveLink(roomId, ''); setKey(''); setCode(''); setStatus(''); return;
      }
      const next = key || crypto.randomUUID();
      const reply = await viewPost(roomId, action === 'offer'
        ? { action: 'offer', key: next, view: { layout: data.current.layout, camera: viewOf(editor) } }
        : { action: 'join', code: input });
      saveLink(roomId, reply.key ?? next);
      setKey(reply.key ?? next);
      setInput(''); setCode(reply.code || ''); setStatus('');
      setPaired(action === 'join');
    } catch (error) { setStatus(error instanceof Error ? error.message : 'Could not link devices.'); }
    finally { setBusy(false); }
  };
  const controls = account && !following ? <section className="device-link device-account" aria-label="My devices">
    <div className="account-heading"><strong>My devices</strong><span>Tailscale connected</span></div>
    <p>Voice switches devices when you start listening.</p>
    <label className="view-option">
      <input type="checkbox" checked={key === 'account'} disabled={busy || !connected}
        onChange={e => void toggleLayout(e.currentTarget.checked)}/>
      Sync layout on this device
    </label>
    <p>Enable on each device to share pins, zoom and Focus Mode across your own screens.</p>
    {key && <button type="button" onClick={() => restore.current()}>Resume saved view</button>}
    {status && <p role="status">{status}</p>}
  </section> : local && !following && <details className="device-link">
    <summary>{key ? 'Linked devices' : 'Link my devices'}</summary>
    <p>Share personal pins, saved view and Focus Mode in this room. Starting voice here stops your other linked listener.</p>
    <button type="button" disabled={busy} onClick={() => void pair('offer')}>Create link code</button>
    {code && <p>Enter <strong>{code}</strong> on your other device within 5 minutes. Use once.</p>}
    {key ? <>
      <button type="button" onClick={() => restore.current()}>Resume saved view</button>
      <button type="button" disabled={busy} onClick={() => void pair('leave')}>Unlink this device</button>
    </> : <div><input inputMode="numeric" autoComplete="off" aria-label="Device link code" placeholder="8-digit code"
      value={input} onChange={event => setInput(event.target.value.replace(/\D/g, '').slice(0, 8))}/>
      <button type="button" disabled={busy || input.length !== 8} onClick={() => void pair('join')}>Link device</button></div>}
    {key && paired && !status && <p role="status">Linked. Your pins and saved view are available here.</p>}
    {status && <p role="status">{status}</p>}
  </details>;
  return { personal, setPersonal, modes, setModes, sizes, setSizes, controls };
}
