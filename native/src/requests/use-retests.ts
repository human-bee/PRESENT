import { useCallback, useRef, useState, type MutableRefObject } from 'react';
import type { Editor, TLPageId } from 'tldraw';
import { type CommandTrace, type ReadyFix, fixSchema, reproductionSteps } from '../../shared/dogfood';
import { fitCanvas } from '../tldraw/focus';
import { asShapeId } from '../tldraw/incident';
import type { DogfoodSession } from '../voice/dogfood-session';
import type { FeatureDraft } from './use-feature-requests';
import { replayEdit, verdicts, type Replay } from './auto-retest';
import { currentBoard, requestRows, writeRequest } from './request-board';

export async function feedbackPost(path: string, input: unknown) {
  const response = await fetch('/api/feature-requests' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? 'The feature request could not be checked.');
  return value;
}

export function useRetests(latest: MutableRefObject<{ entries: FeatureDraft[] }>, session: DogfoodSession,
  editor: Editor | null, show: () => void, notify: (message: string) => void) {
  const [readyOnly, setReadyOnly] = useState(false);
  const [fixes, setFixes] = useState<Record<string, ReadyFix>>({});
  const [replays, setReplays] = useState<Record<string, Replay>>({});
  const cache = useRef(new Map<string, Promise<Replay>>());
  const [status, setStatus] = useState('');
  const refresh = useCallback(async () => {
    const { roomId, ownerKey } = session.scope();
    const entries = latest.current.entries.filter(entry => entry.status === 'submitted' && entry.receipt && entry.sessionId);
    const ready: Record<string, ReadyFix> = {};
    let unavailable = 0;
    for (let i = 0; i < entries.length; i += 30) {
      const group = entries.slice(i, i + 30);
      const requests = group.map(entry => ({ sessionId: entry.sessionId, requestId: entry.id }));
      try {
        const results = await feedbackPost('/status', { roomId, ownerKey, requests });
        for (const entry of group) {
          const result = results.find((item: { requestId: string }) => item.requestId === entry.id);
          if (!result || result.unavailable || result.sessionId !== entry.sessionId ||
              result.threadId !== entry.receipt?.threadId) { unavailable++; continue; }
          const fix = fixSchema.safeParse(result.fix);
          if (result.fix && (!fix.success || fix.data.threadId !== entry.receipt?.threadId)) { unavailable++; continue; }
          if (fix.success) ready[entry.id] = fix.data;
          const current = latest.current.entries.find(item => item.id === entry.id);
          if (!current || current.status !== 'submitted') continue;
          try {
            const task = ready[entry.id];
            writeRequest(editor, current, task?.summary);
            if (!editor || !task || current.retest?.summary === task.summary) continue;
            const key = JSON.stringify([entry.id, entry.receipt?.threadId, entry.receipt?.turnId, task.at, task.summary]);
            if (!cache.current.has(key)) cache.current.set(key, replayEdit(editor, current.trace));
            const replay = await cache.current.get(key)!;
            if (editor.isDisposed) continue;
            const active = latest.current.entries.find(item => item.id === entry.id);
            if (!active || active.status !== 'submitted' || active.retest?.summary === task.summary ||
                active.receipt?.turnId !== entry.receipt?.turnId || active.receipt?.threadId !== task.threadId) continue;
            setReplays(previous => previous[entry.id] === replay ? previous : { ...previous, [entry.id]: replay });
            writeRequest(editor, active, task.summary, false, replay.verdict);
          }
          catch { notify('The retest result is available locally. The canvas card could not be updated.'); }
        }
      } catch { unavailable += group.length; }
    }
    setFixes(ready);
    const message = unavailable ? `Couldn’t check ${unavailable} Codex task${unavailable === 1 ? '' : 's'}.` : '';
    setStatus(message);
    return { ready, unavailable };
  }, [latest, session, editor, notify]);

  const showReady = useCallback(async (focus = true) => {
    setReadyOnly(true);
    setStatus('Checking Codex tasks…');
    if (focus) show();
    const { ready, unavailable } = await refresh();
    const entries = requestRows(editor, currentBoard(editor), latest.current.entries, ready)
      .filter(row => row.status === 'ready' && row.fix)
      .map(row => {
        const automatic = row.check && verdicts[row.check];
        const entry = row.local;
        return entry?.receipt && ready[row.id]?.summary === row.fix ? {
          id: entry.id, automatic, threadId: entry.receipt.threadId, title: entry.text, fix: row.fix,
          command: entry.trace?.command, steps: entry.trace && reproductionSteps(entry.trace), screenshot: !!entry.receipt.screenshotAttached,
        } : { id: row.id, automatic, title: row.text, fix: row.fix, shared: true };
      });
    const message = entries.length
      ? `${entries.length} ready to retest in this room. ` + entries.map(entry => [entry.fix, entry.automatic].filter(Boolean).join(' ')).join(' ')
      : unavailable ? 'No ready fixes could be confirmed.' : 'No fixes are marked ready in this room yet.';
    return { status: 'ready_to_retest', sent: false, entries, unavailable, message:
      message + (unavailable ? ` ${unavailable} could not be checked.` : '') };
  }, [latest, refresh, show, editor]);

  const evidence = useCallback(async (entry: FeatureDraft): Promise<{ image?: string; trace?: CommandTrace }> => {
    const { roomId, ownerKey } = session.scope();
    const details = await feedbackPost('/evidence', { roomId, ownerKey, sessionId: entry.sessionId, requestId: entry.id });
    if (!entry.receipt || details.receipt.threadId !== entry.receipt.threadId || details.receipt.turnId !== entry.receipt.turnId) {
      throw new Error('The evidence belongs to a different Codex task.');
    }
    return details;
  }, [session]);

  function locate(trace: CommandTrace) {
    if (!editor || !editor.getPages().some(page => page.id === trace.pageId)) {
      notify('The original page is unavailable. The screenshot and steps are still here.');
      return;
    }
    editor.setCurrentPage(trace.pageId as TLPageId);
    const page = editor.getCurrentPageShapeIds();
    const targets = trace.targets.map(asShapeId).filter(id => page.has(id));
    const reference = trace.referenceId && page.has(asShapeId(trace.referenceId)) ? [asShapeId(trace.referenceId)] : [];
    if (!targets.length) { notify('The original objects are missing. Use the screenshot to recreate the starting state.'); return; }
    fitCanvas(editor, [...targets, ...reference], 180, false);
    const original = trace.selected.map(asShapeId).filter(id => page.has(id));
    editor.setSelectedShapes(original.length ? original : targets);
    if (targets.length < trace.targets.length) notify('Some original objects are missing.');
  }
  return { readyOnly, setReadyOnly, status, fixes, replays, refresh, showReady, evidence, locate };
}
