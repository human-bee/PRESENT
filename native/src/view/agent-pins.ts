import type { Editor, TLShapeId } from 'tldraw';
import type { NativeControl } from '../../shared/native-controls';
import { pinLimit, pinWidth, pinTitle, readViewportPins, type ViewChannel } from './viewport';

// Resolve a request before changing the selection. Pinned originals are hidden
// by the viewer, so unpin and re-dock must also consult the pin list.
function resolvePins(editor: Editor, channel: ViewChannel, input: NativeControl) {
  const pinned = new Set(channel.pins.get().map(p => p.id));
  const page = editor.getCurrentPageShapeIds();
  const timer = (id: TLShapeId) => {
    const shape = editor.getShape(id);
    return shape?.type === 'present-widget' && shape.props.kind === 'timer';
  };
  if (input.id || input.value) throw new Error('Use ids for the exact canvas targets and corner for the viewport position.');
  const removing = input.command === 'unpin';
  const explicit = !!input.ids?.length;
  let ids = [...new Set((input.ids ?? editor.getSelectedShapeIds()) as TLShapeId[])];
  if (input.targetType === 'timer') {
    if (explicit && ids.some(id => !timer(id))) throw new Error('The requested target is not a timer.');
    if (!explicit) {
      ids = ids.filter(id => timer(id) && (!removing || pinned.has(id)));
      if (!ids.length) ids = [...(removing ? pinned : page)].filter(timer);
      if (ids.length !== 1) throw new Error(ids.length ? 'Select one timer or give its exact ID.' : 'No matching timer is available.');
    }
  } else if (removing && !explicit && !ids.length && pinned.size === 1) {
    ids = [...pinned];
  }
  if (!ids.length) throw new Error(removing ? 'Choose a pinned object to unpin.' : 'Select the object to pin or give its exact ID.');
  for (const id of ids) {
    if (!editor.getShape(id) || (!page.has(id) && !pinned.has(id))) throw new Error('A target is missing from this page. Read the canvas again.');
    if (removing && !pinned.has(id)) throw new Error('That object is not pinned in this view.');
    if (!pinned.has(id) && editor.isShapeHidden(id)) throw new Error('A target is hidden. Show it first or choose its pinned parent.');
    if (editor.getShapeAncestors(id).some(a => ids.includes(a.id))) throw new Error('Choose the parent or its contents separately.');
  }
  if (!removing && new Set([...pinned, ...ids]).size > pinLimit) throw new Error('Unpin an item first. This view supports up to ' + pinLimit + ' pins.');
  return ids;
}

function rendered(editor: Editor, id: TLShapeId, corner?: string) {
  const card = editor.getContainer().querySelector<HTMLElement>('.pin-card[data-pin-id="' + CSS.escape(id) + '"]');
  if (!corner) return !card && !editor.isShapeHidden(id);
  const stack = card?.closest<HTMLElement>('.pin-stack');
  if (!card || !editor.isShapeHidden(id) || stack?.dataset.corner !== corner) return false;
  const bounds = stack.getBoundingClientRect();
  const body = card.querySelector('.pin-restore, .pinned-clock, .pin-content .tl-shape');
  const rect = body?.getBoundingClientRect();
  return !!rect && rect.width > 0 && rect.height > 0 && rect.right > Math.max(0, bounds.left) &&
    rect.bottom > Math.max(0, bounds.top) && rect.left < Math.min(innerWidth, bounds.right) &&
    rect.top < Math.min(innerHeight, bounds.bottom) && !card.querySelector('[data-pin-error]');
}

async function resizePin(editor: Editor, channel: ViewChannel, input: NativeControl) {
  if (!input.scale || input.corner || input.id || input.value) throw new Error('Choose a pin and a scale factor.');
  const candidates = channel.pins.get().filter(p => p.mode !== 'hidden' &&
    (!input.targetType || p.kind === input.targetType) && (!input.ids || input.ids.includes(p.id)));
  if (candidates.length !== 1 || (input.ids && input.ids.length !== 1)) throw new Error('Choose one visible pin to resize.');
  const pin = candidates[0], original = editor.getShape(pin.id);
  const getCard = () => editor.getContainer().querySelector<HTMLElement>('.pin-card[data-pin-id="' + CSS.escape(pin.id) + '"]');
  const before = getCard()?.offsetWidth;
  if (!original || !before) throw new Error('That pin is no longer visible.');
  const expand = input.scale > 1 && getCard()?.dataset.mode === 'mini';
  const width = pinWidth(expand ? Math.max(160, (pin.width ?? before) * input.scale) : before * input.scale);
  pin.resize(width);
  for (let n = 0; n < 24; n++) {
    await new Promise(resolve => setTimeout(resolve, 32));
    if (editor.isDisposed) break;
    const card = getCard(), current = channel.pins.get().find(p => p.id === pin.id);
    if (!card || !current || current.width !== width || card.querySelector('[data-pin-error]')) continue;
    const after = card.offsetWidth;
    if (!after || (after - before) * (input.scale - 1) <= 0) continue;
    if (editor.getShape(pin.id) !== original) throw new Error('The canvas object changed during the resize. Check its current state.');
    return { status: 'verified', shapeIds: [pin.id], viewportPins: readViewportPins(channel),
      message: 'Resized the pin from ' + before + ' to ' + after + ' pixels. The canvas object is unchanged.' };
  }
  throw new Error('The pin reached its display limit or the new size could not be verified.');
}

export async function controlViewportPins(editor: Editor, channel: ViewChannel | undefined, input: NativeControl) {
  const commands = channel?.commands.get();
  if (!channel || !commands) throw new Error('This viewer’s pin controls are unavailable.');
  if (input.command === 'resize_pin') return resizePin(editor, channel, input);
  if (!commands.pin) throw new Error('Stop following the presenter before changing your pins.');
  const removing = input.command === 'unpin';
  if (!removing && !input.corner) throw new Error('Choose top left, top right, bottom left or bottom right.');
  if (removing && input.corner) throw new Error('Unpin takes a target only. Omit the corner.');
  const ids = resolvePins(editor, channel, input);
  const originals = ids.map(id => editor.getShape(id)!);
  if (removing) {
    for (const id of ids) channel.pins.get().find(p => p.id === id)?.unpin?.();
  } else {
    commands.pin(ids, { corner: input.corner! });
  }

  // A React state setter is not a receipt. Wait for the view channel, hidden
  // original and corresponding visible renderer to agree after layout.
  for (let n = 0; n < 32; n++) {
    await new Promise(resolve => setTimeout(resolve, 32));
    if (editor.isDisposed) throw new Error('The room closed before the viewport update could be verified.');
    const pins = readViewportPins(channel);
    const done = ids.every(id => {
      const pin = pins.find(p => p.id === id);
      return (removing ? !pin : pin?.mode === 'full' && pin.corner === input.corner) && rendered(editor, id, input.corner);
    });
    if (!done) continue;
    if (originals.some(s => editor.getShape(s.id) !== s)) throw new Error('The viewport updated, but a target changed during verification. Check its current state.');
    const subject = originals.length > 1 ? ids.length + ' objects' : pinTitle(originals[0]);
    return { status: 'verified', shapeIds: ids, viewportPins: pins,
      message: removing ? 'Unpinned ' + subject + ' and returned ' + (ids.length === 1 ? 'it' : 'them') + ' to the canvas.'
        : 'Pinned ' + subject + ' to the ' + input.corner!.replace('-', ' ') + ' of your view.' };
  }
  throw new Error('Could not verify the viewport change. Check Pins and presentation in Room settings.');
}
