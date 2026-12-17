import { isEqual, type Editor, type TLShape, type TLShapeId } from 'tldraw';
import type { BatchEdit } from '../../shared/voice-native';
import { findOpenPosition } from '../tldraw/placement';
import { boardRow, isRequestBoard, type Board } from './request-board';
import { isRequestPiece, requestPieceHeight } from './request-layout';

// A card points to board membership. The document owns its text and timestamp.
export function requestSource(editor: Editor, card: TLShape) {
  if (!isRequestPiece(card)) return;
  const { boardId, requestId } = card.props.state ?? {};
  if (typeof boardId !== 'string' || typeof requestId !== 'string') return;
  const board = editor.getShape(boardId as TLShapeId);
  if (!isRequestBoard(board)) return;
  const row = boardRow(editor, board, requestId);
  if (row) return { board, requestId, row };
}

type DraftCard = NonNullable<ReturnType<typeof requestSource>> & { shape: Board };

export function savedDraftCards(
  editor: Editor,
  selection: TLShapeId[],
  edit: BatchEdit,
): { cards: DraftCard[]; subset: boolean } {
  const page = editor.getCurrentPageId();
  const pageIds = editor.getCurrentPageShapeIds();
  if (selection.some((id) => !pageIds.has(id)) || new Set(selection).size !== selection.length)
    throw Error('The original selection changed pages or no longer exists.');
  const selected = selection.map((id) => editor.getShape(id)!);
  const board = selected.length === 1 && isRequestBoard(selected[0]) ? selected[0] : undefined;
  if (!selected.length && edit.draftScope === 'selected')
    throw Error('Select the saved draft cards or their Feature Requests widget first.');
  const subset = !board && !!selected.length;
  if (subset && selected.some((s) => !isRequestPiece(s)))
    throw Error('Select only saved draft cards, or one Feature Requests widget.');
  const all = editor.getCurrentPageShapes().filter(isRequestPiece);
  const scope = subset
    ? selected.filter(isRequestPiece)
    : all.filter((s) => !board || s.props.state?.boardId === board.id);
  const cards = scope.flatMap((shape) => {
    const source = requestSource(editor, shape);
    if (source?.row.status !== 'saved') {
      if (subset) throw Error('The selection includes a card that is not a saved draft. Select only saved drafts.');
      return [];
    }
    return [{ shape, ...source }];
  });
  if (new Set(cards.map((c) => c.board.id)).size > 1)
    throw Error('More than one board has saved drafts. Select one Feature Requests widget or its cards.');
  // One card can identify its board for a plural request. An explicit
  // "selected" or a count is a strict subset and never expands silently.
  if (subset && (edit.draftScope === 'board' || (!edit.draftScope && !edit.expectedCount && selected.length === 1))) {
    if (!cards.length) throw Error('Select a Feature Requests widget with saved drafts.');
    return savedDraftCards(editor, [cards[0].board.id], { ...edit, draftScope: undefined });
  }
  if (cards.length < 2)
    throw Error(
      'I need at least two saved draft cards. Select the Feature Requests widget to arrange its existing cards.',
    );
  const source = cards[0].board;
  if (!pageIds.has(source.id) || source.meta.requestConstellation === false || editor.isShapeHidden(source))
    throw Error('Open the cards on their original Feature Requests board before arranging them.');
  for (const { shape, row } of cards) {
    if (row.at === undefined || !Number.isFinite(row.at))
      throw Error('A saved draft has no recorded date. I can’t verify its chronological position.');
    if (shape.parentId !== page)
      throw Error('Move the cards out of their frame or group before arranging them together.');
    if (editor.isShapeHidden(shape) || editor.isShapeOrAncestorLocked(shape))
      throw Error('A saved card is hidden, pinned or locked. Reveal and unlock it before arranging the cards.');
  }
  // The existing stacking order is stable across reloads and independent
  // of the order in which a user selected cards with identical timestamps.
  cards.sort(
    (a, b) =>
      a.row.at! - b.row.at! ||
      (a.shape.index < b.shape.index ? -1 : a.shape.index > b.shape.index ? 1 : a.shape.id.localeCompare(b.shape.id)),
  );
  return { cards, subset };
}

// Offscreen cards may still have their placeholder height. Reserve the space
// their normal renderer will need, otherwise automatic growth displaces other
// cards after the assistant has already reported success. No canvas records
// are created for this measurement. Text is inert and never parsed as HTML.
function draftHeights(editor: Editor, cards: DraftCard[]) {
  const container = editor.getContainer();
  const doc = container.ownerDocument;
  const probe = doc.createElement('div');
  probe.inert = true;
  probe.dataset.private = 'true';
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;overflow:hidden;width:0;height:0';
  const nodes = cards.map(({ shape, row }) => {
    if (shape.rotation || shape.meta.requestHome || !row.text) return;
    const rendered = doc.getElementById(shape.id)?.querySelector<HTMLElement>('.request-body');
    // Culled shapes may still exist in the DOM with display:none.
    if (rendered?.offsetHeight && container.contains(rendered)) return rendered;
    const piece = doc.createElement('div');
    piece.className = 'request-piece';
    piece.style.width = shape.props.w + 'px';
    piece.style.height = '3000px';
    const scroll = doc.createElement('div');
    scroll.className = 'request-scroll';
    const body = doc.createElement('div');
    body.className = 'request-body';
    function add(tag: string, text: string) {
      const element = doc.createElement(tag);
      element.textContent = text;
      body.append(element);
    }
    if (row.title && !row.text.startsWith(row.title)) add('h3', row.title);
    add('p', row.text);
    add('button', 'Copy full text');
    scroll.append(body);
    piece.append(scroll);
    probe.append(piece);
    return body;
  });
  if (probe.childElementCount) container.append(probe);
  try {
    return nodes.map((node) => {
      if (!node) return 0;
      if (!node.offsetHeight) throw Error('Wait for the draft cards to finish loading, then try again.');
      return requestPieceHeight(node.offsetHeight);
    });
  } finally {
    probe.remove();
  }
}

// After rendering, a card's automatic height may change. Check the intended
// positions and actual gaps on every row, even outside the trace's 12-item sample.
export function checkDraftLayout(editor: Editor, items: { id: TLShapeId; x: number; y: number }[], columns: number) {
  if (!items.length || !Number.isInteger(columns) || columns < 1) return 'No complete draft layout receipt.';
  let bottom = -Infinity,
    right = -Infinity,
    previousDate = -Infinity;
  for (const [i, item] of items.entries()) {
    const card = editor.getShape(item.id);
    const bounds = editor.getShapePageBounds(item.id);
    const row = card && requestSource(editor, card)?.row;
    if (
      !card ||
      !bounds ||
      !editor.getCurrentPageShapeIds().has(item.id) ||
      editor.isShapeHidden(card) ||
      row?.status !== 'saved' ||
      row.at === undefined ||
      row.at < previousDate
    )
      return 'I could not confirm the saved draft order at card ' + (i + 1) + '.';
    if (Math.abs(bounds.x - item.x) > 0.75 || Math.abs(bounds.y - item.y) > 0.75)
      return 'Card ' + (i + 1) + ' changed position after layout.';
    if (i % columns === 0 ? bounds.y < bottom : bounds.x < right)
      return 'The rendered cards overlap at card ' + (i + 1) + '.';
    previousDate = row.at;
    bottom = Math.max(bounds.maxY, bottom);
    right = bounds.maxX;
  }
}

export function savedDraftLayout(editor: Editor, selection: TLShapeId[], edit: BatchEdit) {
  const { cards, subset } = savedDraftCards(editor, selection, edit);
  const source = cards[0].board;
  const ids = cards.map((c) => c.shape.id);
  const moving = new Set(ids);
  const bounds = cards.map((c) => editor.getShapePageBounds(c.shape)!);
  const anchor = editor.getShapePageBounds(source);
  if (!anchor || bounds.some((b) => !b || ![b.x, b.y, b.w, b.h].every(Number.isFinite)))
    throw Error('I could not measure all saved cards.');
  const gap = 20;
  const width = Math.max(...bounds.map((b) => b.w));
  const measured = draftHeights(editor, cards);
  const heights = bounds.map((b, i) => Math.max(b.h, measured[i]));
  const totalHeight = heights.reduce((sum, h) => sum + h, 0);
  const columns =
    ids.length <= 4 ? 1 : Math.min(ids.length, Math.max(2, Math.round(Math.sqrt((1.4 * totalHeight) / width))));
  let y = 0;
  const offsets: { x: number; y: number }[] = [];
  for (let i = 0; i < ids.length; i += columns) {
    const row = heights.slice(i, i + columns);
    row.forEach((_, col) => offsets.push({ x: col * (width + gap), y }));
    y += Math.max(...row) + gap;
  }
  // Find space for the whole block so individual collisions cannot reorder it.
  const preferred = {
    x: subset ? Math.min(...bounds.map((b) => b.x)) : anchor.maxX + gap,
    y: subset ? Math.min(...bounds.map((b) => b.y)) : anchor.y,
    w: columns * (width + gap) - gap,
    h: y - gap,
  };
  const occupied = editor
    .getCurrentPageShapes()
    .filter((s) => !moving.has(s.id) && !editor.isShapeHidden(s))
    .flatMap((s) => editor.getShapePageBounds(s) ?? []);
  const start = findOpenPosition(preferred, occupied, gap);
  const points = offsets.map((p) => ({ x: start.x + p.x, y: start.y + p.y }));
  return {
    ids,
    points,
    columns,
    ties: cards.some((c, i) => i > 0 && cards[i - 1].row.at === c.row.at),
    verify() {
      if (!isEqual(source, editor.getShape(source.id))) throw Error('The source drafts changed during layout.');
      for (const { shape, requestId, row } of cards) {
        const current = editor.getShape(shape.id);
        const checked = current && requestSource(editor, current);
        if (!checked || checked.board.id !== source.id || checked.requestId !== requestId || !isEqual(checked.row, row))
          throw Error('Could not verify the original saved drafts.');
      }
    },
  };
}
