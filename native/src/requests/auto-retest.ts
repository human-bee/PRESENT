import { Box, createTLStore, defaultBindingUtils, defaultShapeUtils, Editor, isEqual, type TLShapeId } from 'tldraw';
import { getAssetUrls } from '@tldraw/assets/selfHosted';
import { commandTraceSchema, type CommandTrace } from '../../shared/dogfood';
import { voiceColor } from '../../shared/voice-native';
import { editCanvasObject } from '../tldraw/voice-edit';

export const verdicts = { verified: 'Verified', broken: 'Still broken', human: 'Needs human testing' };
export type Verdict = keyof typeof verdicts;
export type Replay = { verdict: Verdict; detail: string; images?: [string, string] };
const human = (detail: string): Replay => ({ verdict: 'human', detail });

async function render(editor: Editor, id: TLShapeId, bounds: Box) {
  const scale = Math.min(1.5, 420 / bounds.w, 200 / bounds.h);
  const image = await editor.toImage([id], { format: 'png', bounds, scale, pixelRatio: 1, padding: 0, background: false });
  const bitmap = await createImageBitmap(image.blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  if (!data.some((channel, i) => i % 4 === 3 && channel > 24)) throw new Error('No visible pixels.');
  return { pixels: data, image: canvas.toDataURL() };
}

// No model, arbitrary instructions, room mutations, or widget scripts. Re-run only
// literal, single-selection edits whose captured starting state can be reproduced.
export async function replayEdit(source: Editor, raw?: CommandTrace): Promise<Replay> {
  const trace = commandTraceSchema.safeParse(raw).data;
  if (!trace || trace.action !== 'edit' || trace.targets.length !== 1 || trace.selected.length !== 1 ||
      trace.targets[0] !== trace.selected[0]) return human('No supported single-selection edit was recorded.');
  const plan = trace.edit;
  const color = plan?.color;
  if (!plan || (!color && !plan.scale) || plan.alignment || plan.objectPlacement || plan.text || plan.labelColor ||
      (color && plan.scale)) return human('This command needs a manual replay.');
  const id = trace.targets[0] as TLShapeId;
  const original = trace.before.find(item => item.id === id), shape = source.getShape(id);
  const initialColor = voiceColor.safeParse(original?.color).data;
  if (!original || !shape || !initialColor || shape.type !== original.type || (shape.type !== 'text' && shape.type !== 'geo') ||
      shape.parentId !== trace.pageId || shape.isLocked || shape.rotation || original.bindings?.length ||
      source.getBindingsInvolvingShape(id).length || original.visibility !== 'visible' ||
      (source.getShapeUtil(shape).getText(shape) ?? '') !== (original.text ?? '') || initialColor === color) {
    return human('The original text or shape could not be reproduced safely.');
  }
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;left:-20000px;top:0;width:1024px;height:768px;pointer-events:none';
  container.setAttribute('aria-hidden', 'true');
  document.body.appendChild(container);
  const utils = { shapeUtils: defaultShapeUtils, bindingUtils: defaultBindingUtils };
  const store = createTLStore(utils);
  let editor: Editor | undefined;
  try {
    editor = new Editor({ ...utils, store, tools: [], autoFocus: false, getContainer: () => container,
      options: { text: source.getTextOptions() }, fontAssetUrls: getAssetUrls({ baseUrl: '/tldraw-assets' }).fonts });
    editor.createShape({ ...shape, parentId: editor.getCurrentPageId(), meta: {},
      x: original.bounds.x, y: original.bounds.y, props: { ...shape.props, color: initialColor } });
    editor.select(id);
    const before = editor.getShape(id)!, box = editor.getShapePageBounds(id)!;
    if (Math.abs(box.w - original.bounds.w) > 1 || Math.abs(box.h - original.bounds.h) > 1) {
      return human('The original dimensions have changed.');
    }
    const frame = new Box(box.x - 10, box.y - 10, box.w * Math.max(1, plan.scale ?? 1) + 20,
      box.h * Math.max(1, plan.scale ?? 1) + 20);
    const first = await render(editor, id, frame);
    const receipt = editCanvasObject(editor, plan);
    const after = editor.getShape(id), end = editor.getShapePageBounds(id);
    if (!after || !end) return { verdict: 'broken', detail: 'Replay lost the original object.' };
    const second = await render(editor, id, frame);
    const changed = first.pixels.some((value, i) => Math.abs(value - second.pixels[i]) > 12);
    const matches = color ? isEqual(after, { ...before, props: { ...before.props, color } })
      : Math.abs(end.w - box.w * plan.scale!) < 1 && Math.abs(end.h - box.h * plan.scale!) < 1 &&
        editor.getShapeUtil(after).getText(after) === source.getShapeUtil(shape).getText(shape);
    const passed = matches && changed && receipt.shapeId === id && receipt.status === 'verified';
    return { verdict: passed ? 'verified' : 'broken', images: [first.image, second.image],
      detail: passed ? 'Isolated canvas replay matched the requested ' + (color ? 'color' : 'size') + ' and changed the rendered pixels.'
        : 'Replay failed the object or visual comparison.' };
  } catch {
    return human('The isolated canvas could not complete a reliable visual comparison.');
  } finally {
    editor?.dispose(); store.dispose(); container.remove();
  }
}
