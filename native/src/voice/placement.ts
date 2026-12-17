import type { CanvasViewContext } from '../../shared/canvas-commands';
import { findOpenPosition } from '../tldraw/placement';

type Footprint = { w: number; h: number };
const defaultFootprint = { w: 560, h: 590 };

/** Resolve semantic anchors from the editor, then use the same solver as manual add. */
export function voicePlacement(view: CanvasViewContext | null, args: Record<string, unknown>, size: Footprint = defaultFootprint) {
  if (!view) return undefined;
  const normalize = (id: string) => id.replace(/^shape:/, '');
  const anchor = typeof args.nearObjectId === 'string' ? normalize(args.nearObjectId) : null;
  const selected = new Set(view.selectedIds.map(normalize));
  const viewport = view.viewport;
  // The original voice tool used a 32px gutter. The compact canvas uses 28px.
  const gap = args.side === 'below' || args.side === 'right' ? 32 : 28;
  const chosenInk = args.placement==='sketch' && view.shapes.some(shape=>shape.type==='draw'&&selected.has(normalize(shape.id)));
  const targets = view.shapes.filter(shape => {
    if (anchor) return normalize(shape.id) === anchor;
    if (args.placement === 'sketch') {
      const b = shape.bounds;
      return shape.type === 'draw' && (!chosenInk||selected.has(normalize(shape.id))) && b && b.x < viewport.x + viewport.w && b.x + b.w > viewport.x && b.y < viewport.y + viewport.h && b.y + b.h > viewport.y;
    }
    return args.placement !== 'center' && selected.has(normalize(shape.id));
  });
  const bounds = targets.flatMap(shape => shape.bounds ? [shape.bounds] : []);
  if ((anchor || args.placement === 'sketch') && !bounds.length) throw new Error('Read or select the canvas object to place beside.');
  const occupied = view.shapes.flatMap(shape => shape.bounds ? [{ ...shape.bounds, w: Math.max(shape.bounds.w, 1), h: Math.max(shape.bounds.h, 1) }] : []);
  let preferred = { x: viewport.x + (viewport.w - size.w) / 2, y: viewport.y + (viewport.h - size.h) / 2 };
  if (bounds.length) {
    const x = Math.min(...bounds.map(b => b.x)), y = Math.min(...bounds.map(b => b.y));
    const right = Math.max(...bounds.map(b => b.x + b.w)), bottom = Math.max(...bounds.map(b => b.y + b.h));
    preferred = args.side === 'below' || args.placement === 'below' ? { x, y: bottom + gap } : { x: right + gap, y };
  }
  return findOpenPosition({ ...preferred, ...size }, occupied, gap);
}
