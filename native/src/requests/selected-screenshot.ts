import type { Editor, TLImageShape } from 'tldraw';
import { encodeCapture } from '../tldraw/app-capture';
import { featureImageSchema } from '../../shared/feature-request';

// Decode the selected asset itself rather than exporting the viewport. tldraw
// can render an empty rectangle during a reload or a pending asset upload.
export async function selectedScreenshot(editor: Editor, shape: TLImageShape) {
  const url = await editor.resolveAssetUrl(shape.props.assetId, { shouldResolveToOriginal: true });
  if (!url || new URL(url, location.href).origin !== location.origin)
    throw Error('Wait for the selected screenshot to upload to PRESENT, then ask to attach it again.');
  const source = new Image();
  source.src = url;
  try {
    await source.decode();
  } catch {
    throw Error('The saved image could not be loaded. Check the screenshot on the canvas. Nothing sent.');
  }
  const { crop, flipX, flipY } = shape.props;
  const { naturalWidth: w, naturalHeight: h } = source;
  const x = (crop?.topLeft.x ?? 0) * w,
    y = (crop?.topLeft.y ?? 0) * h;
  const width = (crop?.bottomRight.x ?? 1) * w - x,
    height = (crop?.bottomRight.y ?? 1) * h - y;
  if (!(width > 0 && height > 0 && x >= 0 && y >= 0 && x + width <= w + 0.001 && y + height <= h + 0.001))
    throw Error('This image crop could not be verified. Check the selected image.');
  const scale = Math.min(1, 2048 / Math.max(width, height));
  const surface = document.createElement('canvas');
  surface.width = Math.max(1, Math.round(scale * width));
  surface.height = Math.max(1, Math.round(scale * height));
  const ctx = surface.getContext('2d');
  if (!ctx) throw Error('Image export is unavailable. Reopen the canvas.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, surface.width, surface.height);
  ctx.translate(flipX ? surface.width : 0, flipY ? surface.height : 0);
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
  ctx.drawImage(source, x, y, width, height, 0, 0, surface.width, surface.height);
  const png = surface.toDataURL('image/png');
  return featureImageSchema.safeParse(png).success ? png : encodeCapture(surface);
}
