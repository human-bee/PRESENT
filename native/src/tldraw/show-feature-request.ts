import { createShapeId, toRichText, type Editor, type TLShapeId } from 'tldraw';
import type { CanvasSelection } from '../../shared/canvas-commands';
import type { FeatureRequestInput } from '../../shared/feature-request';
import { nextPaint } from './app-capture';
import { rememberEdit } from './assistant-history';
import { fitCanvas } from './focus';
import { firstFreeTopBelow } from './placement';
import { observeObjects } from './incident';
import { resolveCanvasObject } from './voice-edit';

const gap = 24;

function promptAnchor(editor: Editor, request: FeatureRequestInput, selection?: CanvasSelection | null) {
  if (selection && selection.pageId !== editor.getCurrentPageId()) {
    throw new Error('The original prompt is on a different page. Nothing was added.');
  }
  if (request.target) return resolveCanvasObject(editor, request.target);
  // Missing voice selection and empty selection are both meaningful. Never
  // substitute the current selection or a shape whose text happens to match an ID.
  const ids = selection === undefined ? editor.getSelectedShapeIds() : selection?.selectedIds ?? [];
  if (ids.length !== 1) {
    if (request.placement === 'below') throw new Error('Select one prompt before asking to place a request below it. Nothing was added.');
    return;
  }
  const anchor = editor.getShape(ids[0] as TLShapeId);
  if (!anchor || !editor.getCurrentPageShapeIds().has(anchor.id) || editor.isShapeHidden(anchor)) {
    throw new Error('The originally selected prompt is missing or hidden. Nothing was added.');
  }
  return anchor;
}

function occupied(editor: Editor, anchorId: TLShapeId, id: TLShapeId) {
  const skip = new Set([anchorId, id, ...editor.getShapeAncestors(anchorId).map(parent => parent.id)]);
  return editor.getCurrentPageShapes().flatMap(shape => {
    if (skip.has(shape.id) || shape.type === 'group' || editor.isShapeHidden(shape)) return [];
    const box = editor.getShapeMaskedPageBounds(shape.id);
    return box ? [box] : [];
  });
}

export async function showFeatureRequest(editor: Editor | null, request: FeatureRequestInput, text: string, selection?: CanvasSelection | null) {
  if (!editor) throw new Error('Open the canvas before showing a feature request.');
  if (editor.getIsReadonly()) throw new Error('This canvas is read-only.');
  const anchor = promptAnchor(editor, request, selection);
  const box = anchor && editor.getShapePageBounds(anchor.id);
  if (anchor && !box) throw new Error('I couldn’t measure the selected prompt.');
  const view = editor.getViewportPageBounds();
  const x = box?.x ?? view.x + Math.max(24, view.w / 10);
  const y = box ? box.maxY + gap : view.y + 44;
  const id = createShapeId();
  const matchesText = () => {
    const shape = editor.getShape(id);
    return shape?.type === 'text' && editor.getCurrentPageShapeIds().has(id) && !editor.isShapeHidden(shape)
      && editor.getShapeUtil(shape).getText(shape) === text;
  };
  const expectedGap = rememberEdit(editor, () => {
    const mark = editor.markHistoryStoppingPoint('Show feature request on canvas');
    try {
      editor.createShape({
        id, type: 'text', parentId: editor.getCurrentPageId(), x, y,
        props: { color: 'black', richText: toRichText(text), autoSize: false, w: Math.max(340, Math.min(600, box?.w ?? 480)) },
      });
      const measured = editor.getShapePageBounds(id);
      if (!matchesText() || !measured) throw new Error('The canvas could not create the requested native text box.');
      const top = anchor && box ? firstFreeTopBelow(box, measured, occupied(editor, anchor.id, id), gap) : y;
      if (top !== y) editor.updateShape({ id, type: 'text', y: top });
      const bounds = editor.getShapePageBounds(id);
      if (!bounds || Math.abs(bounds.x - x) > 0.5 || Math.abs(bounds.y - top) > 0.5) {
        throw new Error('The canvas did not place the feature request at the requested position.');
      }
      return box ? top - box.maxY : 0;
    } catch (error) {
      editor.bailToMark(mark);
      throw error;
    }
  });

  // Do not steal a new selection made while the assistant was composing.
  const live = editor.getSelectedShapeIds();
  if (!selection || (selection.selectedIds.length === live.length && live.every((item, i) => item === selection.selectedIds[i]))) {
    editor.select(id);
  }
  editor.stopCameraAnimation();
  fitCanvas(editor, anchor ? [anchor.id, id] : [id], 0, false);
  const receipt = { status: 'shown_on_canvas', sent: false, shapeIds: [id], copyableText: [text] };
  if (!anchor) return { ...receipt, message: 'Added one text box to the canvas. Nothing was sent.' };

  // Allow font layout and the camera to settle, then re-read both original IDs.
  // Never roll back across an await: someone else may already have edited them.
  const fonts = [...editor.fonts.getShapeFontFaces(anchor.id), ...editor.fonts.getShapeFontFaces(id)];
  await Promise.all(fonts.map(font => editor.fonts.ensureFontIsLoaded(font)));
  await nextPaint();
  await nextPaint();
  const reference = editor.getShapePageBounds(anchor.id);
  const placed = editor.getShapePageBounds(id);
  if (!reference || !placed || !matchesText() || !editor.getCurrentPageShapeIds().has(anchor.id) ||
      Math.abs(placed.x - reference.x) > 0.5 || Math.abs(placed.y - reference.maxY - expectedGap) > 0.5 ||
      placed.y < reference.maxY || occupied(editor, anchor.id, id).some(other =>
        other.x < placed.maxX && other.maxX > placed.x && other.y < placed.maxY && other.maxY > placed.y)) {
    throw new Error('The canvas changed after the write. I couldn’t verify placement below the original prompt. Nothing was sent.');
  }
  const visible = observeObjects(editor, [anchor.id, id]);
  if (visible.length !== 2 || visible.some(shape => shape.visibility !== 'visible')) {
    throw new Error('The text box was created, but I couldn’t verify both boxes were visible. Nothing was sent.');
  }
  const distance = placed.y - reference.maxY;
  const before = visible[0].painted, after = visible[1].painted;
  if (!before || !after || Math.abs(before.x - after.x) > 1 ||
      Math.abs(after.y - before.y - (reference.h + distance) * editor.getZoomLevel()) > 1) {
    throw new Error('The text box was created, but its on-screen position didn’t match the requested placement. Nothing was sent.');
  }
  const heading = visible[0].text?.split('\n')[0].trim();
  const label = heading && heading.length > 48 ? heading.slice(0, 47).replace(/\s+\S*$/, '') + '…' : heading;
  const name = label ? '“' + label + '”' : 'the original selection';
  return {
    ...receipt, placement: 'below', anchorId: anchor.id,
    verifiedPlacement: { anchorId: anchor.id, gap: distance, leftAligned: true, overlap: false },
    message: distance > gap + 0.5
      ? 'Verified below ' + name + ' in the first free space in its column. Nothing was sent.'
      : 'Verified directly below ' + name + ' without overlap. Nothing was sent.',
  };
}
