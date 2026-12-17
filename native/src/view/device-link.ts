import type { ViewRequest, ViewReply } from '../../shared/personal-view';

// Scoped to the mounted page. This opaque label separates browser preferences.
// Only the private gateway can authorize account operations on the next request.
let device: { roomId: string; tag: string } | undefined;
export function recognizeDevice(path: string, tag: string | null) {
  const roomId = /^\/r\/([a-f0-9]{24,64})$/.exec(path)?.[1];
  device = roomId && tag && /^[a-f0-9]{32}$/.test(tag) ? { roomId, tag } : undefined;
}
export function deviceTag(roomId: string) {
  return device?.roomId === roomId ? device.tag : undefined;
}
const storageKey = (roomId: string) => 'present:linked-view:' + roomId;
export function linkKey(roomId: string) {
  if (deviceTag(roomId)) return 'account';
  try { return localStorage.getItem(storageKey(roomId)) || ''; } catch { return ''; }
}
export function saveLink(roomId: string, key: string) {
  if (key) localStorage.setItem(storageKey(roomId), key);
  else localStorage.removeItem(storageKey(roomId));
}

export async function viewPost(roomId: string, input: ViewRequest, keepalive = false): Promise<ViewReply> {
  const response = await fetch('/api/room/' + roomId + '/personal-view', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    keepalive, signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Device sync is unavailable.');
  return result;
}

// Only a deliberate Start listening can acquire a linked microphone. The new
// browser waits for the old one to stop capture. Normal handoffs drain captions first.
export async function claimListener(roomId: string, key: string, listener: string, signal: AbortSignal, stop: () => void) {
  // Only remember IDs this tab is already giving up. A second tab can inherit
  // sessionStorage, so an active voice-session ID is not proof of a stale lease.
  const pending = 'present:voice-release:' + roomId;
  const releaseId = async (id: string) => {
    try {
      const result = await viewPost(roomId, { action: 'release', key, listener: id }, true);
      if (result.listener === 'released' && sessionStorage.getItem(pending) === id) sessionStorage.removeItem(pending);
    } catch { /* A reload can interrupt even a keepalive request. Retry on the next start. */ }
  };
  signal.throwIfAborted();
  let previous: string | null = null;
  try { previous = sessionStorage.getItem(pending); } catch { /* Storage is optional. */ }
  if (previous) await releaseId(previous);

  // The transport stops capture synchronously on pagehide. Start the request in
  // that same event, before caption draining and the voice stop can be cut off.
  let mayOwn = false, releasing: Promise<void> | undefined;
  const leave = () => { if (mayOwn) void release(); };
  const release = () => {
    if (releasing) return releasing;
    window.removeEventListener('pagehide', leave);
    try { sessionStorage.setItem(pending, listener); } catch { /* Still send the release. */ }
    releasing = releaseId(listener);
    return releasing;
  };
  const call = (action: 'claim' | 'watch') => viewPost(roomId, { action, key, listener });
  const until = Date.now() + 10000;
  window.addEventListener('pagehide', leave);
  try {
    for (;;) {
      signal.throwIfAborted();
      mayOwn = true;
      const result = await call('claim');
      if (result.listener === 'granted') {
        // A pending claim can arrive at the server after the pagehide release.
        if (releasing) await releaseId(listener);
        break;
      }
      mayOwn = false;
      if (Date.now() > until) throw new Error('Voice is still reserved. Stop listening on any other device or retry here in 90 seconds.');
      await new Promise(resolve => setTimeout(resolve, 350));
    }
    signal.throwIfAborted();
  } catch (error) {
    window.removeEventListener('pagehide', leave);
    leave();
    throw error;
  }
  let busy = false, last = Date.now();
  const watch = async () => {
    if (busy || signal.aborted) return;
    busy = true;
    try {
      const result = await call('watch');
      if (result.listener !== 'granted' && !signal.aborted) stop();
      last = Date.now();
    } catch {
      if (Date.now() - last > 12000 && !signal.aborted) stop();
    } finally { busy = false; }
  };
  const timer = setInterval(watch, 1300);
  document.addEventListener('visibilitychange', watch);
  signal.addEventListener('abort', () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', watch);
  }, { once: true });
  return release;
}
