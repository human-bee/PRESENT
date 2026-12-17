import { createShapeId, type Editor, type TLShape } from 'tldraw';
import { REQUEST_PIECE } from '../../shared/room-data';
import type { Board } from './request-board';
import { fitCanvas } from '../tldraw/focus';
import { findOpenPosition } from '../tldraw/placement';

// Round once in page units for both the live ResizeObserver and a preflight
// measurement of a card that tldraw hasn't mounted yet.
export function requestPieceHeight(bodyHeight: number) {
  return Math.max(138, Math.min(3000, Math.ceil((bodyHeight + 92) / 8) * 8));
}

export { REQUEST_PIECE };
export function isRequestPiece(shape: TLShape): shape is Board {
  return shape.type === 'custom' && shape.props.name === REQUEST_PIECE;
}

function pieces(editor: Editor, board: Board) {
  return editor.getCurrentPageShapes().filter(isRequestPiece).filter(s => s.props.state?.boardId === board.id);
}

function frame(editor: Editor, shapes: Board[]) {
  fitCanvas(editor, shapes.map(s => s.id), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240, false);
}

export function foldRequests(editor: Editor, board: Board) {
  if (editor.getIsReadonly() || editor.isShapeOrAncestorLocked(board)) return;
  editor.markHistoryStoppingPoint('Fold request cards');
  editor.updateShape({ id: board.id, type: board.type, meta: { requestConstellation: false } });
  frame(editor, [board]);
}

// The shape holds a reference only. Moving it never copies the draft, private
// receipt or controls. Geometry is shared, but framing is local to the click.
export function arrangeRequests(editor: Editor, board: Board, ids: string[], gather = false) {
  const bounds = editor.getShapePageBounds(board);
  if (!bounds || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(board)) return;
  const linked = pieces(editor, board);
  const root = editor.getCurrentPageId();
  const toMove = new Map(linked.filter(s => gather && board.meta.requestConstellation !== false && !s.meta.requestHome && s.parentId === root && !s.rotation &&
    !editor.isShapeOrAncestorLocked(s) && ids.includes(String(s.props.state?.requestId))).map(s => [s.props.state!.requestId, s]));
  const moving = new Set([...toMove.values()].map(s => s.id));
  const occupied: Parameters<typeof findOpenPosition>[0][] = editor.getCurrentPageShapes().filter(s => !moving.has(s.id)).flatMap(s => editor.getShapePageBounds(s) ?? []);
  const placed: Board['id'][] = [];
  if (gather) editor.markHistoryStoppingPoint('Arrange request cards');
  editor.run(() => {
    if (gather && !board.meta.requestConstellation) {
      editor.updateShape({ id: board.id, type: board.type, meta: { requestConstellation: true } });
    }
    let x = bounds.maxX + 20, y = bounds.y, column = 0;
    const height = Math.max(bounds.h, Math.ceil(Math.sqrt(ids.length * 1.5)) * 154);
    for (const requestId of ids) {
      const existing = toMove.get(requestId);
      if (!existing && linked.some(s => s.props.state?.requestId === requestId)) continue;
      const w = existing?.props.w ?? 328, h = existing?.props.h ?? 138;
      if (y > bounds.y && y + h > bounds.y + height) {
        x += column + 16;
        y = bounds.y;
        column = 0;
      }
      column = Math.max(column, w);
      const point = findOpenPosition({ x, y, w, h }, occupied, 16);
      occupied.push({ ...point, w, h });
      y += h + 16;
      if (existing) {
        editor.updateShape({ id: existing.id, type: 'custom', ...point });
      } else {
        const id = createShapeId('request-' + board.id.slice(6) + '-' + requestId);
        if (editor.getShape(id)) continue;
        editor.createShape<Board>({ id, parentId: root, type: 'custom', ...point,
          props: { w, h, name: REQUEST_PIECE, customComponent: id.slice(6), state: { boardId: board.id, requestId } } });
        placed.push(id);
      }
    }
  }, { history: gather ? 'record' : 'ignore' });
  if (gather) frame(editor, [board, ...linked, ...placed.flatMap(id => editor.getShape<Board>(id) ?? [])]);
}

export function toggleRequestFocus(editor: Editor, board: Board, piece: Board) {
  if (editor.getIsReadonly() || editor.isShapeOrAncestorLocked(piece)) return;
  const home = piece.meta.requestHome;
  if (home && typeof home === 'object' && !Array.isArray(home) &&
      typeof home.x === 'number' && typeof home.y === 'number' &&
      typeof home.w === 'number' && typeof home.h === 'number') {
    editor.markHistoryStoppingPoint('Return to requests');
    editor.updateShape<Board>({ id: piece.id, type: 'custom', x: home.x, y: home.y,
      props: { w: home.w, h: home.h }, meta: { requestHome: null } });
    frame(editor, [board, ...pieces(editor, board)]);
    return;
  }
  const { x, y, props: { w, h } } = piece;
  const size = { w: Math.max(448, w), h: Math.max(382, h) };
  const point = findOpenPosition({ x, y, ...size }, editor.getCurrentPageShapes()
    .filter(s => s.id !== piece.id).flatMap(s => editor.getShapePageBounds(s) ?? []), 16);
  editor.markHistoryStoppingPoint('Focus request');
  editor.updateShape<Board>({ id: piece.id, type: 'custom', ...point, props: size,
    meta: { requestHome: { x, y, w, h } } });
  frame(editor, [piece]);
}
