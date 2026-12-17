import { useCallback, useEffect, useRef, useState } from 'react';
import { mergeTurns, type ThreadRef, type VisibleTurn } from '../../shared/thread-feed';
import type { WorkspaceReply, ThreadEntry } from '../../shared/codex-workspace';

type State = {
  status: WorkspaceReply['status'] | 'connecting' | 'stale';
  turns: VisibleTurn[];
  cursor?: string;
  title?: string;
  thread?: ThreadEntry;
  controls?: WorkspaceReply['controls'];
  lastActivity?: number;
  message?: string;
  at?: number;
};
const empty: State = { status: 'connecting', turns: [] };
const offline: WorkspaceReply = { status: 'disconnected', message: 'Codex is disconnected. Retrying…' };
const denied: WorkspaceReply = { status: 'unauthorized', message: 'Private room access was denied. Reopen this room from the owner account.' };
const unknown: WorkspaceReply = { status: 'unverifiable', message: 'Could not verify this conversation.' };
const same = (a: ThreadRef, b: ThreadEntry | undefined) => a.host === b?.host && a.threadId === b?.id;

async function post(roomId: string, ref: ThreadRef, signal: AbortSignal, cursor?: string) {
  return fetch('/api/codex-workspace', {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId, ...ref, action: cursor ? 'turns' : 'watch', cursor }),
  });
}
export function useThreadFeed(roomId: string, ref: ThreadRef, searching: boolean) {
  const [state, set] = useState<State>(empty);
  const [attempt, retry] = useState(0);
  const [older, loading] = useState(false);
  const [pageError, pageIssue] = useState('');
  const stream = useRef<AbortController | null>(null);
  const { host, threadId } = ref;
  const refresh = useCallback(() => {
    pageIssue('');
    retry((n) => n + 1);
  }, []);
  useEffect(() => {
    const scope = new AbortController();
    stream.current = scope;
    const expired = () => scope.signal.aborted;
    let pending: AbortController | undefined,
      last = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function fail(r: WorkspaceReply) {
      if (expired()) return;
      if (r.status === 'disconnected') {
        set((s) => ({ ...s, status: 'disconnected', message: r.message }));
        timer = setTimeout(run, 3200);
      } else {
        // Authorization or identity changed. Never leave a private snapshot visible.
        set({ ...empty, status: r.status, message: r.message });
        scope.abort();
      }
    }
    async function run() {
      if (expired()) return;
      pending = new AbortController();
      last = Date.now();
      try {
        const res = await post(roomId, { host, threadId }, AbortSignal.any([pending.signal, scope.signal]));
        if (res.status === 401 || res.status === 403) return fail(denied);
        if (!res.ok || !res.body) return fail(offline);
        if (!res.headers.get('content-type')?.includes('application/x-ndjson')) return fail(unknown);
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '',
          received = false;
        while (!expired()) {
          const chunk = await reader.read();
          if (expired()) return;
          if (chunk.done) break;
          buffer += chunk.value;
          const lines = buffer.split('\n');
          buffer = lines.pop()!;
          for (const line of lines) {
            if (!line.trim()) continue;
            const r: WorkspaceReply = JSON.parse(line);
            if (r.status !== 'verified') return fail(r);
            if (!same({ host, threadId }, r.thread) || (!received && !r.page)) return fail(unknown);
            received = true;
            last = Date.now();
            const at = last;
            set((s) => {
              const head = r.page?.turns[0];
              const activity =
                head &&
                (head.id !== s.turns[0]?.id ||
                  head.items.length !== s.turns[0]?.items.length ||
                  head.items.at(-1)?.text !== s.turns[0]?.items.at(-1)?.text);
              const next = {
                ...s,
                status: 'verified' as const,
                message: undefined,
                title: r.thread!.title,
                at,
                thread: r.thread,
                controls:
                  r.controls && (!s.controls || r.controls.revision >= s.controls.revision) ? r.controls : s.controls,
                lastActivity: activity
                  ? s.at || (head.startedAt && at - head.startedAt * 1000 < 30000)
                    ? at
                    : undefined
                  : s.lastActivity,
              };
              if (!r.page) return next;
              const { turns, cursor } = r.page;
              // If the head no longer intersects our history, start from a new
              // cursor instead of presenting disconnected pages as contiguous.
              const overlaps = turns.some((t) => s.turns.some((p) => p.id === t.id));
              if (!overlaps || !cursor) return { ...next, turns, cursor };
              return {
                ...next,
                turns: mergeTurns(s.turns, turns),
                cursor: s.turns.length > turns.length ? s.cursor : cursor,
              };
            });
          }
        }
        if (!received || buffer.trim()) return fail(offline);
        if (!expired()) timer = setTimeout(run, 250);
      } catch {
        fail(offline);
      }
    }
    const wake = () => {
      if (!document.hidden) refresh();
    };
    const tick = setInterval(() => {
      if (expired()) return;
      const elapsed = Date.now() - last;
      if (elapsed > 8500)
        set((s) => (s.status === 'verified' ? { ...s, status: 'stale', message: 'Last sync is old. Checking Codex…' } : s));
      if (elapsed > 28000) pending?.abort();
    }, 2000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    void run();
    return () => {
      scope.abort();
      clearTimeout(timer);
      clearInterval(tick);
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [roomId, host, threadId, attempt, refresh]);

  const more = useCallback(async () => {
    const cursor = state.cursor,
      scope = stream.current;
    if (!cursor || older || !scope || scope.signal.aborted || state.status !== 'verified') return;
    loading(true);
    pageIssue('');
    try {
      const res = await post(
        roomId,
        { host, threadId },
        AbortSignal.any([scope.signal, AbortSignal.timeout(25000)]),
        cursor,
      );
      const r: WorkspaceReply = res.status === 401 || res.status === 403 ? denied : await res.json();
      if (scope.signal.aborted) return;
      if (r.status === 'unauthorized') {
        set({ ...empty, status: r.status, message: r.message });
        scope.abort();
        return;
      }
      if (!res.ok || r.status !== 'verified' || !same({ host, threadId }, r.thread) || !r.page || r.page.cursor === cursor)
        throw Error();
      set((s) =>
        s.cursor !== cursor ? s : { ...s, turns: mergeTurns(s.turns, r.page!.turns, true), cursor: r.page!.cursor },
      );
    } catch {
      if (!scope.signal.aborted) pageIssue('Older history could not be checked.');
    } finally {
      loading(false);
    }
  }, [roomId, host, threadId, older, state.cursor, state.status]);
  useEffect(() => {
    if (!searching || pageError || older || !state.cursor || state.status !== 'verified') return;
    const timer = setTimeout(() => void more(), 350);
    return () => clearTimeout(timer);
  }, [searching, pageError, older, state.cursor, state.status, more]);
  const updateControls = useCallback(
    (controls: NonNullable<WorkspaceReply['controls']>) =>
      set((s) =>
        s.status === 'verified' && (!s.controls || s.controls.revision <= controls.revision) ? { ...s, controls } : s,
      ),
    [],
  );
  return { ...state, more, older, pageError, refresh, updateControls };
}
