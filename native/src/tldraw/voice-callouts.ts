import { Box, createShapeId, toRichText, type Editor, type TLShapeId } from 'tldraw';
import { calloutsSchema } from '../../shared/voice-native';
import { revealEdits } from './focus';
import { resolveCanvasObject } from './voice-edit';

export function drawCanvasCallouts(editor: Editor | null, raw: unknown) {
  const callouts = calloutsSchema.parse(raw);
  if (!editor || editor.getIsReadonly()) throw new Error('Open an editable canvas to place annotations.');
  const viewport = editor.getViewportPageBounds();
  const plans = callouts.map((callout, index) => {
    const target = callout.target || callout.kind !== 'label' || editor.getSelectedShapeIds().length === 1
      ? resolveCanvasObject(editor, callout.target) : undefined;
    const bounds = target ? editor.getShapePageBounds(target) : undefined;
    if (target && !bounds) throw new Error('I couldn’t locate the object for this annotation.');
    if (callout.kind === 'label' && !callout.text) throw new Error('Give the label text.');
    return { ...callout, target, bounds, id: createShapeId(), offset: index * 34 };
  });
  const mark = editor.markHistoryStoppingPoint('Annotate canvas');
  try {
    editor.run(() => {
      for (const { id, kind, target, bounds, text, color = 'red', offset } of plans) {
        const meta = { presentCallout: true };
        if (kind === 'label') {
          editor.createShape({ id, type: 'text', x: bounds ? bounds.x : viewport.x + 32,
            y: bounds ? bounds.y - 38 - offset : viewport.y + 32 + offset, meta,
            props: { richText: toRichText(text!), color, size: 'm' } });
        } else if (kind === 'box' && bounds) {
          editor.createShape({ id, type: 'geo', x: bounds.x - 10, y: bounds.y - 10, meta,
            props: { w: bounds.w + 20, h: bounds.h + 20, geo: 'rectangle', color, labelColor: color, fill: 'none',
              dash: 'solid', ...(text ? { richText: toRichText(text) } : {}) } });
        } else if (kind === 'arrow' && bounds && target) {
          // Prefer the side with room for the arrow and its label, including
          // other arrows already bound to the same object.
          const reach = Math.max(132, Math.min(320, 56 + (text?.length ?? 0) * 13));
          const rise = 40 + offset;
          const score = (right: boolean) => {
            const area = new Box(right ? bounds.maxX + 6 : bounds.x - reach, bounds.y - rise, reach - 6, rise + bounds.h / 2);
            return (viewport.contains(area) ? 0 : .25) + editor.getCurrentPageShapes().filter(shape => {
              if (shape.id === target.id || editor.isShapeHidden(shape)) return false;
              const other = editor.getShapePageBounds(shape);
              return other && area.collides(other);
            }).length;
          };
          const right = score(true) < score(false);
          editor.createShape({ id, type: 'arrow', x: right ? bounds.maxX + reach : bounds.x - reach, y: bounds.y - rise, meta,
            props: { start: { x: 0, y: 0 }, end: { x: right ? -reach : reach, y: rise + bounds.h / 2 },
              color, labelColor: color, dash: 'solid', ...(text ? { richText: toRichText(text) } : {}) } });
          editor.createBinding({ type: 'arrow', fromId: id, toId: target.id, props: {
            terminal: 'end', normalizedAnchor: { x: right ? 1 : 0, y: .5 }, isExact: false, isPrecise: true,
          } });
        }
      }
    });
    if (plans.some(plan => !editor.getShape(plan.id)?.meta.presentCallout ||
      (plan.kind === 'arrow' && !editor.getBindingsFromShape(plan.id, 'arrow').some(binding => binding.toId === plan.target?.id)))) {
      throw new Error('The canvas did not confirm all annotations.');
    }
  } catch (error) {
    editor.bailToMark(mark);
    throw error;
  }
  const annotationIds = plans.map(plan => plan.id);
  const targetIds = Array.from(new Set(plans.flatMap(plan => plan.target ? [plan.target.id] : []))) as TLShapeId[];
  revealEdits(editor, [...annotationIds, ...targetIds]);
  return { status: 'verified', annotationIds, targetIds,
    message: 'Added ' + annotationIds.length + (annotationIds.length === 1 ? ' canvas annotation.' : ' canvas annotations.') };
}
