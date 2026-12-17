import { useEffect, useMemo, useRef, type MutableRefObject } from 'react';
import type { Editor, TLShapeId } from 'tldraw';
import type { CanvasSelection } from '../../shared/canvas-commands';
import { restoreDrafts } from './draft-references';
import { selectedScreenshot } from './selected-screenshot';
import {
  featureImageSchema,
  exactThreadId,
  featureRequestDraftSchema,
  requestTitle,
  type Destination,
} from '../../shared/feature-request';
import { threadRef, threadWidgetName } from '../../shared/thread-feed';
import { boardRow, isRequestBoard, publicRows, REQUEST_BOARD } from './request-board';
import { REQUEST_PIECE } from './request-layout';
import type { Drafts, FeatureDraft } from './use-feature-requests';
import type { DraftService, SavedRequest, DraftContext } from './saved-command';

type Recent = { page: string; at: number; card?: SavedRequest; thread?: DraftContext['thread']; board?: string };
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const same = (a: SavedRequest, b: SavedRequest) =>
  a.id === b.id &&
  a.boardId === b.boardId &&
  a.text === b.text &&
  a.held === b.held &&
  a.attachmentId === b.attachmentId &&
  a.needsCapture === b.needsCapture &&
  a.destination?.host === b.destination?.host &&
  a.destination?.threadId === b.destination?.threadId;
const ttl = 120000;

// This record is local to one owner tab. A tool selecting the destination
// does not replace the source. Never attach the body to shared presence.
export function useSavedRequests(
  editor: Editor | null,
  enabled: boolean,
  latest: MutableRefObject<Drafts>,
  update: (reduce: (state: Drafts) => Drafts, requireStorage?: boolean) => void,
  busy: MutableRefObject<Map<string, unknown>>,
  storageKey: string,
) {
  const recent = useRef<Recent>({ page: '', at: 0 });
  const service = useMemo(() => {
    function lookup(boardId: string, id: string): SavedRequest | undefined {
      if (!enabled || !editor) return;
      const board = editor.getShape(boardId as TLShapeId);
      if (!isRequestBoard(board) || !editor.getCurrentPageShapeIds().has(board.id)) return;
      const row = boardRow(editor, board, id);
      const entry = latest.current.entries.find((e) => e.id === id);
      if (
        !row?.text ||
        (row.status !== 'saved' && !row.approvalPending) ||
        entry?.receipt ||
        entry?.trace ||
        (!entry && row.text === 'Voice command report') ||
        (entry?.boardId && entry.boardId !== board.id &&
          !(board.meta['request:' + id] === true && editor.getShape(entry.boardId)?.meta['request:' + id] === true)) ||
        (row.approvalPending && !entry?.approvalPending) ||
        (entry && entry.status !== 'saved' && !entry.approvalPending)
      )
        return;
      return {
        id,
        boardId,
        text: row.text,
        title: row.title,
        held: !!row.approvalPending,
        destination: entry?.destination,
        attachmentId: entry?.preview ? (entry.attachmentId ?? entry.id) : undefined,
        needsCapture: !!entry?.evidence && !entry.preview,
      };
    }
    function current(draft: SavedRequest) {
      const row = lookup(draft.boardId, draft.id);
      return !!row && same(row, draft) && !busy.current.has(draft.id);
    }
    function put(draft: SavedRequest, patch: Partial<FeatureDraft>) {
      if (
        !editor ||
        editor.getIsReadonly() ||
        !current(draft) ||
        editor.isShapeOrAncestorLocked(draft.boardId as TLShapeId)
      )
        return false;
      const prior = latest.current.entries.find((e) => e.id === draft.id);
      const next: FeatureDraft = {
        ...prior,
        id: draft.id,
        title: draft.title,
        boardId: draft.boardId as TLShapeId,
        status: draft.held ? 'queued' : 'saved',
        text: draft.text,
        error: undefined,
        ...patch,
      };
      update(
        (state) => ({
          ...state,
          entries: prior ? state.entries.map((e) => (e.id === draft.id ? next : e)) : [...state.entries, next],
        }),
        !!patch.preview || patch.text !== undefined,
      );
      const board = editor.getShape(next.boardId!);
      const row = isRequestBoard(board) ? boardRow(editor, board, next.id) : undefined;
      if (row?.text !== next.text || row.status !== next.status || !!row.approvalPending !== !!next.approvalPending)
        return false;
      if (!next.codexSubmissionId) remember(draft.boardId, draft.id);
      return true;
    }
    function stored(id: string): FeatureDraft | undefined {
      return restoreDrafts(storageKey, editor).entries.find(e => e.id === id);
    }
    function screenshot(draft: SavedRequest) {
      if (!current(draft)) throw Error('The request changed. Check the saved card before continuing.');
      if (draft.needsCapture)
        throw Error(
          'The screenshot has not been saved. Select the image and say “Attach this screenshot.” Nothing submitted.',
        );
      if (!draft.attachmentId) return;
      const local = latest.current.entries.find((e) => e.id === draft.id);
      const disk = stored(draft.id);
      if (
        !local?.preview ||
        disk?.preview !== local.preview ||
        disk.text !== draft.text ||
        disk.boardId !== draft.boardId ||
        disk.attachmentId !== local.attachmentId ||
        !featureImageSchema.safeParse(local.preview).success
      )
        throw Error(
          'The saved screenshot could not be verified. Reattach it in the original browser. Nothing submitted.',
        );
      return local.preview;
    }
    async function attach(draft: SavedRequest, shapeId: string) {
      if (!editor || !current(draft)) throw Error('The draft changed. Open the saved card again.');
      const id = shapeId as TLShapeId;
      const image = editor.getShape(id);
      if (
        image?.type !== 'image' ||
        !editor.getCurrentPageShapeIds().has(id) ||
        !image.props.assetId ||
        !editor.getAsset(image.props.assetId)
      )
        throw Error('The selected image is unavailable. Wait for the image to load and retry.');
      const asset = editor.getAsset(image.props.assetId);
      const still = await selectedScreenshot(editor, image);
      if (!still || !featureImageSchema.safeParse(still).success)
        throw Error('Could not export this screenshot. Select a smaller PNG or JPEG. Nothing sent.');
      if (!current(draft) || editor.getShape(id) !== image || editor.getAsset(image.props.assetId) !== asset)
        throw Error('The image or draft changed during capture. Check the selection and retry.');
      const attachmentId = crypto.randomUUID();
      if (!put(draft, { preview: still, attachmentId, evidence: undefined }))
        throw Error('Could not verify the screenshot on the saved card. Check that the board is editable.');
      const updated = lookup(draft.boardId, draft.id);
      if (!updated || updated.attachmentId !== attachmentId || screenshot(updated) !== still)
        throw Error('The screenshot did not persist. Free space in this browser and reattach it.');
      return updated;
    }
    function edit(draft: SavedRequest, text: string) {
      const valid = featureRequestDraftSchema.safeParse({ text });
      if (!valid.success) throw Error('Enter 1 to 3,000 characters. No changes saved.');
      if (!put(draft, { text: valid.data.text })) return false;
      const saved = stored(draft.id);
      if (saved?.text !== valid.data.text || saved.boardId !== draft.boardId)
        throw Error('The board was updated but the local copy could not be verified. Check browser storage.');
      return true;
    }
    function record(draft: SavedRequest, destination: Destination, submissionId?: string) {
      if (
        draft.destination &&
        (draft.destination.threadId !== destination.threadId ||
          (draft.destination.host && draft.destination.host !== destination.host))
      )
        return false;
      if (!submissionId && draft.held) return current(draft);
      return put(draft, {
        destination,
        approvalPending: !submissionId,
        status: 'queued',
        codexSubmissionId: submissionId,
        codexScreenshotIncluded: !!submissionId && !!draft.attachmentId,
      });
    }
    function fresh() {
      const v = recent.current;
      return editor && v.page === editor.getCurrentPageId() && Date.now() - v.at < ttl ? v : undefined;
    }
    function remember(boardId: string, id: string) {
      const card = lookup(boardId, id);
      if (!editor || !card) return;
      recent.current = {
        page: editor.getCurrentPageId(),
        at: Date.now(),
        card,
        thread: fresh()?.thread,
        board: boardId,
      };
    }
    function inspect(ids: readonly string[]) {
      const cards: SavedRequest[] = [],
        threads: NonNullable<DraftContext['thread']>[] = [];
      let invalid = false,
        board: string | undefined;
      for (const id of ids) {
        const shape = editor?.getShape(id as TLShapeId);
        if (!shape) continue;
        if (shape.type === 'custom' && shape.props.name === REQUEST_PIECE) {
          const state = shape.props.state;
          const card = lookup(String(state?.boardId), String(state?.requestId));
          if (card) cards.push(card);
          else invalid = true;
        } else if (shape.type === 'custom' && shape.props.name === REQUEST_BOARD) board = id;
        else if (shape.type === 'custom' && shape.props.name === threadWidgetName) {
          const ref = threadRef.safeParse(shape.props.state);
          if (ref.success) threads.push(ref.data);
        } else if (shape.type === 'text' || shape.type === 'bookmark') {
          const tid = exactThreadId(
            shape.type === 'bookmark' ? shape.props.url : editor?.getShapeUtil(shape).getText(shape),
          );
          if (tid) threads.push({ threadId: tid });
        }
      }
      // A page can have multiple views of the exact same thread.
      const unique = new Map(threads.map((t) => [(t.host ?? '') + ':' + t.threadId, t]));
      return { cards, threads: [...unique.values()], board, invalid };
    }
    function note() {
      if (!enabled || !editor) return;
      const ids = editor.getSelectedShapeIds();
      const { cards, threads, board, invalid } = inspect(ids);
      if (!ids.length) return;
      const previous = fresh();
      const imageOnly = ids.length === 1 && editor.getShape(ids[0])?.type === 'image';
      const clear =
        invalid || cards.length > 1 || threads.length > 1 || (!threads.length && !cards.length && !board && !imageOnly);
      recent.current = {
        page: editor.getCurrentPageId(),
        at: Date.now(),
        board,
        card: clear
          ? undefined
          : (cards[0] ?? (board && board !== previous?.card?.boardId ? undefined : previous?.card)),
        thread: clear ? undefined : (threads[0] ?? previous?.thread),
      };
    }
    function snapshot(selection: CanvasSelection | null) {
      if (!enabled || !selection) return selection;
      const { cards, board } = inspect(selection.selectedIds);
      const selected =
        cards.length === 1 ? cards[0] : board && fresh()?.card?.boardId === board ? fresh()?.card : undefined;
      return selected ? { ...selection, request: selected } : selection;
    }
    const resolve: DraftService['resolve'] = (selection, query, supplied) => {
      if (!enabled || !editor || !selection || selection.pageId !== editor.getCurrentPageId())
        throw Error('Return to the original page in the private owner view. Nothing sent.');
      const { cards, threads, board, invalid } = inspect(selection.selectedIds);
      if (invalid)
        throw Error(
          'This request is already queued, unavailable or no longer saved. Check its status in Feature Requests.',
        );
      if (cards.length > 1 || threads.length > 1)
        throw Error('Choose one saved request and one destination thread. Nothing sent.');
      const prev = fresh(),
        shapes = editor.getCurrentPageShapes();
      const targets = inspect(shapes.filter(s=>s.type==='custom' && s.props.name===threadWidgetName).map(s=>s.id)).threads;
      const thread = threads[0] ?? prev?.thread ?? (targets.length===1 ? targets[0] : undefined);
      const visible = shapes
        .filter(isRequestBoard)
        .filter((s) => !board || board === s.id)
        .flatMap((s) => [...publicRows(editor, s).keys()].flatMap((id) => lookup(s.id, id) ?? []));
      const all = [...new Map(visible.map(item => [item.id, item])).values()];
      const needle=normalize(query??'').trim();
      const exact = all.filter((d) => d.text.trim() === supplied?.trim() || d.id === supplied);
      const named = needle ? all.filter((d) => normalize(d.title || requestTitle(d.text)).includes(needle)) : [];
      const candidates = named.length ? named : needle ? all.filter((d) => normalize(d.text).includes(needle)) : all;
      let draft: SavedRequest | undefined = selection.request ?? cards[0];
      if (draft && !current(draft)) throw Error('The saved draft changed. Review the latest text before queueing.');
      if (draft && needle && !candidates.some((d) => d.id === draft!.id))
        throw Error('The selected card does not match the named draft. Check the request title.');
      if(supplied && !exact.length)throw Error('The requested draft is unavailable or changed. Nothing sent.');
      if(draft && supplied && !exact.some(d=>d.id===draft!.id))throw Error('The selected and requested drafts differ. Nothing sent.');
      if (!draft && exact.length === 1) draft = exact[0];
      const matching = exact.length ? exact : candidates;
      if (!draft && prev?.card) draft = matching.find((d) => d.id === prev.card!.id);
      if (!draft && prev?.card && threads.length && !needle && !current(prev.card) && !supplied)
        throw Error(
          'The previous card changed or is already queued. Check its status in Feature Requests before retrying.',
        );
      if (!draft && matching.length === 1 && (!supplied || !!needle)) draft = matching[0];
      // Equal text is enough to queue a verbatim message. Only an unambiguous
      // source ID may receive a status update or an in-place edit.
      const matchedBody =
        !draft && exact.length > 1 && exact.every((d) => d.text.trim() === supplied?.trim() && !d.destination)
          ? supplied
          : undefined;
      return {
        thread,
        draft,
        matchedBody,
        remembered: !!draft && draft.id === prev?.card?.id,
        ambiguous: !draft && candidates.length > 1,
      };
    };
    return { lookup, current, edit, attach, screenshot, record, resolve, snapshot, note, remember, fresh };
  }, [editor, enabled, latest, update, busy, storageKey]);
  useEffect(() => {
    if (!editor || !enabled) return;
    // Restore only the exact widget that was still selected at reload. Keep
    // references local to this tab, and never manufacture a new selection
    // when the user cleared it or another object is already selected.
    const key = storageKey + ':voice-selection';
    const rememberOnReload = () => {
      const selected = editor.getOnlySelectedShape();
      const ref = threadRef.safeParse(
        selected?.type === 'custom' && selected.props.name === threadWidgetName ? selected.props.state : null,
      );
      const card = service.fresh()?.card;
      try {
        sessionStorage.setItem(
          key,
          JSON.stringify({
            page: editor.getCurrentPageId(),
            at: Date.now(),
            ...(ref.success && { widget: selected?.id, target: ref.data }),
            ...(card && service.current(card) && { board: card.boardId, request: card.id }),
          }),
        );
      } catch {
        /* Selection recall is optional. */
      }
    };
    try {
      const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      sessionStorage.removeItem(key);
      if (
        saved &&
        saved.page === editor.getCurrentPageId() &&
        Date.now() - saved.at < ttl &&
        !editor.getSelectedShapeIds().length
      ) {
        if (saved.request && saved.board) service.remember(saved.board, saved.request);
        const shape = saved.widget && editor.getShape(saved.widget);
        const ref = threadRef.safeParse(
          shape?.type === 'custom' && shape.props.name === threadWidgetName ? shape.props.state : null,
        );
        if (
          ref.success &&
          ref.data.host === saved.target?.host &&
          ref.data.threadId === saved.target?.threadId &&
          editor.getCurrentPageShapeIds().has(shape.id)
        )
          editor.select(shape.id);
      }
    } catch {
      /* Ignore invalid or unavailable session storage. */
    }
    window.addEventListener('pagehide', rememberOnReload);
    let previous = '';
    const changed = () => {
      const key = JSON.stringify([editor.getCurrentPageId(), editor.getSelectedShapeIds()]);
      if (key !== previous) {
        previous = key;
        service.note();
      }
    };
    changed();
    const off = editor.store.listen(changed, { scope: 'session' });
    return () => {
      off();
      window.removeEventListener('pagehide', rememberOnReload);
    };
  }, [editor, enabled, service, storageKey]);
  return service;
}
