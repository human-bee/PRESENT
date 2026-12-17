import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { TLDOCUMENT_ID, useValue, type Editor, type TLShapeId } from 'tldraw';
import { boardRow, currentBoard, isRequestBoard, recoverRequestBoard, requestBoard, requestRows, writeRequest } from './request-board';
import { compactDrafts, followDrafts, persistDrafts, restoreDrafts } from './draft-references';
import { useSavedRequests } from './use-saved-requests';
import { useRequestThreads } from './use-request-threads';
import { captureAppView, encodeCapture } from '../tldraw/app-capture';
import { rememberEdit } from '../tldraw/assistant-history';
import { showFeatureRequest } from '../tldraw/show-feature-request';
import {
  codexFeatureReceiptSchema, deliverySchema, exactThreadId, featureRequestDraftSchema, formatFeatureRequest, requestTitle, sendFeatureRequestSchema, type Destination,
  type CodexFeatureReceipt, type FeatureRequestInput, type FeatureRequestReceipt,
} from '../../shared/feature-request';
import type { CanvasSelection } from '../../shared/canvas-commands';
import { commandReport, type CommandTrace } from '../../shared/dogfood';
import { createDogfoodSession } from '../voice/dogfood-session';
import { feedbackPost, useRetests } from './use-retests';
import { drawCanvasCallouts } from '../tldraw/voice-callouts';
import { createCanvasContext } from '../tldraw/context';
import { resolveCanvasObject } from '../tldraw/voice-edit';

type Evidence = { scope: FeatureRequestInput['scope']; target?: string; ids?: string[] };
export type FeatureDraft = {
  id: string; text: string; status: 'open' | 'saved' | 'discarded' | 'submitted' | 'queued' | 'failed';
  title?: string; submittedAt?: number; destination?: Destination; codexSubmissionId?: string;
  boardId?: TLShapeId; approvalPending?: boolean; preview?: string; attachmentId?:string; codexScreenshotIncluded?:boolean; codexDeliveryTurnId?:string;
  retest?: { summary: string; result: 'passed' | 'failed' };
  sessionId?: string; trace?: CommandTrace; evidence?: Evidence; receipt?: CodexFeatureReceipt; error?: string;
};
export type Drafts = { entries: FeatureDraft[]; active?: string };
export function draftPrompt(entry: FeatureDraft, roomLink?: string) {
  const context = entry.sessionId ? { sessionId: entry.sessionId, requestId: entry.id, trace: entry.trace } : undefined;
  return formatFeatureRequest(entry.text, roomLink, context);
}

function routeRequest(entry: FeatureDraft, route: FeatureRequestInput['route'], history: FeatureDraft[]): FeatureDraft {
  if (!route) return entry;
  if (entry.destination) {
    if (entry.destination.threadId === exactThreadId(route) || ('requestId' in entry.destination && route === entry.destination.requestId)) return entry;
    throw Error('A saved follow-up cannot change its destination. Nothing was sent.');
  }
  if (route === 'new') return { ...entry, destination: undefined };
  const parent = history.find(item => item.id === route && item.status === 'submitted');
  if (!parent?.sessionId || !parent.receipt) throw new Error('The destination request is unavailable. Nothing was sent.');
  return { ...entry, destination: { requestId: parent.id, sessionId: parent.sessionId,
    host: parent.destination?.host, title: parent.destination?.title || parent.title || requestTitle(parent.text), threadId: parent.receipt.threadId } };
}

export function useFeatureRequests(roomId: string, editor: Editor | null, notify: (message: string) => void, show: () => void, local: boolean) {
  const session = useMemo(() => createDogfoodSession(roomId, editor), [roomId, editor]);
  useEffect(() => () => session.stop(), [session]);
  const [report, setReport] = useState<{ trace: CommandTrace; image?: string } | null>();
  const newDraft = useCallback((text = ''): FeatureDraft => ({
    id: crypto.randomUUID(), text, status: 'saved', sessionId: session.scope().sessionId, boardId: requestBoard(editor),
  }), [session, editor]);
  const captures = useRef(new Map<string, string>());
  const key = 'present:feature-requests:' + roomId;
  const [state, setState] = useState<Drafts>({ entries: [] });
  const latest = useRef(state);
  const editedAt = useRef(0);
  const journal = useMemo(() => editor && compactDrafts(roomId, key, editor, () => latest.current), [roomId, key, editor]);
  const dirty = useRef(new Set<string>());
  useLayoutEffect(() => {
    if (!editor || !journal) return;
    const saved = restoreDrafts(key, editor);
    latest.current = saved;
    setState(saved);
    const pending = key + ':pending';
    try { recoverRequestBoard(editor, pending, latest.current.entries); }
    catch { notify('Could not restore the canvas card. Reopen Feature requests to review local drafts.'); }
    journal.schedule();
    const off = editor.store.listen(({ changes }) => {
      if (!changes.updated[TLDOCUMENT_ID]) return;
      const next = followDrafts(editor, latest.current);
      if (next === latest.current) return;
      latest.current = next;
      setState(next);
    }, { source: 'remote', scope: 'document' });
    window.addEventListener('online', journal.schedule);
    function beforeReload() {
      const board = currentBoard(editor);
      if (!board || board.parentId !== editor?.getCurrentPageId() || Date.now() - editedAt.current > 5000) return;
      const { id, x, y, props: { w, h } } = board;
      try { sessionStorage.setItem(pending, JSON.stringify({ id, page: board.parentId, x, y, w, h, at: Date.now(), ids: [...dirty.current] })); }
      catch { /* Browser storage is disabled. */ }
    }
    window.addEventListener('pagehide', beforeReload);
    return () => {
      journal.cancel();
      off();
      window.removeEventListener('online', journal.schedule);
      window.removeEventListener('pagehide', beforeReload);
    };
  }, [editor, key, notify, journal]);
  const openRetests = useCallback(() => { setReport(undefined); show(); }, [show]);
  const retests = useRetests(latest, session, editor, openRetests, notify);
  const showReady = retests.showReady;
  const inFlight = useRef(new Map<string, Promise<SendResult>>());
  const [sending, setSending] = useState<string[]>([]);
  const update = useCallback((reduce: (state: Drafts) => Drafts,requireStorage=false) => {
    const previous = new Map(latest.current.entries.map(entry => [entry.id, entry]));
    const next = reduce(latest.current);
    if (next === latest.current) return;
    try { persistDrafts(key, next); }
    catch {
      if(requireStorage) throw Error('The original request is unchanged. Free browser storage or use a smaller screenshot and retry.');
    }
    if (Date.now() - editedAt.current > 5000) dirty.current.clear();
    editedAt.current = Date.now();
    latest.current = next;
    setState(next);
    journal?.schedule();
    // Persist the local draft/receipt first. A canvas sync failure must never
    // turn an acknowledged submission into another sendable request.
    try {
      for (const entry of next.entries) {
        const prior = previous.get(entry.id);
        if (prior !== entry) dirty.current.add(entry.id);
        if (prior !== entry) writeRequest(editor, entry, retests.fixes[entry.id]?.summary, prior?.retest !== entry.retest);
      }
    } catch (error) {
      notify((error instanceof Error ? error.message : 'Could not update the canvas.') + ' Changes are kept in this browser.');
    }
  }, [key, editor, notify, retests.fixes, journal]);
  const savedRequests = useSavedRequests(editor, local, latest, update, inFlight, key);
  const threads = useRequestThreads(local && !!editor, session, latest, update,
    state.entries.some(entry => entry.status === 'queued' && !entry.approvalPending && !entry.codexSubmissionId), notify, editor);

  // Keep owner polling alive when tldraw culls a board or a tablet wakes.
  // The receipt list can arrive before the shared document, or vice versa.
  const boardId = useValue('request board', () => currentBoard(editor)?.id, [editor]);
  const taskIds = state.entries.filter(entry => entry.receipt).map(entry => entry.id).join(',');
  const refresh = retests.refresh;
  useEffect(() => {
    if (!editor || !local || !boardId || !taskIds) return;
    const board = editor.getShape(boardId);
    if (!isRequestBoard(board)) return;
    for (const entry of latest.current.entries) {
      if (!entry.receipt || boardRow(editor, board, entry.id) || (entry.boardId && entry.boardId !== boardId && editor.getShape(entry.boardId))) continue;
      try { writeRequest(editor, entry); }
      catch { notify('Request history is available here. The shared board could not be updated.'); break; }
    }
    const check = () => { if (document.visibilityState === 'visible') void refresh(); };
    check();
    document.addEventListener('visibilitychange', check);
    const timer = setInterval(check, 30000);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check); };
  }, [editor, local, boardId, taskIds, refresh, notify]);
  const showAll = useCallback(() => { setReport(undefined); retests.setReadyOnly(false); threads.setQuery(''); },
    [retests.setReadyOnly, threads.setQuery]);

  const change = useCallback((id: string, patch: Partial<FeatureDraft>) => {
    update(state => ({ ...state, entries: state.entries.map(entry => entry.id === id ? { ...entry, ...patch } : entry) }));
  }, [update]);

  const open = useCallback((id?: string, suggestion?: string, fresh = false): FeatureRequestReceipt => {
    showAll();
    const state = latest.current;
    const current = state.entries.find(entry => entry.id === state.active);
    if (!id && current && !fresh && (!current.boardId || current.boardId === currentBoard(editor)?.id)) {
      if (suggestion && current.text.trim() && current.text.trim() !== suggestion.trim()) return { status: 'existing_draft_preserved', sent: false };
      if (suggestion) change(current.id, { text: featureRequestDraftSchema.parse({ text: suggestion }).text });
      return { status: 'draft_opened', sent: false };
    }
    const next = state.entries.find(entry => entry.id === id && entry.status === 'saved') ?? newDraft(suggestion ?? '');
    update(state => ({ active: next.id, entries: [
      ...state.entries.filter(entry => entry.id !== next.id && (entry.status !== 'open' || entry.text.trim() || inFlight.current.has(entry.id)))
        .map(entry => entry.status === 'open' ? { ...entry, status: 'saved' as const } : entry),
      { ...next, status: 'open' as const },
    ] }));
    return { status: 'draft_opened', sent: false };
  }, [change, update, newDraft, showAll, editor]);

  const save = useCallback((id: string) => {
    update(state => ({ active: state.active === id ? undefined : state.active, entries: state.entries.map(entry => entry.id === id ? { ...entry, status: 'saved' } : entry) }));
    const saved=latest.current.entries.find(e=>e.id===id);
    if(saved?.boardId)savedRequests.remember(saved.boardId,id);
  }, [update,savedRequests]);

  const discard = useCallback((id: string) => {
    if (inFlight.current.has(id)) return false;
    captures.current.delete(id);
    update(state => ({ active: state.active === id ? undefined : state.active, entries: state.entries.map(entry => entry.id === id ?
      { id, boardId: entry.boardId, text: '', status: 'discarded' } : entry) }));
    return true;
  }, [update]);

  type SendResult = { id: string; sessionId?: string; threadId?: string; status: 'submitted' | 'queued' | 'needs_attention'; text: string; message: string; screenshotAttached?: boolean; destination?: Destination };
  const send = useCallback((entry: FeatureDraft, includeRoom?: boolean): Promise<SendResult> => {
    const prior = inFlight.current.get(entry.id);
    if (prior) return prior;
    const pending = (async (): Promise<SendResult> => {
      try {
        let image = entry.preview ?? captures.current.get(entry.id);
        if (entry.trace && !image) throw new Error('The original screenshot is unavailable. The written report is saved.');
        if (entry.evidence && !image) {
          const { scope, ids, target } = entry.evidence;
          if (editor && (ids?.length || (scope === 'viewport' && !target))) {
            image = encodeCapture(await captureAppView(editor, ids));
          } else {
            const still = await createCanvasContext(editor).capture?.(scope, target, ids);
            if (!still) throw new Error('I couldn’t capture the requested canvas view with its annotations.');
            image = still.dataUrl;
          }
          captures.current.set(entry.id, image);
        }
        const scope = session.scope();
        const sessionId = entry.sessionId ?? scope.sessionId;
        const body = sendFeatureRequestSchema.parse({ ...scope, sessionId, requestId: entry.id,
          title: entry.title, text: entry.text, image, trace: entry.trace, includeRoom, live: scope.sessionId === sessionId,
          ...(entry.destination && ('sessionId' in entry.destination
            ? { followUpTo: { sessionId: entry.destination.sessionId, requestId: entry.destination.requestId } }
            : { directThread: { threadId: entry.destination.threadId, host: entry.destination.host, authorized: true } })) });
        const result = await feedbackPost('', body);
        if (entry.destination && result?.status !== 'submitted') {
          const job = deliverySchema.parse(result);
          if (job.destination.threadId !== entry.destination.threadId || job.destination.host !== entry.destination.host) throw new Error('The follow-up destination did not match.');
          if (job.status === 'queued') session.beginDebug(sessionId, entry.trace);
          captures.current.delete(entry.id);
          update(state => ({
            active: state.active === entry.id ? undefined : state.active,
            entries: state.entries.map(saved => saved.id === entry.id ? { ...saved, ...job, sessionId, approvalPending: false } : saved),
          }));
          return { id: entry.id, text: entry.text, sessionId, threadId: job.destination.threadId, destination: job.destination,
            status: job.status === 'queued' ? 'queued' : 'needs_attention',
            message: job.error || 'Follow-up queued for “' + job.destination.title + '”. Delivery is pending.' };
        }
        const receipt = codexFeatureReceiptSchema.parse(result);
        if (entry.destination && (receipt.threadId !== entry.destination.threadId || receipt.destination?.host !== entry.destination.host)) throw new Error('Codex did not confirm the intended thread.');
        if (image && !receipt.screenshotAttached) throw new Error('Codex did not confirm the screenshot attachment.');
        session.beginDebug(sessionId, entry.trace);
        captures.current.delete(entry.id);
        update(state => ({
          active: state.active === entry.id ? undefined : state.active,
          entries: state.entries.map(saved => saved.id === entry.id ? { ...saved, sessionId, approvalPending: false, status: 'submitted', receipt, error: undefined } : saved),
        }));
        return { id: entry.id, sessionId, threadId: receipt.threadId, text: entry.text, status: 'submitted', screenshotAttached: receipt.screenshotAttached,
          destination: receipt.destination, message: receipt.destination ? 'Follow-up delivered to “' + receipt.destination.title + '”.'
            : receipt.screenshotAttached ? 'Sent to Codex with the screenshot.' : 'Sent to Codex.' };
      } catch (error) {
        const message = error instanceof TypeError ? 'Could not reach Codex. Check your connection and retry.' :
          error instanceof Error ? error.message : 'Codex did not confirm the request.';
        change(entry.id, { error: message });
        return { id: entry.id, text: entry.text, status: 'needs_attention', message };
      }
    })().finally(() => {
      inFlight.current.delete(entry.id);
      setSending(ids => ids.filter(id => id !== entry.id));
    });
    inFlight.current.set(entry.id, pending);
    setSending(ids => [...ids, entry.id]);
    return pending;
  }, [change, editor, session, update]);

  const sendEntries = useCallback(async (entries: FeatureDraft[], includeRoom?: boolean) => {
    if (!entries.length) return { status: 'empty', message: 'There are no saved requests to send.' };
    const stale = entries.some(entry => {
      const held = entry.status === 'queued' && entry.approvalPending && entry.destination;
      if (!latest.current.entries.includes(entry) || !entry.text.trim() ||
          (!held && entry.status !== 'saved' && entry.status !== 'open')) return true;
      const board = entry.boardId && editor?.getShape(entry.boardId);
      const row = isRequestBoard(board) && boardRow(editor, board, entry.id);
      return row && (!(held ? ['queued', 'needs_attention'] : ['open', 'saved', 'needs_attention']).includes(row.status) || (!entry.trace && row.text !== entry.text));
    });
    if (stale) {
      return { status: 'needs_attention', message: 'Review the current draft before sending.' };
    }
    const results = await Promise.all(entries.map(entry => send(entry, includeRoom)));
    const submitted = results.filter(result => result.status === 'submitted');
    const queued = results.filter(result => result.status === 'queued');
    const failed = results.filter(result => result.status === 'needs_attention');
    const message = results.length === 1
      ? failed.length ? `${failed[0].message} The request is available to copy in Feature Requests.` : results[0].message
      : `${submitted.length} sent to Codex. ${queued.length} queued. ${failed.length} need attention.`;
    if (failed.length) { showAll(); show(); }
    notify(message);
    return { status: failed.length ? submitted.length || queued.length ? 'partial' : 'needs_attention' : queued.length ? 'queued' : 'submitted',
      message, results, ...(failed.length && { copyableText: failed.map(draft => draftPrompt(latest.current.entries.find(entry => entry.id === draft.id)!)) }) };
  }, [send, notify, showAll, show, editor]);

  const recentRequests = useCallback(() => latest.current.entries
    .filter(entry => entry.status === 'submitted' && entry.sessionId && entry.receipt)
    .slice(-5).reverse().map(entry => ({ requestId: entry.id, title: entry.title || requestTitle(entry.text) })), []);

  const file = useCallback(async (request: FeatureRequestInput, evidenceIds?: string[], selection?: CanvasSelection | null, reviewed?: { host: 'macbook' | 'mini'; preview?: string; holdId?: string }) => {
    if (request.mode === 'search' || request.mode === 'verify') {
      const term = request.query ?? request.text ?? '';
      if (!request.background) { showAll(); threads.setQuery(term); show(); }
      return threads.lookup(term, request.mode === 'verify', request.offset);
    }
    if (request.mode === 'retest') return showReady();
    if (request.mode === 'send' && request.useDraft) {
      const held = latest.current.entries.filter(entry => entry.approvalPending && entry.status === 'queued' &&
        (!request.route || entry.destination?.threadId === exactThreadId(request.route)));
      if (held.length !== 1) throw Error('There isn’t one matching queued follow-up. Review the queue. Nothing was sent.');
      return sendEntries(held);
    }
    if ((request.mode === 'send' || request.mode === 'batch') && !request.route && !request.routes) {
      const candidates = recentRequests();
      if (candidates.length) return { status: 'routing_required', sent: false, candidates,
        message: 'Decide from context and call again with featureRoute new or an existing requestId. Use featureRoutes in order for a batch. Do not ask the user to choose.' };
    }
    if (request.mode === 'report' || request.mode === 'send_report') {
      const incident = await session.recent();
      if (request.mode === 'report') {
        setReport(incident ?? null);
        show();
        return incident ? commandReport(incident.trace) : {
          status: 'empty', sent: false, message: 'No previous voice command is available in this room and tab. Nothing was sent to Codex.',
        };
      }
      if (!incident) {
        const message = 'No previous voice command is available in this room and tab. Nothing was sent to Codex.';
        notify(message);
        return { status: 'empty', sent: false, message };
      }
      const { trace, image } = incident;
      const title = trace.discrepancies.length ? 'Tool success did not match the canvas' :
        trace.tool.status === 'failed' ? 'Voice command failed' : 'Check the result of this voice command';
      const entry = routeRequest({ ...newDraft((title + ' — ' + trace.command).slice(0, 3000)), trace,
        sessionId: trace.sessionId }, request.route, latest.current.entries);
      if (image) captures.current.set(entry.id, image);
      update(state => ({ ...state, entries: [...state.entries, entry] }));
      const result = await sendEntries([entry]);
      const message = trace.discrepancies.length ? 'Flagged a mismatch between the receipt and the canvas. ' + result.message : result.message;
      notify(message);
      return { ...result, message, discrepancies: trace.discrepancies, command: trace.command };
    }
    const state = latest.current;
    const texts = request.requests ?? (request.text ? [request.text] : []);
    if (request.mode === 'list') {
      showAll();
      show();
      return { sent: false, entries: requestRows(editor, currentBoard(editor), state.entries, retests.fixes).map(row => {
        const entry = row.local;
        return { id: row.id, requestId: row.id, title: row.title, text: entry?.text ?? row.text,
          status: entry?.status ?? row.status, boardStatus: row.status, shared: !entry,
          threadId: entry?.receipt?.threadId ?? entry?.destination?.threadId, sessionId: entry?.sessionId,
          destination: entry?.destination, error: entry?.error,
          delivery: entry?.destination ? entry.receipt ? 'delivered' : entry.approvalPending ? 'awaiting_approval' : entry.status : undefined };
      }) };
    }
    if (request.mode === 'discard') {
      if (!state.active) return { status: 'empty', message: 'There is no open draft to discard.' };
      if (!discard(state.active)) return { status: 'needs_attention', message: 'Wait for the current submission to finish.' };
      notify('Open draft discarded.');
      return { status: 'discarded', message: 'Open draft discarded.' };
    }
    if (request.mode === 'show') {
      let body = texts.join('\n\n').trim();
      if (!body && request.useDraft) {
        const active = state.entries.find(entry => entry.id === state.active && entry.status === 'open');
        const saved = state.entries.filter(entry => entry.status === 'saved' && entry.text.trim());
        if (!active && saved.length > 1) throw new Error('Several drafts are saved. Open the one you want to show.');
        body = (active ?? saved[0])?.text.trim() ?? '';
      }
      if (!body) throw new Error('Describe the request or open a draft with text to show on the canvas.');
      const result = await showFeatureRequest(editor, request, body, selection);
      notify(result.message);
      return result;
    }

    const saved = state.entries.filter(entry => entry.status === 'saved' && entry.text.trim());
    if (request.mode === 'queue') {
      const selected = selection?.objects?.map(o => o.text?.trim()).filter((s): s is string =>
        !!s && !exactThreadId(s) && !/^codex:/i.test(s)) ?? [];
      const active = state.entries.find(e => e.id === state.active && e.status === 'open' && e.text.trim());
      const body = selected.length === 1 ? selected[0] : selected.length > 1 ? undefined : active?.text || (saved.length === 1 ? saved[0].text : undefined);
      if (!texts.length || (!reviewed && exactThreadId(texts[0]))) {
        if (!body) {
          const message = 'Which prompt should I queue for this thread?';
          notify(message);
          return { status: 'clarification', sent: false, message };
        }
        texts.splice(0, texts.length, body);
      }
    }
    let entries = texts.map(text => newDraft(featureRequestDraftSchema.parse({ text }).text));
    if (request.mode === 'batch') {
      const used = new Set<string>();
      entries = entries.length ? entries.map(entry => {
        const match = saved.find(draft => draft.text.trim() === entry.text && !used.has(draft.id));
        if (match) used.add(match.id);
        return match ?? entry;
      }) : saved;
    } else if (!entries.length && request.mode === 'send') {
      entries = state.entries.filter(entry => entry.id === state.active && entry.text.trim());
    }
    if (!entries.length) return { status: 'empty', message: 'Describe the feature request or save a draft first.' };

    if (request.title && entries.length === 1) entries = [{ ...entries[0], title: request.title }];
    if (request.mode === 'queue' && (!request.route || request.route === 'new' || entries.length !== 1)) {
      throw Error('Queue one follow-up for an existing Codex thread. Nothing was sent.');
    }
    if (request.mode === 'send' || request.mode === 'batch' || request.mode === 'queue') {
      if ((request.routes && (request.route || request.routes.length !== entries.length)) || (request.route && entries.length > 1)) {
        throw new Error('Choose one destination per request in the same order. Nothing was sent.');
      }
      if (request.route?.toLowerCase().startsWith('codex:')) {
        const threadId = exactThreadId(request.route);
        if (!threadId || entries[0].destination && entries[0].destination.threadId !== threadId) throw Error('The thread link is invalid or conflicts with a saved destination.');
        const check = await threads.resolve(threadId, reviewed?.host);
        if (check.status !== 'verified' || !check.host || check.threadId !== threadId) {
          notify(check.message);
          return { status: 'unverifiable', sent: false, threadId, message: check.message, copyableText: entries[0].text };
        }
        if ((reviewed && reviewed.host !== check.host) || (entries[0].destination?.host && entries[0].destination.host !== check.host)) throw Error('The original Codex host changed. Nothing was sent.');
        entries = [{ ...entries[0], destination: { host: check.host, threadId, title: check.name || threadId } }];
      } else {
        entries = entries.map((entry, i) => routeRequest(entry, request.routes?.[i] ?? request.route, latest.current.entries));
      }
    }
    if (request.image || request.callouts) {
      let ids = evidenceIds ?? [];
      try {
        if (request.callouts) {
          const result = rememberEdit(editor, () => drawCanvasCallouts(editor, request.callouts));
          ids = [...result.annotationIds, ...result.targetIds];
        }
        const target = request.target && editor ? resolveCanvasObject(editor, request.target).id : undefined;
        if (target && ids.length) ids = Array.from(new Set([...ids, target]));
        const preview = request.mode === 'queue' && editor ? encodeCapture(await captureAppView(editor, ids)) : undefined;
        entries = entries.map(entry => ({ ...entry, preview, evidence: { scope: request.scope, target, ids } }));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The screenshot could not be prepared.';
        const withError = entries.map(entry => ({ ...entry, error: message }));
        update(state => ({ ...state, entries: [...state.entries.filter(entry => !withError.some(failed => failed.id === entry.id)), ...withError] }));
        showAll();
        show();
        notify(message + ' The request is available to copy in Feature Requests.');
        return { status: 'needs_attention', message, copyableText: entries.map(entry => draftPrompt(entry)) };
      }
    }
    if (request.mode === 'queue') {
      const entry: FeatureDraft = { ...entries[0], ...(reviewed?.holdId && { id: reviewed.holdId }), ...(reviewed?.preview && { preview: reviewed.preview }), approvalPending: true, status: 'queued' };
      if (!entry.destination) throw Error('The follow-up has no confirmed destination. Nothing was sent.');
      const previous = latest.current.entries.find(saved => saved.id === entry.id);
      if (previous && (!previous.approvalPending || previous.text !== entry.text ||
          previous.destination?.host !== entry.destination.host || previous.destination?.threadId !== entry.destination.threadId))
        throw Error('This hold changed. Check Feature Requests. Nothing was sent.');
      if (!previous) update(state => ({ ...state, entries: [...state.entries, entry] }));
      const saved = restoreDrafts(key, editor).entries.find(saved => saved.id === entry.id);
      if (!saved?.approvalPending || saved.text !== entry.text || saved.destination?.threadId !== entry.destination.threadId || saved.destination.host !== entry.destination.host) {
        throw Error('The follow-up is only in memory. Keep this tab open. Nothing was sent.');
      }
      const card = entry.boardId && editor?.getShape(entry.boardId);
      const row = isRequestBoard(card) && boardRow(editor, card,entry.id);
      if (!row || !row.approvalPending || row.text !== entry.text) {
        const message = 'Saved for review on this device. The canvas update could not be verified. Nothing was sent.';
        notify(message);
        return {status:'needs_attention',sent:false,copyableText:entry.text,approvalRequired:true,destination:entry.destination,message};
      }
      const message = 'Held for review in PRESENT for “' + entry.destination.title + '” (' + entry.destination.host + ', ' + entry.destination.threadId + '). Pending approval. Nothing sent.';
      notify(message); showAll(); show();
      return { status: 'queued', sent: false, approvalRequired: true, copyableText: entry.text, requestId: entry.id, destination: entry.destination, message };
    }
    update(state => ({ ...state, entries: [...state.entries.filter(entry => !entries.some(saved => saved.id === entry.id)), ...entries] }));
    if (request.mode === 'save') {
      if(entries.length===1 && entries[0].boardId)savedRequests.remember(entries[0].boardId,entries[0].id);
      showAll();
      show();
      const message = `${entries.length === 1 ? 'Feature request saved.' : `${entries.length} feature requests saved.`}`;
      notify(message);
      return { status: 'saved', message, ids: entries.map(entry => entry.id) };
    }
    if (request.mode === 'send' || request.mode === 'batch') return sendEntries(entries);
    throw new Error('Choose how to handle the feature request.');
  }, [editor, discard, sendEntries, update, notify, newDraft, session, showReady, show, showAll, threads.lookup, threads.resolve, key, threads.setQuery, recentRequests, retests.fixes,savedRequests]);

  const active = state.entries.find(entry => entry.id === state.active);
  const reviewDraft = useCallback(() => {
    const { active, entries } = latest.current;
    const saved = entries.filter(e => e.status === 'saved' && e.text.trim());
    return entries.find(e => e.id === active && e.status === 'open' && e.text.trim())?.text ||
      (saved.length === 1 ? saved[0].text : undefined);
  }, []);
  return { active, savedRequests, reviewDraft, session, report, retests, threads, recentRequests, entries: state.entries, sending, change, open, save, discard, sendEntries, file, showAll };
}
