import { type Editor, type TLShapeId } from 'tldraw';

// Keep the capture inside the PRESENT room. Exclude drafts, account panels,
// form values, participant media, embeds and remote images.
function includeElement(element: HTMLElement) {
  if (!(element instanceof Element)) return true;
  if (element.matches('.toast') && element.textContent?.includes('canvas annotation')) return false;
  if (element.matches('input, textarea, select, iframe, video, audio, .canvas-media-frame, .people, .popover, .voice-panel, [data-private]')) return false;
  if (element instanceof HTMLImageElement && element.src) {
    const url = new URL(element.src, location.href);
    if (url.origin !== location.origin && !['blob:', 'data:'].includes(url.protocol)) return false;
  }
  return true;
}

export const nextPaint = () => new Promise<void>(resolve => {
  const timer = setTimeout(resolve, 150);
  requestAnimationFrame(() => { clearTimeout(timer); resolve(); });
});

export async function captureAppView(editor: Editor, ids: string[] = []) {
  const root = editor.getContainer().closest<HTMLElement>('.present-room');
  if (!root) throw new Error('The PRESENT view is not mounted.');
  const page = editor.getCurrentPageId();
  const { toCanvas } = await import('html-to-image');
  await nextPaint();
  const width = window.innerWidth, height = window.innerHeight;
  const zoom = editor.getZoomLevel(), camera = editor.getCamera();
  const rendered = () => page === editor.getCurrentPageId() && ids.every(id => {
    const shape = editor.getShape(id as TLShapeId);
    if (!shape || editor.isShapeHidden(shape)) return false;
    const el = root.querySelector<HTMLElement>('.tl-shape[data-shape-id="' + CSS.escape(id) + '"]');
    if (!el) return false;
    const box = el.getBoundingClientRect(), style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 && box.left < width && box.top < height &&
      style.visibility !== 'hidden' && style.opacity !== '0';
  });
  if (!rendered()) await nextPaint();
  if (!rendered()) throw new Error('The annotations or their targets aren’t visible in this view.');
  const canvas = await toCanvas(root, {
    width, height, pixelRatio: Math.min(1, 1440 / Math.max(width, height)),
    backgroundColor: '#f6f5f0', skipFonts: true, filter: includeElement,
    style: { overflow: 'hidden', position: 'relative' },
  });
  const now = editor.getCamera();
  if (!rendered() || camera.x !== now.x || camera.y !== now.y || zoom !== now.z) {
    throw new Error('The view changed during capture. Try the screenshot again.');
  }
  return canvas;
}

export function encodeCapture(canvas: HTMLCanvasElement) {
  for (const quality of [.86, .72, .54, .38]) {
    const result = canvas.toDataURL('image/jpeg', quality);
    if (result.startsWith('data:image/jpeg;base64,') && result.length <= 1_500_000) return result;
  }
  throw new Error('The screenshot was too large to attach.');
}
