import { isEqual, toRichText, type Editor, type TLShape, type TLShapeId } from 'tldraw';
import { requestSource } from '../requests/draft-layout';
import { isRequestBoard } from '../requests/request-board';
import { requestTitle } from '../../shared/feature-request';
import { fitCanvas } from './focus';
import { edgePosition, voiceEditSchema } from '../../shared/voice-native';

const types = new Set(['arrow', 'bookmark', 'draw', 'embed', 'frame', 'geo', 'group', 'highlight', 'image', 'line', 'note', 'text', 'video']);
const bare = (id: string) => id.replace(/^shape:/, '');
const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const approx = (a: number, b: number) => Math.abs(a - b) < .75;
const samePoint = (a: { x: number; y: number }, b: { x: number; y: number }) => approx(a.x, b.x) && approx(a.y, b.y);
const timer = (shape: TLShape): boolean => shape.type === 'present-widget' && shape.props.kind === 'timer';

// Room controls stay at screen size while the timer scales with the canvas.
// Measure only controls across the timer's final width, including the native palette.
export function timerCornerPoint(editor: Editor, corner: string, size: { w: number; h: number }) {
  const screen = editor.getViewportScreenBounds(), zoom = editor.getZoomLevel();
  const width = size.w * zoom, height = size.h * zoom;
  let left = corner.endsWith('left') ? screen.x + 16 : screen.maxX - width - 16;
  const top = corner.startsWith('top');
  let edge = top ? screen.y + 16 : screen.maxY - 16;
  const room = editor.getContainer().closest('.present-room');
  // The desktop palette grows vertically on deselection. Leave its column free
  // so clicking away won't obscure the countdown or its controls.
  const palette = room?.querySelector('.tlui-layout__top__right .tlui-style-panel')?.getBoundingClientRect();
  if (corner === 'top-right' && palette?.width && palette.left - width >= screen.x + 28) {
    left = palette.left - width - 12;
  }
  const controls = top
    ? '.topbar, .invite, .people, .activity-switcher, .canvas-tools-button, .tlui-menu-zone, .tlui-layout__top__right .tlui-style-panel'
    : '.bottom-area, .ask-trigger, .composer, .voice-caption, .tlui-main-toolbar__inner, .tlui-navigation-panel';
  for (const control of room?.querySelectorAll(controls) ?? []) {
    const rect = control.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.right <= left || rect.left >= left + width ||
      getComputedStyle(control).visibility === 'hidden') continue;
    edge = top ? Math.max(edge, rect.bottom + 12) : Math.min(edge, rect.top - 12);
  }
  return editor.screenToPage({ x: left, y: top ? edge : edge - height });
}

export function resolveCanvasObject(editor: Editor, reference?: string, exclude?: TLShapeId) {
  const shapes = editor.getCurrentPageShapes().filter(shape => shape.id !== exclude && !editor.isShapeHidden(shape));
  if (!reference) {
    const selected = shapes.filter(shape => editor.getSelectedShapeIds().includes(shape.id));
    if (selected.length !== 1) throw new Error('Select one canvas object or name it.');
    return selected[0];
  }
  const id = shapes.find(shape => bare(shape.id) === bare(reference));
  if (id) return id;
  if (reference.startsWith('shape:')) throw Error('This shape is missing or hidden on the current page.');
  const needle = normalize(reference);
  if (!needle) throw Error('Select an object or provide its exact ID.');
  if (/^feature requests(?: widget| board)?$/.test(needle)) {
    const boards = shapes.filter(isRequestBoard);
    if (boards.length === 1) return boards[0];
    if (boards.length > 1) throw Error('More than one Feature Requests widget is visible. Use the exact widget ID.');
  }
  const labels = shapes.map(shape => {
    const row = requestSource(editor, shape)?.row;
    if (row) return { shape, text: normalize(row.text), heading: normalize(row.title || requestTitle(row.text)) };
    const text = editor.getShapeUtil(shape).getText(shape) ?? '';
    const title = 'title' in shape.props && typeof shape.props.title === 'string' ? shape.props.title : '';
    return { shape, text: normalize(text || title), heading: normalize((text || title).split(/[\n:]/, 1)[0]) };
  });
  const exact = labels.filter(item => item.heading === needle || item.text === needle);
  const matches = exact.length ? exact : labels.filter(item => ` ${item.text} `.includes(` ${needle} `));
  if (matches.length === 1) return matches[0].shape;
  if (matches.length > 1) throw new Error(`More than one canvas object matches “${reference}”. Select the one you mean.`);
  const otherText = shapes.filter(shape => shape.type === 'text');
  if (exclude && needle === 'prompt' && otherText.length === 1) return otherText[0];
  throw new Error(`I couldn’t find “${reference}” on this page.`);
}

export function editCanvasObject(editor: Editor | null, raw: unknown) {
  const input = voiceEditSchema.parse(raw);
  if (!editor) throw new Error('Open the canvas before editing an object.');
  if (editor.getIsReadonly()) throw new Error('This canvas is read-only.');
  const selected = editor.getSelectedShapes();
  const shape = input.targetType === 'timer' && !input.target && !selected.some(timer)
    ? (() => {
        const matches = editor.getCurrentPageShapes().filter(item => timer(item) && !editor.isShapeHidden(item));
        if (matches.length !== 1) throw new Error('Select the timer you want to edit.');
        return matches[0];
      })()
    : resolveCanvasObject(editor, input.target);
  if (input.targetType && (input.targetType === 'timer' ? !timer(shape) : shape.type !== input.targetType)) {
    throw new Error(`Select the ${input.targetType === 'text' ? 'text box' : input.targetType} you want to edit.`);
  }
  const positionOnly = !types.has(shape.type) && !timer(shape);
  if (positionOnly && (input.scale !== undefined || input.color || input.labelColor || input.text !== undefined || (!input.objectPlacement && !input.alignment)))
    throw new Error('I can move or align this object. Use its widget controls for other changes.');
  if (editor.isShapeOrAncestorLocked(shape)) throw new Error('Unlock the object before editing it.');
  if (timer(shape) && input.objectPlacement) editor.stopCameraAnimation();

  let commandMark: string | undefined;
  const results: Record<string, { status: 'applied' | 'already_set' | 'failed' | 'unsupported'; detail: string }> = {};
  const current = () => editor.getShape(shape.id)!;
  const bindingIdentity = () => JSON.stringify(editor.getBindingsInvolvingShape(shape.id, 'arrow')
    .sort((a, b) => a.id.localeCompare(b.id)));
  const bindings = bindingIdentity();
  const change = (name: string, detail: string, apply: () => void, verify: () => boolean, applied?: string) => {
    if (verify()) {
      results[name] = { status: 'already_set', detail: `Already ${detail}.` };
      return;
    }
    const before = current();
    commandMark ??= editor.markHistoryStoppingPoint('Voice edit');
    const mark = editor.markHistoryStoppingPoint(`Voice ${name}`);
    try {
      apply();
      const after = current();
      if (name === 'color' && before.type === 'text') {
        if (!after || after.type !== 'text' || after.props.color !== input.color) {
          throw new Error('The original text box did not show the requested color.');
        }
        if (!isEqual(after, { ...before, props: { ...before.props, color: input.color } })) {
          throw new Error('The edit also changed the text box’s content, formatting, position, or other properties.');
        }
      }
      if (!after || after.type !== shape.type || bindingIdentity() !== bindings ||
        (positionOnly && !isEqual(after, { ...before, x: after.x, y: after.y })) ||
        (name !== 'text' && JSON.stringify('richText' in before.props && before.props.richText) !== JSON.stringify('richText' in after.props && after.props.richText)) ||
        (timer(shape) && JSON.stringify(before.props) !== JSON.stringify({ ...after.props,
          w: 'w' in before.props ? before.props.w : undefined, h: 'h' in before.props ? before.props.h : undefined })) ||
        !verify()) throw new Error('readback');
      results[name] = { status: 'applied', detail: applied ?? `Confirmed ${detail}.` };
    } catch (error) {
      editor.bailToMark(mark);
      results[name] = { status: 'failed', detail: error instanceof Error && error.message !== 'readback' ? error.message : `Couldn’t verify ${detail}.` };
    }
  };

  if (input.text !== undefined) {
    const text = input.text;
    const type = shape.type;
    if (type !== 'text' && type !== 'arrow' && type !== 'note' && type !== 'geo') {
      results.text = { status: 'unsupported', detail: 'This shape has no editable text.' };
    } else {
      change('text', shape.type === 'arrow' ? `arrow label “${text}”` : `text “${text}”`,
        () => editor.updateShape({ id: shape.id, type, props: { richText: toRichText(text) } }),
        () => (editor.getShapeUtil(current()).getText(current()) ?? '') === text);
    }
  }

  const boundArrow = shape.type === 'arrow' && editor.getBindingsFromShape(shape.id, 'arrow').length > 0;
  if (input.scale !== undefined) {
    const factor = input.scale;
    const before = editor.getShapePageBounds(shape.id);
    if (boundArrow || !before || !editor.getShapeUtil(shape).canResize(shape)) {
      results.resize = { status: 'unsupported', detail: boundArrow ? 'Resize the connected objects to change a bound arrow’s span.' : 'This shape does not support resizing.' };
    } else {
      const minWidth = timer(shape) ? 220 : 0;
      const minHeight = timer(shape) ? 160 : 0;
      const width = Math.max(minWidth, before.w * factor);
      const height = Math.max(minHeight, before.h * factor);
      change('resize', `size ${Math.round(width)} × ${Math.round(height)}`,
        () => editor.resizeShape(shape.id, { x: factor, y: factor }, { scaleOrigin: before.point, mode: 'scale_shape' }),
        () => {
          const actual = editor.getShapePageBounds(shape.id);
          return !!actual && approx(actual.w, width) && approx(actual.h, height);
        });
    }
  }

  const translate = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const before = editor.getPointInParentSpace(current(), from);
    const after = editor.getPointInParentSpace(current(), to);
    editor.updateShape({ id: shape.id, type: shape.type, x: current().x + after.x - before.x, y: current().y + after.y - before.y });
  };

  // When both axes are requested, check each separately. A move above a
  // reference fixes Y and an explicit left/right alignment fixes X.
  const anchors = new Map<string, TLShapeId>();
  const referenceShape = (reference: string) => {
    const id = anchors.get(reference) ?? resolveCanvasObject(editor, reference, shape.id).id;
    anchors.set(reference, id);
    return id;
  };
  const alignment = input.alignment;
  const alignX = alignment?.edge === 'left' || alignment?.edge === 'right';
  const placement = input.objectPlacement;
  const independent = placement && 'side' in placement &&
    (placement.side === 'above' || placement.side === 'below') === alignX;
  if (placement) {
    try {
      const from = editor.getShapePageBounds(shape.id);
      if (boundArrow || !from) {
        results.move = { status: 'unsupported', detail: boundArrow ? 'Move the connected objects to reposition a bound arrow.' : 'This shape has no measurable bounds.' };
      } else {
        const box = 'reference' in placement
          ? editor.getShapePageBounds(referenceShape(placement.reference))
          : editor.getViewportPageBounds();
        if (!box) throw new Error('I couldn’t measure the reference object.');
        const gap = 16;
        let point;
        let detail;
        if ('side' in placement) {
          point = {
            above: { x: box.x, y: box.y - from.h - gap },
            below: { x: box.x, y: box.maxY + gap },
            left: { x: box.x - from.w - gap, y: box.y },
            right: { x: box.maxX + gap, y: box.y },
          }[placement.side];
          if (alignment && independent) {
            if (alignX) point.x = from.x;
            else point.y = from.y;
          }
          detail = `position ${['left', 'right'].includes(placement.side) ? placement.side + ' of' : placement.side} “${placement.reference}”`;
        } else if ('corner' in placement && placement.corner !== 'center' && timer(shape)) {
          point = timerCornerPoint(editor, placement.corner, from);
          if (point.x < box.x || point.y < box.y || point.x + from.w > box.maxX || point.y + from.h > box.maxY) {
            throw new Error('The timer won’t fit in that corner at this zoom. Zoom out or make it smaller.');
          }
          detail = `position at ${placement.corner} of the view`;
        } else if ('corner' in placement) {
          point = {
            x: placement.corner === 'center' ? box.center.x - from.w / 2 : placement.corner.endsWith('left') ? box.x + gap : box.maxX - from.w - gap,
            y: placement.corner === 'center' ? box.center.y - from.h / 2 : placement.corner.startsWith('top') ? box.y + gap : box.maxY - from.h - gap,
          };
          detail = `position at ${placement.corner} of the view`;
        } else if ('deltaX' in placement) {
          point = { x: from.x + placement.deltaX, y: from.y + placement.deltaY };
          detail = 'position by ' + placement.deltaX + ', ' + placement.deltaY + ' canvas units';
        } else {
          point = placement;
          detail = `position at ${Math.round(point.x)}, ${Math.round(point.y)}`;
        }
        change('move', detail, () => translate(from, point),
          () => {
            const actual = editor.getShapePageBounds(shape.id);
            return !!actual && samePoint(actual, point);
          }, 'Moved ' + detail.replace(/^position /, '').replace(/^at /, 'to ') + '.');
      }
    } catch (error) {
      results.move = { status: 'failed', detail: 'Couldn’t move the object. ' + (error instanceof Error ? error.message : 'Check the reference.') };
    }
  }
  if (alignment) {
    const { edge, reference } = alignment;
    const detail = edge + ' edge aligned with “' + reference + '”';
    try {
      const from = editor.getShapePageBounds(shape.id);
      if (boundArrow || !from) {
        results.align = { status: 'unsupported', detail: boundArrow ? 'A bound arrow cannot be aligned separately.' : 'This shape has no measurable edge.' };
      } else {
        const anchor = referenceShape(reference);
        const box = editor.getShapePageBounds(anchor);
        if (!box) throw new Error('The reference has no measurable edge.');
        const delta = edgePosition(box, edge) - edgePosition(from, edge);
        if (placement && !independent && !approx(delta, 0) &&
            (results.move.status === 'applied' || results.move.status === 'already_set')) {
          results.align = { status: 'unsupported', detail: 'Aligning the ' + edge + ' edge would undo the requested position.' };
        } else {
          const point = { x: from.x + (alignX ? delta : 0), y: from.y + (alignX ? 0 : delta) };
          change('align', detail, () => translate(from, point), () => {
            const actual = editor.getShapePageBounds(shape.id);
            const referenceBox = editor.getShapePageBounds(anchor);
            return !!actual && !!referenceBox && samePoint(actual, point) &&
              approx(edgePosition(actual, edge), edgePosition(referenceBox, edge));
          }, 'Aligned the ' + edge + ' edge with “' + reference + '”.');
        }
      }
    } catch (error) {
      results.align = { status: 'failed', detail: 'Couldn’t align the ' + edge + ' edge. ' + (error instanceof Error ? error.message : 'Check the reference.') };
    }
  }
  for (const property of ['color', 'labelColor'] as const) {
    const color = input[property];
    if (!color) continue;
    const name = property === 'color' ? 'color' : 'label color';
    const read = () => (current().props as Record<string, unknown>)[property];
    if (read() === undefined) {
      results[property] = { status: 'unsupported', detail: `This shape does not expose a ${name}.` };
    } else {
      change(property, `${name} ${color.replaceAll('-', ' ')}`,
        () => editor.updateShape({ id: shape.id, type: shape.type, props: { [property]: color } }),
        () => read() === color, 'Set the ' + name + ' to ' + color.replaceAll('-', ' ') + '.');
    }
  }
  if (commandMark) editor.squashToMark(commandMark);
  // A close-up of the selection can put the new position outside the view.
  // Leave the camera alone when the result is already visible.
  const moved = results.move?.status === 'applied' || results.align?.status === 'applied';
  const finalBounds = moved && editor.getShapePageBounds(shape.id);
  if (finalBounds && !editor.getViewportPageBounds().contains(finalBounds)) {
    fitCanvas(editor, [shape.id, ...new Set(anchors.values())], 0, false);
  }
  const outcomes = Object.values(results);
  if (!outcomes.length) throw new Error('Specify a position, alignment, size, color, or text change.');
  const verified = outcomes.filter(item => item.status === 'applied' || item.status === 'already_set').length;
  return { shapeId: shape.id, status: verified === outcomes.length ? 'verified' : verified ? 'partial' : 'failed',
    changes: results, message: outcomes.map(item => item.detail).join(' ') };
}
