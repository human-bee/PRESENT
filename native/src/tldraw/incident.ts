import { Box, type Editor, type TLShape, type TLShapeId } from 'tldraw';
import type { CommandTrace, ShapeObservation } from '../../shared/dogfood';
import { readTimer, timerStatus } from '../../shared/timer';
import { captureAppView, encodeCapture } from './app-capture';
import { resolveCanvasObject } from './voice-edit';

export const rect = ({ x, y, w, h }: Box) => ({ x, y, w, h });
export const asShapeId = (id: string) => (id.startsWith('shape:') ? id : 'shape:' + id) as TLShapeId;

export function findObject(editor: Editor, reference?: string, exclude?: TLShapeId) {
  try { return resolveCanvasObject(editor, reference, exclude).id; }
  catch { return undefined; }
}

function paint(editor: Editor, shape: TLShape, bounds: Box): Pick<ShapeObservation, 'visibility' | 'painted'> {
  if (editor.isShapeHidden(shape)) return { visibility: 'hidden' };
  const viewport = editor.getViewportPageBounds();
  if (bounds.maxX < viewport.x || bounds.x > viewport.maxX || bounds.maxY < viewport.y || bounds.y > viewport.maxY) return { visibility: 'offscreen' };
  if (document.visibilityState === 'hidden') return { visibility: 'unknown' };
  const element = editor.getContainer().querySelector<HTMLElement>('.tl-shape[data-shape-id="' + CSS.escape(shape.id) + '"]');
  if (!element) return { visibility: 'unmounted' };
  const style = getComputedStyle(element);
  if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return { visibility: 'hidden' };
  const box = element.getBoundingClientRect();
  const label = element.querySelector<HTMLElement>('.tl-rich-text p, .tl-text-content p, .ProseMirror p');
  return { visibility: 'visible', painted: { x: box.x, y: box.y,
    ...(label && { text: (label.parentElement?.innerText ?? label.innerText).slice(0, 500), ink: getComputedStyle(label).color }) } };
}

export function observeObjects(editor: Editor, ids: string[]) {
  const page = editor.getCurrentPageShapeIds();
  return Array.from(new Set(ids)).slice(0, 13).flatMap((id): ShapeObservation[] => {
    const shape = editor.getShape(asShapeId(id));
    if (!shape || !page.has(shape.id)) return [];
    const bounds = editor.getShapePageBounds(shape);
    if (!bounds) return [];
    const props = shape.props;
    const text = editor.getShapeUtil(shape).getText(shape);
    const timer = shape.type === 'present-widget' && shape.props.kind === 'timer' ? readTimer(shape.props.data) : undefined;
    const bindings = editor.getBindingsInvolvingShape(shape.id, 'arrow').slice(0, 6)
      .map(item => [item.id, item.fromId, item.props.terminal, item.toId].join(' ')).sort();
    return [{
      id: shape.id, type: shape.type, bounds: rect(bounds), selected: editor.getSelectedShapeIds().includes(shape.id),
      ...paint(editor, shape, bounds), ...(text != null && { text: text.slice(0, 500) }),
      ...('title' in props && typeof props.title === 'string' && { title: props.title.slice(0, 120) }),
      ...('color' in props && typeof props.color === 'string' && { color: props.color }),
      ...('labelColor' in props && typeof props.labelColor === 'string' && { labelColor: props.labelColor }),
      ...(timer && { timer: { durationMs: timer.durationMs, endsAt: timer.endsAt, running: timerStatus(timer, Date.now()).running } }),
      ...(bindings.length && { bindings }),
    }];
  });
}

// Mark the captured pixels only. Capturing a bug must not move the selection or add an undo step.
export async function captureIncident(editor: Editor, trace: CommandTrace) {
  if (editor.getCurrentPageId() !== trace.pageId) throw new Error('The original canvas page has changed.');
  const highlighted = trace.targets.map(id => trace.after.find(item => item.id === id) ?? trace.before.find(item => item.id === id));
  const objects = [...highlighted, ...trace.after.filter(item => item.id === trace.referenceId || item.id === trace.alignmentId)];
  const boxes = objects.flatMap(item => item ? [Box.From(item.bounds)] : []);
  const bounds = trace.action === 'view' && trace.viewAfter ? Box.From(trace.viewAfter.viewport) : boxes.length ? Box.Common(boxes).expandBy(48) : Box.From(trace.viewport);
  const candidates = editor.getCurrentPageShapesSorted().filter(shape => {
    const box = editor.getShapePageBounds(shape.id);
    return box && !editor.isShapeHidden(shape) && box.maxX >= bounds.x && box.x <= bounds.maxX && box.maxY >= bounds.y && box.y <= bounds.maxY;
  });
  const absent = new Set(trace.after.filter(item => item.visibility === 'hidden' || item.visibility === 'unmounted').map(item => item.id));
  const omitted = candidates.filter(shape => shape.type === 'present-widget' && shape.props.kind !== 'timer');
  if (trace.action === 'annotate' || trace.action === 'view' || trace.action === 'batch_edit' || omitted.length) {
    try {
      const screen = await captureAppView(editor);
      const paint = screen.getContext('2d');
      if (!paint) throw new Error('The image could not be rendered.');
      const ratio = screen.width / window.innerWidth;
      paint.scale(ratio, ratio);
      highlighted.forEach((shape, index) => {
        if (!shape) return;
        const { x, y } = editor.pageToScreen(shape.bounds);
        const zoom = editor.getZoomLevel();
        paint.strokeStyle = paint.fillStyle = '#ce3928';
        paint.lineWidth = 3;
        paint.strokeRect(x - 5, y - 5, shape.bounds.w * zoom + 10, shape.bounds.h * zoom + 10);
        paint.beginPath();
        paint.arc(x - 5, y - 5, 12, 0, Math.PI * 2);
        paint.fill();
        paint.fillStyle = '#fff';
        paint.font = 'bold 14px system-ui';
        paint.textAlign = 'center';
        paint.fillText(String(index + 1), x - 5, y);
      });
      return encodeCapture(screen);
    } catch {
      // Keep the original native evidence when a DOM capture isn't available.
    }
  }
  const native = candidates.filter(shape => !absent.has(shape.id) && !omitted.includes(shape));
  const scale = Math.min(2, 1360 / Math.max(bounds.w, bounds.h, 1));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(300, Math.round(bounds.w * scale));
  canvas.height = Math.max(100, Math.round(bounds.h * scale)) + 44;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('A screenshot could not be created.');
  ctx.fillStyle = '#fffef9';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const left = (canvas.width - bounds.w * scale) / 2;
  if (native.length) {
    const image = await editor.toImage(native, { format: 'png', bounds, scale, padding: 0, pixelRatio: 1, background: true });
    const bitmap = await createImageBitmap(image.blob);
    ctx.drawImage(bitmap, left, 44, bounds.w * scale, bounds.h * scale);
    bitmap.close();
  }
  ctx.fillStyle = '#213b31';
  ctx.fillRect(0, 0, canvas.width, 44);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 15px system-ui';
  const title = trace.discrepancies.length ? 'Check reported success' : 'Voice command · ' + trace.action;
  ctx.fillText(title + (omitted.length ? ' · HTML widgets omitted' : ''), 14, 27, canvas.width - 28);
  highlighted.forEach((shape, index) => {
    if (!shape) return;
    const x = left + (shape.bounds.x - bounds.x) * scale - 5;
    const y = 44 + (shape.bounds.y - bounds.y) * scale - 5;
    ctx.strokeStyle = ctx.fillStyle = '#ce3928';
    ctx.lineWidth = 3;
    ctx.setLineDash(absent.has(shape.id) || !trace.after.some(item => item.id === shape.id) ? [6, 4] : []);
    ctx.strokeRect(x, y, shape.bounds.w * scale + 10, shape.bounds.h * scale + 10);
    ctx.beginPath();
    const cx = Math.max(13, x), cy = Math.max(57, y);
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.fillText(String(index + 1), cx, cy + 5);
  });
  return canvas.toDataURL('image/jpeg', .84);
}
