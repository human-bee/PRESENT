import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { codexThreadLink, exactThreadId, historyRowSchema, matchesRequest, requestTitle, threadCheckSchema, type HistoryRow, type ThreadCheck } from '../../shared/feature-request';
import type { DogfoodSession } from '../voice/dogfood-session';
import type { Drafts, FeatureDraft } from './use-feature-requests';
import type { Editor } from 'tldraw';
import { currentBoard, requestRows } from './request-board';
import { feedbackPost } from './use-retests';

export type Check = ThreadCheck | { status: 'checking'; message: string; name?: string };
export function threadIdFor(entry: FeatureDraft) {
  return entry.receipt?.threadId ?? entry.destination?.threadId;
}

export function findRequests(entries: FeatureDraft[], query: string, checks: Record<string, Check>) {
  return entries.filter(e => matchesRequest(exactThreadId(query) ?? query, e.title, e.text, e.id, e.destination?.title, threadIdFor(e), checks[e.id]?.name));
}

// A receipt may arrive while the tab is closed or another tab owns the send.
// Never rebuild drafts from the shared shape or overwrite newer human edits.
export function mergeHistory(state: Drafts, rows: HistoryRow[]): Drafts {
  const byId = new Map(rows.map(row => [row.requestId, row]));
  const entries = state.entries.map(entry => {
    const row = byId.get(entry.id);
    if (!row) return entry;
    byId.delete(entry.id);
    if (entry.status === 'discarded' || (entry.status === 'failed' && row.status === 'queued') || entry.sessionId !== row.sessionId || entry.text.trim() !== row.text ||
        (entry.receipt && (entry.receipt.threadId !== row.receipt?.threadId || entry.receipt.turnId !== row.receipt?.turnId))) return entry;
    if (!entry.approvalPending && entry.status === row.status && entry.title === row.title && entry.submittedAt === row.submittedAt &&
        entry.error === row.error && entry.destination?.threadId === row.destination?.threadId) return entry;
    return { ...entry, title: row.title, submittedAt: row.submittedAt, status: row.status, approvalPending: false,
      receipt: row.receipt, destination: row.destination, error: row.error };
  });
  const recovered = [...byId.values()].reverse().map(({ requestId, ...row }) => ({ ...row, id: requestId }));
  if (!recovered.length && entries.every((entry, i) => entry === state.entries[i])) return state;
  return { entries: [...recovered, ...entries], active: entries.find(e => e.id === state.active && e.status === 'open')?.id };
}

export function useRequestThreads(enabled: boolean, session: DogfoodSession, latest: MutableRefObject<Drafts>,
  update: (reduce: (state: Drafts) => Drafts) => void, queued: boolean, notify: (message: string) => void, editor: Editor | null) {
  const [query, setQuery] = useState('');
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [directCheck, setDirectCheck] = useState<Check & { threadId?: string }>();
  const resolve = useCallback(async (threadId: string, host?: 'macbook' | 'mini'): Promise<ThreadCheck> => {
    const unavailable = (message: string): ThreadCheck => ({ status: 'unavailable', checkedAt: Date.now(), message, threadId });
    if (!enabled) return unavailable('Thread lookup is unavailable in this room.');
    setDirectCheck({ status: 'checking', message: 'Looking up this thread in Codex…', threadId });
    let check: ThreadCheck;
    try {
      const result = threadCheckSchema.parse(await feedbackPost('/verify', { ...session.scope(), threadId, host }));
      check = result.threadId === threadId && (result.status !== 'verified' || result.host)
        ? result : unavailable('Codex did not return the exact destination. Nothing was sent.');
    } catch (error) {
      check = unavailable(error instanceof Error ? error.message : 'Couldn’t check this thread. Nothing was sent.');
    }
    setDirectCheck(current => current?.threadId === threadId ? check : current);
    return check;
  }, [enabled, session]);
  const [warning, setWarning] = useState('');
  const updateRef = useRef(update);
  updateRef.current = update;
  const load = useCallback(async () => {
    if (!enabled) return;
    const { roomId, ownerKey } = session.scope();
    try {
      const rows = historyRowSchema.array().parse(await feedbackPost('/history', { roomId, ownerKey }));
      const next = mergeHistory(latest.current, rows);
      if (next !== latest.current) {
        for (const changed of next.entries) {
          if (changed.status !== 'queued' && latest.current.entries.some(e => e.id === changed.id && e.status === 'queued')) {
            notify('Follow-up ' + (changed.status === 'submitted' ? 'delivered' : 'failed') + ' · ' + changed.destination?.title);
          }
        }
        updateRef.current(() => next);
      }
      setWarning('');
    } catch { setWarning('Couldn’t refresh delivery status. Showing saved requests.'); }
  }, [enabled, latest, session, notify]);
  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = queued ? setInterval(() => void load(), 2500) : undefined;
    return () => clearInterval(timer);
  }, [enabled, load, queued]);

  const verify = useCallback(async (entries: FeatureDraft[]) => {
    const results: Record<string, ThreadCheck> = {};
    if (!enabled) return results;
    const { roomId, ownerKey } = session.scope();
    const tasks = entries.filter(entry => entry.receipt);
    setChecks(current => ({ ...current, ...Object.fromEntries(tasks.map(e => [e.id, {
      status: 'checking', message: 'Checking Codex…', name: current[e.id]?.name,
    }])) }));
    for (let i = 0; i < tasks.length; i += 10) {
      const batch = tasks.slice(i, i + 10);
      const requests = batch.filter(e => e.sessionId).map(e => ({ requestId: e.id, sessionId: e.sessionId }));
      let response: unknown;
      try { if (requests.length) response = await feedbackPost('/verify', { roomId, ownerKey, requests }); }
      catch { /* Missing data must clear any previously verified link. */ }
      for (const task of batch) {
        const row = Array.isArray(response) && response.find(r => r?.requestId === task.id && r.sessionId === task.sessionId);
        const check = threadCheckSchema.safeParse(row?.check);
        results[task.id] = check.success && (check.data.status !== 'verified' ||
          (check.data.threadId === task.receipt?.threadId && check.data.turnId === task.receipt?.turnId))
          ? check.data : { status: 'unavailable', checkedAt: Date.now(),
            message: task.sessionId ? 'Couldn’t check this receipt in Codex. Check the connection or try the original browser.'
              : 'This older receipt has no session reference. Its thread can’t be checked.' };
      }
      setChecks(current => ({ ...current, ...results }));
    }
    return results;
  }, [enabled, session]);

  const lookup = useCallback(async (term: string, check: boolean, offset = 0) => {
    await load();
    const exact = exactThreadId(term);
    if (!exact && /^codex:/i.test(term.trim())) {
      return { status: 'unverifiable', message: 'Provide one complete Codex thread link. Nothing was sent.', sent: false, entries: [], total: 0 };
    }
    const thread = exact ? await resolve(exact) : undefined;
    const rows = requestRows(editor, currentBoard(editor), latest.current.entries, {});
    const matches = rows.filter(row => row.status !== 'discarded' && (matchesRequest(term, row.id, row.text, row.title) ||
      (row.local && findRequests([row.local], term, checks).length)));
    const page = matches.slice(offset, offset + 10);
    const fresh = check ? await verify(page.flatMap(row => row.local ?? [])) : {};
    const entries = page.map(row => {
      const e = row.local;
      if (!e) return { requestId: row.id, title: row.title || requestTitle(row.text), text: row.text.slice(0, 700),
        status: row.status, shared: true, message: 'Check the Codex receipt in the original browser.' };
      const verification = fresh[e.id] ?? checks[e.id] ?? (e.receipt ? { status: 'receipt_only' as const } : undefined);
      return {
        requestId: e.id, title: e.title || requestTitle(e.text), text: e.text.slice(0, 700), status: e.status,
        threadId: threadIdFor(e), followUpTo: e.destination, delivery: e.destination ?
          e.receipt ? 'delivered' : e.approvalPending ? 'awaiting_approval' : e.status : undefined, error: e.error,
        verification, ...(verification?.status === 'verified' && e.receipt &&
          verification.threadId === e.receipt.threadId && verification.turnId === e.receipt.turnId &&
          { link: codexThreadLink(e.receipt.threadId) }),
      };
    });
    return { status: thread ? thread.status === 'verified' ? 'thread_verified' : 'unverifiable' : 'history',
      ...(thread && { thread, message: thread.message, ...(thread.status === 'verified' && exact && { link: codexThreadLink(exact) }) }),
      sent: false, entries, total: matches.length, nextOffset: offset + entries.length < matches.length ? offset + entries.length : undefined };
  }, [load, latest, checks, verify, editor, resolve]);
  return { query, setQuery, checks, verify, lookup, resolve, directCheck, warning, load };
}
