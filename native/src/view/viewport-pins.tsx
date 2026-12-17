import { Component, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type CSSProperties, type ReactNode } from 'react';
import { DefaultShapeWrapper, Mat, track, useEditor, useValue, type TLShape, type TLShapeId } from 'tldraw';
import { changeTimer, formatRemaining, readTimer, timerStatus } from '../../shared/timer';
import { patchNativeShape } from '../../shared/tldraw-adapter';
import type { PresentWidgetShape } from '../../shared/tldraw-schema';
import { Icon } from '../icons';
import { readMediaReference } from '../../shared/media-reference';
import { PinChoices, PinContext, PinPlacement, usePinDrag } from './pin-menu';
import { corners, pinWidth, type ViewChannel, type ViewPin } from './viewport';
import './view.css';

// The pin reads the original deadline. Only a deliberate control press writes to
// the shared timer. Changing zoom, minimizing and unpinning never start a new one.
function PinnedTimer({ shape, mini }: { shape: PresentWidgetShape; mini: boolean }) {
  const editor = useEditor();
  const [now, setNow] = useState(Date.now);
  const timer = readTimer(shape.props.data);
  const status = timerStatus(timer, now);
  useEffect(() => {
    if (!status.running) return;
    const tick = window.setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(tick);
  }, [status.running]);
  const toggle = () => {
    const current = editor.getShape(shape.id);
    if (current?.type !== 'present-widget' || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(current)) return;
    const before = readTimer(current.props.data), at = Date.now();
    const data = changeTimer(before, timerStatus(before, at).running ? 'pause' : 'start', at);
    editor.markHistoryStoppingPoint('Change timer');
    editor.updateShape(patchNativeShape(current, { data }));
    setNow(at);
  };
  const clock = <span role="timer">{formatRemaining(status.remainingMs)}</span>;
  if (mini) return clock;
  return <div className="pinned-clock" data-running={status.running}>
    <div>{clock}<small>{status.running ? 'Running' : status.remainingMs ? 'Stopped' : 'Finished'}</small></div>
    {!editor.getIsReadonly() && !editor.isShapeOrAncestorLocked(shape) &&
      <button type="button" onClick={toggle}>{status.running ? 'Pause' : status.remainingMs ? 'Start' : 'Again'}</button>}
    <progress aria-label="Time remaining" value={status.remainingMs} max={status.durationMs}/>
  </div>;
}

// Use the registered renderer and original editor context, including custom
// widget providers. Keep foreground/background in separate hook scopes.
function hasBackground(util: object): util is { backgroundComponent(shape: TLShape): ReactNode } {
  return 'backgroundComponent' in util && typeof util.backgroundComponent === 'function';
}
const ShapeContent = track(function ShapeContent({ shape, background }: { shape: TLShape; background: boolean }) {
  const util = useEditor().getShapeUtil(shape);
  return <>{background ? hasBackground(util) && util.backgroundComponent(shape) : util.component(shape)}</>;
});

const PinContent = track(function PinContent({ id, width, height, custom }: { id: TLShapeId; width: number; height: number; custom: boolean }) {
  const editor = useEditor();
  const bounds = editor.getShapePageBounds(id);
  if (!bounds) return null;
  const shape = editor.getShape(id);
  const inset = shape?.type === 'present-widget' && readMediaReference(shape.props.data) ? 2 : 16;
  const scale = Math.min(custom ? 8 : 1, (width - inset) / Math.max(1, bounds.w), (height - inset) / Math.max(1, bounds.h));
  const shapes = [...editor.getShapeAndDescendantIds([id])].map(s => editor.getShape(s)).filter(s => s !== undefined);
  return <div className="pin-content" style={{
    width: Math.max(1, bounds.w * scale), height: Math.max(1, bounds.h * scale), '--pin-scale': scale,
  } as CSSProperties}>
    <div style={{ transformOrigin: '0 0', transform: 'scale(' + scale + ') translate(' + -bounds.x + 'px,' + -bounds.y + 'px)' }}>
      {shapes.flatMap(shape => {
        const size = editor.getShapeGeometry(shape).bounds;
        const layers = hasBackground(editor.getShapeUtil(shape)) ? [true, false] : [false];
        return layers.map(background => <DefaultShapeWrapper key={shape.id + background} shape={shape} isBackground={background}
          style={{ top: 0, left: 0, width: Math.max(size.w, 1), height: Math.max(size.h, 1), opacity: shape.opacity,
            clipPath: shape.id !== id ? editor.getShapeClipPath(shape) : undefined,
            transform: Mat.toCssString(editor.getShapePageTransform(shape)) }}>
          <ShapeContent shape={shape} background={background}/>
        </DefaultShapeWrapper>);
      })}
    </div>
  </div>;
});

class PinBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p data-pin-error>This pin couldn’t be displayed. Return to the canvas to view it.</p> : this.props.children; }
}

function PinCard({ pin, width: available, height, channel }: { pin: ViewPin; width: number; height: number; channel: ViewChannel }) {
  const editor = useEditor();
  const shape = useValue('pinned shape', () => editor.getShape(pin.id), [editor, pin.id]);
  const drag = usePinDrag(pin.move);
  const card = useRef<HTMLElement>(null);
  const options = useRef<HTMLDivElement>(null);
  const free = pin.corner === 'free';
  useLayoutEffect(() => {
    const node = card.current;
    if (!node || !free) return;
    // Clamp after a resize, rotation or minimize without moving the saved point.
    const measure = () => {
      node.style.setProperty('--pin-width', node.offsetWidth + 'px');
      node.style.setProperty('--pin-height', node.offsetHeight + 'px');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [free]);
  const [preview, setPreview] = useState<number>();
  const resizing = useRef<{ pointer: number; x: number; start: number } | null>(null);
  if (!shape) return null;
  const timer = shape.type === 'present-widget' && shape.props.kind === 'timer' ? shape : null;
  const media = shape.type === 'present-widget' && readMediaReference(shape.props.data);
  const preferred = preview ?? pin.width;
  const width = Math.min(available, preferred ?? (timer ? 245 : innerWidth < 570 ? 240 : 320));
  const mini = pin.mode === 'mini' || width < (timer ? 144 : media ? 108 : 138) || height < (timer ? 78 : 70);
  const fromRight = pin.corner.endsWith('right');
  const resize = (event: PointerEvent<HTMLButtonElement>, finish = false) => {
    const gesture = resizing.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    event.stopPropagation();
    const dx = (event.clientX - gesture.x) * (fromRight ? -1 : 1) * (free ? 2 : 1);
    const value = pinWidth(Math.min(available, gesture.start + dx));
    if (finish) {
      if (Math.abs(dx) > 2) pin.resize(value);
      resizing.current = null;
      setPreview(undefined);
    } else setPreview(value);
  };
  const action = mini ? 'Restore ' : 'Minimize ';
  const remove = pin.unpin ? 'Unpin ' : 'Hide ';
  const toggle = () => {
    if (mini && pin.width && pin.width < 144) pin.resize(timer ? 245 : 320);
    else pin.changeMode(mini ? 'full' : 'mini');
  };
  const removePin = pin.unpin ?? (() => pin.changeMode('hidden'));
  const showOptions = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('input, textarea, select, [contenteditable=true]')) return;
    e.preventDefault();
    e.stopPropagation();
    const menu = options.current;
    if (!menu) return;
    menu.showPopover();
    menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + 'px';
    menu.querySelector('button')?.focus({ preventScroll: true });
  };
  return <section ref={card} aria-label={'Pinned ' + pin.title} data-pin-id={pin.id} data-mode={pin.mode}
    data-media={media ? true : undefined} data-small={width < 215 || undefined} data-resizing={preview !== undefined || undefined}
    className="pin-card" data-dragging={drag.preview ? true : undefined} data-free={free || undefined}
    {...drag.handlers} onContextMenu={showOptions}
    style={{ maxWidth: mini ? available : width, ...(!mini && timer && { width }), ...(pin.corner === 'free' && {
      left: 'clamp(0px, ' + pin.x * 100 + '% - var(--pin-width) / 2, 100% - var(--pin-width))',
      top: 'clamp(0px, ' + pin.y * 100 + '% - var(--pin-height) / 2, 100% - var(--pin-height))',
    }), translate: drag.preview ? drag.preview.dx + 'px ' + drag.preview.dy + 'px' : undefined }}>
    {drag.hint}
    <div ref={options} popover="auto" className="pin-options" aria-label={'Move ' + pin.title}>
      <div className="view-controls">
        <PinChoices free choose={position => {
          options.current?.hidePopover();
          if (position === 'pick') channel.placing.set(pin.id);
          else pin.move(position);
        }}/>
        <button type="button" onClick={() => { options.current?.hidePopover(); pin.resize(undefined); }}>Reset size</button>
        <button type="button" onClick={() => { options.current?.hidePopover(); toggle(); }}>{mini ? 'Restore' : 'Minimize'}</button>
        <button type="button" onClick={removePin}>{pin.unpin ? 'Unpin' : 'Hide'}</button>
      </div>
    </div>
    <div className="pin-actions">
      <button type="button" className="pin-handle" aria-label={remove + pin.title}
        title={remove + pin.title + ' · Drag to a corner · Shift-drag anywhere'}
        onClick={e => e.shiftKey ? channel.placing.set(pin.id) : removePin()}>
        <Icon name={pin.unpin ? 'pin' : 'close'} size={16}/>
      </button>
      {!mini && <button type="button" className="pin-minimize" aria-label={action + pin.title}
        title={action + pin.title} onClick={toggle}><Icon name="down" size={15}/></button>}
    </div>
    {mini && <button type="button" className="pin-restore" aria-label={action + pin.title} title={action + pin.title}
      onClick={toggle}>
      {timer ? <PinnedTimer shape={timer} mini/> : <Icon name={media ? 'camera' : 'pin'} size={16}/>}
    </button>}
    <PinBoundary>
      {timer ? !mini && <PinnedTimer shape={timer} mini={false}/> :
        <div hidden={mini}><PinContext.Provider value={undefined}><PinContent id={pin.id} width={width} height={preferred ? height : Math.min(288, height)} custom={preferred !== undefined}/></PinContext.Provider></div>}
    </PinBoundary>
    <button type="button" className="pin-resize" data-left={fromRight || undefined}
      aria-label={'Resize pinned ' + pin.title} title="Drag to resize · Arrow keys adjust size · Double-click to reset"
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        resizing.current = { pointer: event.pointerId, x: event.clientX, start: card.current!.offsetWidth };
      }}
      onPointerMove={event => resize(event)} onPointerUp={event => resize(event, true)}
      onLostPointerCapture={() => { resizing.current = null; setPreview(undefined); }}
      onClick={event => event.stopPropagation()} onDoubleClick={() => pin.resize(undefined)}
      onKeyDown={event => {
        if (!['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'Home'].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const step = ['ArrowRight', 'ArrowUp'].includes(event.key) ? 32 : -32;
        pin.resize(event.key === 'Home' ? undefined : Math.min(available, card.current!.offsetWidth + step));
      }}/>

  </section>;
}

export function ViewportPins({ channel }: { channel: ViewChannel }) {
  const editor = useEditor();
  const pins = useValue(channel.pins);
  const area = useRef<HTMLDivElement>(null);
  const visible = pins.filter(pin => pin.mode !== 'hidden');
  const docked = visible.filter(pin => pin.corner !== 'free');
  const active = visible.length > 0;
  const [size, setSize] = useState({ w: 0, h: 0, top: [0, 0], bottom: [0, 0] });
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !active) return;
    // Corner cameras can move independently on each screen. Only reserve the
    // occupied edge on that participant's device, including after a tile drag.
    const room = el.closest('.present-room');
    const people = room?.querySelector('.people');
    function measure() {
      if (!el) return;
      const rect = el.getBoundingClientRect(), top = [0, 0], bottom = [0, 0];
      for (const tile of room?.querySelectorAll('.people[data-layout=corners] .person.has-video') ?? []) {
        const box = tile.getBoundingClientRect();
        const side = box.left + box.width / 2 < innerWidth / 2 ? 0 : 1;
        if (box.top + box.height / 2 < innerHeight / 2) top[side] = Math.max(top[side], box.bottom - rect.top + 20);
        else bottom[side] = Math.max(bottom[side], rect.bottom - box.top + 12);
      }
      setSize({ w: rect.width, h: rect.height, top, bottom });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    const tiles = new MutationObserver(measure);
    if (people) tiles.observe(people, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'data-layout'] });
    measure();
    return () => { observer.disconnect(); tiles.disconnect(); };
  }, [active]);
  return <div className="viewport-pins" onPointerDown={editor.markEventAsHandled}
    onPointerUp={editor.markEventAsHandled} onTouchStart={editor.markEventAsHandled} onTouchEnd={editor.markEventAsHandled}
    onWheel={event => event.stopPropagation()}>
    <div ref={area} className="pin-corners">
    {size.w > 0 && corners.map(corner => {
      const group = docked.filter(pin => pin.corner === corner);
      if (!group.length) return null;
      const right = corner.endsWith('right');
      const side = right ? 1 : 0, bottom = corner.startsWith('bottom');
      const across = docked.some(p => p.corner.endsWith('right') !== right);
      const opposite = docked.some(p => p.corner.endsWith('right') === right && p.corner !== corner);
      const usable = size.h - size.top[side] - size.bottom[side];
      const available = Math.max(46, opposite ? usable / 2 - 4 : usable);
      const width = Math.min(across ? size.w / 2 - 4 : size.w, 720);
      const height = Math.max(40, available / group.length - 10);
      return <div key={corner} data-corner={corner} className="pin-stack"
        style={{ maxHeight: available, ...(bottom ? { bottom: size.bottom[side] } : { top: size.top[side] }) }}>
        {group.map(pin => <PinCard pin={pin} channel={channel} width={width} height={height} key={pin.id}/>)}
      </div>;
    })}
    </div>
    {size.w > 0 && visible.filter(pin => pin.corner === 'free').map(pin =>
      <PinCard key={pin.id} pin={pin} channel={channel}
        width={Math.min(size.w, 720)} height={Math.max(40, size.h)}/>)}
    <PinPlacement channel={channel}/>
  </div>;
}
