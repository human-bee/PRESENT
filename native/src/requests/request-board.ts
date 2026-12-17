import { TLDOCUMENT_ID, createShapeId, type Editor, type TLShape, type TLShapeId } from 'tldraw';
import { REQUEST_BOARD, prefix, requestValue, type Board, type SharedRequest } from '../../shared/room-data';
import { arrangeRequests } from './request-layout';
import { fitCanvas } from '../tldraw/focus';
import { findOpenPosition } from '../tldraw/placement';
import type { Verdict } from './auto-retest';
import type { FeatureDraft } from './use-feature-requests';

export { REQUEST_BOARD, type Board, type SharedRequest };
export function isRequestBoard(shape?: TLShape): shape is Board {
  return shape?.type === 'custom' && shape.props.name === REQUEST_BOARD;
}

export function currentBoard(editor: Editor | null) {
  return editor?.getCurrentPageShapes().find(isRequestBoard);
}

// Reopening the tool frames the original shape, preserving its geometry and the
// user's selection. Background requests must leave the camera alone.
export function requestBoard(editor: Editor | null, reveal = false): TLShapeId {
  if (!editor) throw new Error('Open the canvas to review feature requests.');
  let shape = currentBoard(editor);
  if (!shape) {
    if (editor.getIsReadonly()) throw new Error('This canvas is read-only.');
    const id = createShapeId();
    const view = editor.getViewportPageBounds();
    const narrow = editor.getViewportScreenBounds().w < 600;
    const size = narrow ? { w: 360, h: 484 } : { w: 492, h: 450 };
    const position = findOpenPosition({ ...size, x: view.center.x - size.w / 2, y: view.center.y - size.h / 2 },
      editor.getCurrentPageShapes().flatMap(item => editor.getShapePageBounds(item) ?? []));
    editor.markHistoryStoppingPoint('Add feature requests');
    editor.createShape<Board>({ id, type: 'custom', ...position, meta: { requestConstellation: true },
      props: { ...size, name: REQUEST_BOARD, customComponent: id.slice(6), state: {} } });
    shape = editor.getShape<Board>(id);
    if (!isRequestBoard(shape)) throw new Error('The feature request shape could not be created.');
  }
  if (reveal && shape.meta.requestConstellation === undefined && !editor.getIsReadonly() && !editor.isShapeOrAncestorLocked(shape)) {
    editor.updateShape({ id: shape.id, type: 'custom', meta: { requestConstellation: true } });
    arrangeRequests(editor, shape, [...publicRows(editor, shape)].filter(([, row]) => row.status !== 'open' && row.status !== 'discarded').map(([id]) => id));
  }
  if (reveal) fitCanvas(editor, [shape.id], 0, false);
  return shape.id;
}

export type RequestRow = SharedRequest & { id: string; local?: FeatureDraft };

export function boardRow(editor: Editor | null, board: Board, id: string) {
  return requestValue(editor?.store.get(TLDOCUMENT_ID), board, id);
}

export function publicRows(editor: Editor | null, board?: Board) {
  const rows = new Map<string, SharedRequest>();
  if (!board) return rows;
  const ids = new Set([...Object.keys(board.props.state ?? {}),
    ...Object.keys(board.meta).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))]);
  for (const id of ids) {
    const row = boardRow(editor, board, id);
    if (row && (row.status !== 'open' || row.text.trim())) rows.set(id, row);
  }
  return rows;
}

function project(entry: FeatureDraft, fix = entry.retest?.summary): SharedRequest {
  if (entry.status === 'discarded') return { text: '', status: 'discarded' };
  const status = fix ? (entry.retest?.summary === fix ? entry.retest.result : 'ready')
    : entry.codexDeliveryTurnId?'delivered':entry.status === 'failed' ? 'delivery_failed' : entry.receipt?.destination ? 'delivered'
    : entry.error ? 'needs_attention' : entry.status;
  // History doesn't carry the private trace. Treat an attachment on an
  // unbound receipt as potentially containing a voice report.
  const privateReport = entry.trace ? 'Voice command report' : !entry.boardId && entry.receipt?.screenshotAttached ? 'Request with attachment' : undefined;
  return { text: privateReport ?? entry.text, status,
    ...(entry.approvalPending && status === 'queued' && {approvalPending: true}),
    ...(!privateReport && entry.title && { title: entry.title }), ...(fix && { fix }) };
}

export function isRetest(row: SharedRequest) {
  return row.status === 'ready' || row.status === 'passed' || row.status === 'failed';
}

// The document supplies the shared index. A local reference adds private
// controls, never the authority to send a request copied from the document.
export function requestRows(editor: Editor | null, board: Board | undefined, entries: FeatureDraft[], fixes: Record<string, { summary: string }>, source = publicRows(editor, board)) {
  const rows = new Map<string, RequestRow>();
  for (const [id, row] of source) rows.set(id, { id, ...row });
  for (const entry of entries) {
    const id = entry.id, shared = rows.get(id);
    if (shared?.status === 'discarded' || entry.status === 'discarded') {
      rows.set(id, { id, text: '', status: 'discarded' });
      continue;
    }
    const own = project(entry, fixes[id]?.summary);
    if (shared && !entry.receipt && !entry.codexDeliveryTurnId && (isRetest(shared) || ['submitted', 'delivered'].includes(shared.status))) continue;
    const row = shared && (isRetest(shared) || !isRetest(own)) ? shared : own;
    rows.set(id, { ...row, id, local: entry });
  }
  const priority = (row: RequestRow) => row.status === 'ready' ? 0 : row.status === 'discarded' ? 2 : 1;
  return [...rows.values()].sort((a, b) => priority(a) - priority(b) || (b.at ?? 0) - (a.at ?? 0) || a.id.localeCompare(b.id));
}

// An older receipt without a board ID belongs to one board only. Prefer an
// existing reference, including on a different page, over the current view.
function receiptBoard(editor: Editor, entry: FeatureDraft) {
  let first: Board | undefined;
  for (const page of editor.getPages()) {
    for (const id of editor.getPageShapeIds(page)) {
      const shape = editor.getShape(id);
      if (!isRequestBoard(shape)) continue;
      if (boardRow(editor, shape, entry.id)) return shape;
      first ??= shape;
    }
  }
  return first;
}

// A receipt recovered from this room's owned history can predate the board.
// Never auto-publish an unbound private draft, or create a board on login.
export function writeRequest(editor: Editor | null, entry: FeatureDraft, fix?: string, recordResult = false, check?: Verdict) {
  if (!entry.boardId && !entry.receipt) return;
  if (!editor || editor.getIsReadonly()) throw new Error('The canvas is unavailable for editing.');
  let shape = entry.boardId && editor.getShape(entry.boardId);
  if (!shape && entry.receipt) shape = receiptBoard(editor, entry);
  if (!shape && !entry.boardId) return;
  if (!isRequestBoard(shape) || editor.isShapeOrAncestorLocked(shape)) throw new Error('The request card is missing or locked.');
  const existing = boardRow(editor, shape, entry.id);
  const row = project(entry, fix);
  if (check && row.status === 'ready') row.check = check;
  if (row.status === 'open' && !row.text && !existing) return;
  if (existing) {
    if (existing.status === 'discarded') return;
    if (isRetest(existing) && (!row.fix || (!recordResult && row.fix === existing.fix && (!check || existing.status !== 'ready' || check === existing.check)))) return;
    if (!entry.receipt && ['submitted', 'delivered'].includes(existing.status)) return;
    if (entry.receipt && !entry.boardId && entry.receipt.screenshotAttached) row.text = existing.text;
    if (row.status === existing.status && row.text === existing.text && row.fix === existing.fix && row.title === existing.title && row.check === existing.check && row.approvalPending === existing.approvalPending) return;
  }
  const key = prefix + entry.id;
  const legacy = shape.props.state;
  const props = legacy && Object.hasOwn(legacy, entry.id)
    ? { state: Object.fromEntries(Object.entries(legacy).filter(([id]) => id !== entry.id)) } : {};
  const at = existing?.at ?? entry.submittedAt ?? Date.now();
  const doc = editor.store.get(TLDOCUMENT_ID);
  if (!doc) throw new Error('The room document is unavailable.');
  const value = { ...row, at };
  const member = shape.meta[key];
  editor.run(() => {
    // Conflicting imported copies are independent until the author resolves them.
    if (member !== true && (member || doc.meta[key] || (legacy && Object.hasOwn(legacy, entry.id)))) {
      if (!existing) throw new Error('This request already belongs to another board.');
      editor.updateShape<Board>({ id: shape.id, type: 'custom', props, meta: { [key]: value } });
      return;
    }
    editor.store.put([{ ...doc, meta: { ...doc.meta, [key]: value } }]);
    if (member !== true) editor.updateShape<Board>({ id: shape.id, type: 'custom', props, meta: { [key]: true } });
  }, { history: 'ignore' });
  if (shape.meta.requestConstellation && (!existing || existing.status === 'open') &&
      row.status !== 'open' && row.status !== 'discarded' && shape.parentId === editor.getCurrentPageId()) {
    arrangeRequests(editor, shape, [entry.id]);
  }
}

// Sync batches canvas edits. An immediate reload can beat the first push, even
// though localStorage already holds the latest draft. Only replay our own edits
// to a card that still existed at pagehide. Never replay a network submission.
export function recoverRequestBoard(editor: Editor, key: string, entries: FeatureDraft[]) {
  const pending = sessionStorage.getItem(key);
  if (!pending || editor.getIsReadonly()) return;
  sessionStorage.removeItem(key);
  const { id, page, x, y, w, h, at, ids } = JSON.parse(pending);
  if (Date.now() - at > 30000 || page !== editor.getCurrentPageId()) return;
  const drafts = entries.filter(entry => entry.boardId === id && Array.isArray(ids) && ids.includes(entry.id));
  if (!drafts.length) return;
  if (!editor.getShape(id) && !currentBoard(editor)) {
    editor.createShape<Board>({ id, type: 'custom', x, y,
      props: { w, h, name: REQUEST_BOARD, customComponent: id.slice(6), state: {} } });
  }
  const shape = editor.getShape(id);
  if (!isRequestBoard(shape)) return;
  for (const entry of drafts) {
    const row = boardRow(editor, shape, entry.id);
    if (!row || row.text === entry.text) writeRequest(editor, entry);
  }
}
