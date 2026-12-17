import { createContext, useContext, useEffect, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { DefaultContextMenu, DefaultContextMenuContent, TldrawUiMenuGroup, TldrawUiMenuItem,
  TldrawUiMenuSubmenu, useEditor, useValue, type TLShapeId, type TLUiContextMenuProps } from 'tldraw';
import { Icon } from '../icons';
import { cornerLabel, corners, pinPosition, type PinPosition, type ViewChannel } from './viewport';

export const PinContext = createContext<ViewChannel | undefined>(undefined);

export function PinChoices({ free, choose }: { free: boolean; choose: (place: PinPosition | 'pick') => void }) {
  return <div className="view-corners">
    {corners.map(corner => <button type="button" key={corner} aria-label={'Pin to ' + corner}
      onClick={e => choose(free && e.shiftKey ? 'pick' : { corner })}>
      <i data-corner={corner}/>{cornerLabel(corner)}
    </button>)}
    {free && <button type="button" onClick={() => choose('pick')}><Icon name="move" size={16}/>Place anywhere</button>}
  </div>;
}

// A secondary press must reach tldraw on both down and up. Otherwise the
// widget consumes the gesture before tldraw can target it and open its menu.
export function widgetPointer(event: PointerEvent) {
  const secondary = event.button === 2 || (event.button === 0 && event.ctrlKey);
  if (!secondary || (event.target as Element).closest('input, textarea, select, [contenteditable=true]')) {
    event.stopPropagation();
  }
}

// Keep tldraw's targeting, long press, keyboard navigation and built-in actions.
export function RoomContextMenu(props: TLUiContextMenuProps) {
  return <DefaultContextMenu {...props}>
    <PinMenuItems/>
    <DefaultContextMenuContent/>
  </DefaultContextMenu>;
}

function PinMenuItems() {
  const channel = useContext(PinContext);
  const editor = useEditor();
  const commands = useValue('pin menu', () => channel?.commands.get(), [channel]);
  const selection = useValue('pin targets', () => editor.getSelectedShapeIds(), [editor]);
  if (!commands) return null;
  const pin = commands.pin;
  return <TldrawUiMenuGroup id="present-view">
    {pin && selection.length ? <TldrawUiMenuSubmenu id="pin-to-view" label="Pin to view" size="medium">
      {corners.map(corner => <TldrawUiMenuItem key={corner} id={'pin-' + corner} readonlyOk label={cornerLabel(corner)}
        onSelect={() => pin(selection, selection.length === 1 && editor.inputs.getShiftKey() ? 'pick' : { corner })}/>)}
      {selection.length === 1 && <TldrawUiMenuItem id="pin-free" label="Place anywhere" readonlyOk
        onSelect={() => pin(selection, 'pick')}/>}
    </TldrawUiMenuSubmenu> :
      <TldrawUiMenuItem id="manage-pins" label="Pins and presentation" readonlyOk onSelect={commands.manage}/>}
  </TldrawUiMenuGroup>;
}

// A drag changes only the preview until release. Keep the original widget
// mounted while moving it, and leave controls within the widget interactive.
type Gesture = { pointer: number; x: number; y: number; centerX: number; centerY: number; shift: boolean };
export function usePinDrag(move: (destination: PinPosition) => void, fromCanvas = false) {
  const editor = useEditor();
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const [preview, setPreview] = useState<{ dx: number; dy: number; x: number; y: number; label: string } | null>(null);
  const cancel = () => { gesture.current = null; setPreview(null); };
  const moving = !!preview;
  useEffect(() => {
    if (!moving) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') cancel(); };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [moving]);

  function update(e: PointerEvent<HTMLElement>, finish: boolean) {
    const start = gesture.current;
    if (!start || e.pointerId !== start.pointer) return;
    const dx = e.clientX - start.x, dy = e.clientY - start.y;
    if (!dragged.current && Math.hypot(dx, dy) < 5) {
      if (finish) cancel();
      return;
    }
    dragged.current = true;
    const { x, y, w, h } = editor.getViewportScreenBounds();
    const dest = pinPosition((start.centerX + dx - x) / w, (start.centerY + dy - y) / h, e.shiftKey || start.shift);
    if (finish) { cancel(); move(dest); }
    else setPreview({ dx, dy, x: e.clientX - x, y: e.clientY - y,
      label: dest.corner === 'free' ? 'Free placement' : cornerLabel(dest.corner) });
  }

  const handlers = {
    onPointerDownCapture(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0 || !e.isPrimary) return;
      dragged.current = false;
      const target = e.target as Element;
      const handle = target.closest('button.pin-handle,button.pin-restore');
      if (!handle && target.closest('button, input, textarea, select, a, summary, [contenteditable=true], [role=button], .media-settings')) return;
      const box = e.currentTarget.getBoundingClientRect();
      gesture.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, shift: e.shiftKey,
        centerX: fromCanvas ? e.clientX : box.left + box.width / 2, centerY: fromCanvas ? e.clientY : box.top + box.height / 2 };
      (handle ?? e.currentTarget).setPointerCapture(e.pointerId);
      editor.markEventAsHandled(e);
    },
    onPointerMoveCapture: (e: PointerEvent<HTMLElement>) => update(e, false),
    onPointerUpCapture: (e: PointerEvent<HTMLElement>) => update(e, true),
    onPointerCancel: cancel,
    onLostPointerCapture: cancel,
    onClickCapture(e: React.MouseEvent) {
      if (dragged.current && e.detail) { e.stopPropagation(); e.preventDefault(); dragged.current = false; }
    },
  };
  const hint = preview && createPortal(<div className="pin-drag-hint" style={{
    left: preview.x, top: preview.y > 50 ? preview.y - 42 : preview.y + 20,
  }}>{preview.label}</div>, editor.getContainer());
  return { handlers, preview, hint };
}

export function WidgetPin({ id, title }: { id: TLShapeId; title: string }) {
  const channel = useContext(PinContext);
  const editor = useEditor();
  const pin = useValue('widget pin', () => channel?.commands.get()?.pin, [channel]);
  const selected = useValue('pin on touch selection', () =>
    editor.getInstanceState().isCoarsePointer && editor.getOnlySelectedShapeId() === id, [editor, id]);
  const drag = usePinDrag(position => pin?.([id], position), true);
  if (!pin) return null;
  return <button type="button" className="pin-handle widget-pin" data-touch-selected={selected || undefined} {...drag.handlers}
    aria-label={'Pin ' + title} title="Pin to bottom right · Drag to a corner · Shift-drag anywhere"
    onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}
    onTouchStart={editor.markEventAsHandled} onTouchEnd={editor.markEventAsHandled}
    onClick={e => { e.stopPropagation(); pin([id], e.shiftKey ? 'pick' : { corner: 'bottom-right' }); }}>
    <Icon name="pin" size={16}/>{drag.hint}
  </button>;
}

export function PinPlacement({ channel }: { channel: ViewChannel }) {
  const id = useValue(channel.placing);
  const editor = useEditor();
  const exists = useValue('placing shape', () => id && editor.getShape(id), [editor, id]);
  useEffect(() => {
    if (!id) return;
    if (!exists) { channel.placing.set(null); return; }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      channel.placing.set(null);
    }
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [channel, id, exists]);
  if (!id) return null;
  return <div className="pin-placement" onContextMenu={e => { e.preventDefault(); channel.placing.set(null); }}
    onPointerDown={e => {
      editor.markEventAsHandled(e);
      if (e.button !== 0 || (e.target as Element).closest('button')) return;
      const box = e.currentTarget.getBoundingClientRect();
      channel.placing.set(null);
      const position = pinPosition((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height, true);
      const existing = channel.pins.get().find(pin => pin.id === id);
      if (existing) existing.move(position);
      else channel.commands.get()?.pin?.([id], position);
    }}>
    <div role="status">Tap or click to place the pin<button type="button" onClick={() => channel.placing.set(null)}>Cancel</button></div>
  </div>;
}
