import type { TLDocument, TLRecord } from '@tldraw/tlschema';
import type { ClassicShape } from './classic-shapes';
import { FEATURE_REQUEST_LIMIT } from './feature-request';

export const REQUEST_BOARD = 'FeatureRequests';
export const REQUEST_PIECE = 'FeatureRequestItem';
export type Board = ClassicShape<'custom'>;

const states = ['open', 'saved', 'discarded', 'submitted', 'queued', 'delivered', 'delivery_failed', 'needs_attention', 'ready', 'passed', 'failed'] as const;
export type SharedRequest = {
  text: string; status: typeof states[number]; fix?: string; check?: 'verified' | 'broken' | 'human'; title?: string; at?: number; approvalPending?: boolean;
};

// tldraw diffs individual keys of meta, but replaces a nested props.state map
// wholesale. Independent requests must not compete for the same sync key.
export const prefix = 'request:';
export function readRow(raw: unknown): SharedRequest | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const { text, status, fix, check, at, title, approvalPending } = raw as SharedRequest;
  if (typeof text !== 'string' || !states.includes(status)) return;
  if (status === 'discarded') return { text: '', status, ...(Number.isFinite(at) && { at }) };
  return { text: text.slice(0, FEATURE_REQUEST_LIMIT), status,
    ...(approvalPending === true && status === 'queued' && { approvalPending: true }),
    ...((check === 'verified' || check === 'broken' || check === 'human') && { check }),
    ...(typeof fix === 'string' && { fix: fix.slice(0, 600) }),
    ...(typeof title === 'string' && { title: title.slice(0, 100) }),
    ...(Number.isFinite(at) && { at }) };
}

// Widgets, cards and agents resolve the same native document entry by id. An
// inline row is an older board or a conflicting import, never a private receipt.
export function requestValue(doc: TLDocument | undefined, board: Board, id: string) {
  const key = prefix + id;
  const member = board.meta[key] ?? board.props.state?.[id];
  return readRow(member === true ? doc?.meta[key] : member);
}

// Only resolve a requested card. A general room read should not expand every
// request or expose private owner metadata, attachments and host preferences.
export function cardRequest(records: ReadonlyMap<string, TLRecord>, shape: TLRecord) {
  if (shape.typeName !== 'shape' || shape.type !== 'custom' || shape.props.name !== REQUEST_PIECE) return;
  const { boardId, requestId } = shape.props.state ?? {};
  if (typeof boardId !== 'string' || typeof requestId !== 'string') return;
  const board = records.get(boardId), doc = records.get('document:document');
  if (board?.typeName !== 'shape' || board.type !== 'custom' || board.props.name !== REQUEST_BOARD) return;
  const row = requestValue(doc?.typeName === 'document' ? doc : undefined, board, requestId);
  if (row && row.status !== 'discarded') return { id: requestId, ...row };
}

// Convert existing exact copies in one native transaction. Keep membership,
// object identity, geometry, order, timestamps and every unknown field intact.
// Different versions of an id are never resolved by arbitrary traversal order.
export function normalizeRoomRecords(doc: TLDocument, records: Iterable<TLRecord>) {
  const candidates = new Map<string, { row: Board['meta'][string]; boards: Board[] }>();
  const conflicts = new Set<string>();
  for (const board of records) {
    if (board.typeName !== 'shape' || board.type !== 'custom' || board.props.name !== REQUEST_BOARD) continue;
    for (const [key, row] of Object.entries(board.meta)) {
      if (!key.startsWith(prefix) || row === true) continue;
      const id = key.slice(prefix.length);
      if (!id || !readRow(row) || Object.hasOwn(board.props.state ?? {}, id)) {
        conflicts.add(key);
        continue;
      }
      const group = candidates.get(key) ?? { row: doc.meta[key] ?? row, boards: [] };
      if (JSON.stringify(group.row) !== JSON.stringify(row)) conflicts.add(key);
      group.boards.push(board);
      candidates.set(key, group);
    }
    for (const id of Object.keys(board.props.state ?? {})) conflicts.add(prefix + id);
  }
  const boards = new Map<string, Board>();
  const meta = { ...doc.meta };
  for (const [key, group] of candidates) {
    if (conflicts.has(key)) continue;
    meta[key] = group.row;
    for (const board of group.boards) {
      const update = boards.get(board.id) ?? { ...board, meta: { ...board.meta } };
      update.meta[key] = true;
      boards.set(board.id, update);
    }
  }
  return boards.size ? [{ ...doc, meta }, ...boards.values()] : [];
}
