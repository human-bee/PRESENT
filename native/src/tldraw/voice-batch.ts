import { savedDraftLayout } from '../requests/draft-layout';
import type { CanvasSelection } from '../../shared/canvas-commands';
import { isEqual, type Editor, type TLShape, type TLShapeId } from 'tldraw';
import { batchEditSchema, edgePosition } from '../../shared/voice-native';
import { editCanvasObject } from './voice-edit';
import { revealEdits } from './focus';

const near = (a: number, b: number) => Math.abs(a - b) < .75;
const content = (shape: TLShape) => JSON.stringify('richText' in shape.props ? shape.props.richText : null);
const color = (shape: TLShape) => 'color' in shape.props ? shape.props.color : undefined;

export function editCanvasSelection(editor: Editor | null, raw: unknown, selection?: CanvasSelection | null) {
  if (!editor || editor.getIsReadonly()) throw new Error('Open an editable canvas before changing a selection.');
  const edit = batchEditSchema.parse(raw);
  if (selection === null || (selection && selection.pageId !== editor.getCurrentPageId()))
    throw Error('The original page is unavailable. Select the cards again.');
  const selected = selection ? selection.selectedIds as TLShapeId[] : [...editor.getSelectedShapeIds()];
  if (edit.draftScope && !edit.order) throw Error('Choose oldest-first for saved draft cards.');
  if (edit.order && Object.entries(edit).some(([key, value]) => value !== undefined && !['expectedCount', 'order', 'draftScope'].includes(key)))
    throw Error('Arrange saved drafts separately from other edits.');
  const layout = edit.order ? savedDraftLayout(editor, selected, edit) : undefined;
  const ids = layout?.ids ?? selected;
  if (edit.expectedCount !== undefined && ids.length !== edit.expectedCount) {
    throw new Error('You asked for ' + edit.expectedCount + ' objects. ' + ids.length + ' are selected. Nothing changed.');
  }
  if (ids.length < 2) throw new Error('Select at least two objects to edit together.');
  if (edit.spacing && ids.length < 3) throw new Error('Select at least three objects to distribute evenly.');
  if (!layout && !edit.alignEdge && !edit.spacing && !edit.scale && !edit.color && !edit.deltaX && !edit.deltaY) {
    throw new Error('Specify an edge, spacing, movement, scale or color for the selection.');
  }
  const vertical = edit.spacing === 'vertical';
  const alignX = edit.alignEdge === 'left' || edit.alignEdge === 'right';
  if (edit.alignEdge && edit.spacing && vertical !== alignX) {
    throw new Error('The alignment and spacing use the same axis. Choose a perpendicular spacing direction.');
  }
  const bindings = (id: TLShapeId) => JSON.stringify(editor.getBindingsInvolvingShape(id, 'arrow').sort((a, b) => a.id.localeCompare(b.id)));
  const measure = (id: TLShapeId) => {
    const shape = editor.getShape(id), bounds = editor.getShapePageBounds(id);
    if (!shape || !bounds || !editor.getCurrentPageShapeIds().has(id) || editor.isShapeHidden(shape)) throw new Error('A selected shape is no longer visible on this page.');
    if (editor.isShapeOrAncestorLocked(shape)) throw new Error('Unlock the selected object ' + id + ' before editing this group.');
    return { id, shape, bounds, bindings: bindings(id) };
  };
  const original = ids.map(measure);
  for (const { shape } of original) {
    if (editor.getShapeAncestors(shape).some(parent => ids.includes(parent.id))) throw new Error('Select the parent or its children separately.');
    if ((edit.alignEdge || edit.spacing || edit.deltaX || edit.deltaY) && shape.type === 'arrow' && editor.getBindingsFromShape(shape.id, 'arrow').length) {
      throw new Error('A bound arrow must move with its endpoints. Leave it out of this selection.');
    }
  }
  const mark = editor.markHistoryStoppingPoint('Voice selection edit');
  let gap = 0;
  try {
    if (edit.scale || edit.color) {
      for (const id of ids) {
        const result = editCanvasObject(editor, { target: id, scale: edit.scale, color: edit.color });
        if (result.status !== 'verified') throw new Error(id + ' · ' + result.message);
      }
    }
    const items = ids.map(measure);
    const edge = edit.alignEdge;
    const extreme = edge === 'left' || edge === 'top' ? Math.min : Math.max;
    const line = edge ? extreme(...items.map(item => edgePosition(item.bounds, edge))) : 0;
    const start = vertical ? 'y' : 'x', size = vertical ? 'h' : 'w';
    const ordered = layout ? items : [...items].sort((a, b) => a.bounds[start] - b.bounds[start] ||
      a.bounds[vertical ? 'x' : 'y'] - b.bounds[vertical ? 'x' : 'y']);
    let cursor = ordered[0].bounds[start];
    if (edit.spacing) {
      const end = Math.max(...items.map(({ bounds }) => bounds[start] + bounds[size]));
      const available = end - cursor - items.reduce((n, item) => n + item.bounds[size], 0);
      gap = available > 0 ? available / (items.length - 1) : 16;
    }
    const plan = ordered.map(({ shape, bounds }, i) => {
      const point = layout?.points[i] ?? { x: bounds.x, y: bounds.y };
      if (edge) point[alignX ? 'x' : 'y'] += line - edgePosition(bounds, edge);
      if (edit.spacing) {
        point[start] = cursor;
        cursor += bounds[size] + gap;
      }
      point.x += edit.deltaX ?? 0;
      point.y += edit.deltaY ?? 0;
      const a = editor.getPointInParentSpace(shape, bounds), b = editor.getPointInParentSpace(shape, point);
      return { shape, point, x: shape.x + b.x - a.x, y: shape.y + b.y - a.y };
    });
    editor.updateShapes(plan.filter(item => !near(item.x, item.shape.x) || !near(item.y, item.shape.y))
      .map(({ shape, x, y }) => ({ id: shape.id, type: shape.type, x, y })));
    const after = plan.map(item => measure(item.shape.id));
    layout?.verify();
    const changes = after.map(({ shape, bounds, bindings }, i) => {
      const before = original.find(item => item.id === shape.id)!;
      const expected = plan[i].point;
      if (!near(bounds.x, expected.x) || !near(bounds.y, expected.y) || content(shape) !== content(before.shape) ||
          (shape.type === 'custom' && !isEqual(shape, { ...before.shape, x: shape.x, y: shape.y })) ||
          bindings !== before.bindings || (edit.color && color(shape) !== edit.color) ||
          (i && edit.spacing && !near(bounds[start] - after[i-1].bounds[start] - after[i-1].bounds[size], gap))) {
        throw new Error('Could not verify the requested changes to ' + shape.id + '.');
      }
      return { id: shape.id, dx: bounds.x - before.bounds.x, dy: bounds.y - before.bounds.y,
        ...(layout && { x: expected.x, y: expected.y }),
        w: bounds.w, h: bounds.h, color: color(shape), changed: JSON.stringify(shape) !== JSON.stringify(before.shape) };
    });
    const changedIds = changes.filter(item => item.changed).map(item => item.id);
    editor.squashToMark(mark);
    if (changedIds.length || layout) revealEdits(editor, ids);
    if (layout) {
      const direction = layout.columns === 1 ? 'top to bottom' : 'left to right, then down';
      const verb = changedIds.length ? 'Arranged ' : 'Already in order. Verified ';
      return { status: 'verified', shapeIds: ids, changedIds, objects: changes, order: edit.order, columns: layout.columns,
        message: verb + ids.length + ' saved drafts oldest to newest, ' + direction + '. ' +
          (layout.ties ? 'Tied dates use the existing stacking order. ' : '') + 'All remain saved and unsent.' };
    }
    const details = [
      edge && edge + ' edges aligned',
      edit.spacing && 'equal ' + edit.spacing + ' gaps of ' + Number(gap.toFixed(2)) + ' units',
      edit.color && 'color ' + edit.color,
      edit.scale && 'scale ' + Math.round(edit.scale * 100) + '%',
      (edit.deltaX || edit.deltaY) && 'offset ' + (edit.deltaX ?? 0) + ', ' + (edit.deltaY ?? 0),
    ].filter(Boolean);
    return { status: 'verified', shapeIds: ids, changedIds, objects: changes, gap: edit.spacing ? gap : undefined,
      message: (changedIds.length ? 'Updated ' + changedIds.length + ' of ' + ids.length + ' selected objects. ' : 'Already set. ') +
        'Verified ' + details.join(', ') + '.' };
  } catch (cause) {
    editor.bailToMark(mark);
    throw new Error((cause instanceof Error ? cause.message : 'The selection could not be edited.') + ' No batch changes were kept.');
  }
}
