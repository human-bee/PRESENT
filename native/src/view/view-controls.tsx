import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useValue, type Editor, type TLInstancePresence, type TLShapeId } from 'tldraw';
import { readMediaReference } from '../../shared/media-reference';
import { usePersonalView } from './personal-view';
import { Icon } from '../icons';
import { revealEdits } from '../tldraw/focus';
import { PinChoices } from './pin-menu';
import { followCamera, pinLimit, pinWidth, pinTitle, readPins, readPresentation,
  type PinPosition, type Pin, type PinMode, type ViewChannel, type ViewPin } from './viewport';

type Driver = { peer: TLInstancePresence; token: string; pins: Pin[] };
type Follow = { id: string; token: string; name: string; paused: boolean; zoom: number };
type Modes = Partial<Record<TLShapeId, PinMode>>;

function FollowCamera({ editor, peer, zoom, explore }: {
  editor: Editor; peer: TLInstancePresence; zoom: number; explore(): void;
}) {
  const local = useValue('local camera', () => ({
    camera: editor.getCamera(), page: editor.getCurrentPageId(), screen: editor.getViewportScreenBounds(),
  }), [editor]);
  const last = useRef<typeof local | null>(null);
  useLayoutEffect(() => {
    // Never fight an independent pan, pinch, page change or local navigation.
    // A screen resize is different. Refit it around the presenter's current focus.
    const prev = last.current;
    const { screen, camera, page } = local;
    if (prev && (prev.page !== page ||
      (prev.screen.w === screen.w && prev.screen.h === screen.h &&
        (prev.camera.x !== camera.x || prev.camera.y !== camera.y || prev.camera.z !== camera.z)))) {
      explore();
      return;
    }
    if (!peer.camera || !peer.screenBounds || !editor.getPage(peer.currentPageId)) return;
    const steps = editor.getCameraOptions().zoomSteps, base = editor.getBaseZoom();
    const next = followCamera(peer.camera, peer.screenBounds, screen, zoom, base * steps[0], base * steps[steps.length - 1]);
    if (!next) return;
    const pageChanged = page !== peer.currentPageId;
    if (pageChanged) editor.setCurrentPage(peer.currentPageId);
    if (pageChanged || next.x !== camera.x || next.y !== camera.y || next.z !== camera.z) editor.setCamera(next);
    last.current = { camera: editor.getCamera(), page: editor.getCurrentPageId(), screen };
  }, [editor, local, peer, zoom, explore]);
  return null;
}

export function ViewControls({ editor, channel, roomId, selfId, connected, local, open, setOpen, notify }: {
  editor: Editor; channel: ViewChannel; roomId: string; selfId: string; connected: boolean; local: boolean;
  open: boolean; setOpen(open: boolean): void; notify(message: string): void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [localSizes, setLocalSizes] = useState<Record<string, number>>({});
  const [localModes, setLocalModes] = useState<Modes>({});
  const [localPositions, setLocalPositions] = useState<Partial<Record<TLShapeId, PinPosition>>>({});
  const [live, setLive] = useState('');
  const [includePins, setIncludePins] = useState(false);
  const [follow, setFollow] = useState<Follow | null>(null);
  const [dismissed, setDismissed] = useState('');
  const drivers = useValue('live presentations', (): Driver[] => {
    const result: Driver[] = [];
    for (const peer of editor.store.query.records('instance_presence').get()) {
      const share = readPresentation(peer.meta.presentView);
      if (share && peer.userId !== editor.user.getRecordId() && peer.camera && peer.screenBounds) result.push({ peer, ...share });
    }
    return result;
  }, [editor]);
  const driver = connected ? drivers.find(d => d.peer.id === follow?.id && d.token === follow.token) : undefined;
  const offer = connected && !follow && !live && drivers.find(d => d.token !== dismissed);
  const { personal, setPersonal, sizes, setSizes, modes, setModes, controls } =
    usePersonalView(editor, roomId, selfId, connected, local, !!driver);
  const selection = useValue('pin selection', () => editor.getSelectedShapeIds(), [editor]);
  const own = useValue('existing pins', () => personal.filter(p => editor.getShape(p.id)), [editor, personal]);
  // Pointer motion also updates presence. Rebuild the shelf only when the pin list changes.
  const remote = driver && JSON.stringify(driver.pins);
  const source = useMemo(() => remote ? readPins(JSON.parse(remote)) : own, [remote, own]);
  const items = useValue('pin targets', () => source.flatMap(pin => {
    const shape = editor.getShape(pin.id);
    if (!shape || editor.getShapeAncestors(shape).some(a => source.some(p => p.id === a.id))) return [];
    const kind = shape.type === 'present-widget' ? readMediaReference(shape.props.data)?.capability === 'participant' ? 'camera' : shape.props.kind : shape.type;
    return [{ ...pin, title: pinTitle(shape), kind }];
  }), [editor, source]);
  const following = Boolean(driver);
  const pins = useMemo((): ViewPin[] => items.map(pin => ({
    ...pin,
    ...(following && localPositions[pin.id]),
    width: following ? localSizes[pin.id] ?? pin.width : sizes[pin.id],
    resize: width => {
      (following ? setLocalSizes : setSizes)(before => {
        const next = { ...before };
        delete next[pin.id];
        if (width !== undefined) next[pin.id] = pinWidth(width);
        return Object.fromEntries(Object.entries(next).slice(-100));
      });
      (following ? setLocalModes : setModes)(before => ({ ...before, [pin.id]: 'full' }));
    },
    move: position => {
      if (following) setLocalPositions(prev => ({ ...prev, [pin.id]: position }));
      else setPersonal(prev => prev.map(p => p.id === pin.id ? { id: p.id, ...position } : p));
    },
    mode: (following ? localModes : modes)[pin.id] ?? 'full',
    changeMode: mode => (following ? setLocalModes : setModes)(before => ({ ...before, [pin.id]: mode })),
    unpin: following ? undefined : () => {
      setPersonal(prev => prev.filter(p => p.id !== pin.id));
      setModes(prev => ({ ...prev, [pin.id]: 'full' }));
      requestAnimationFrame(() => {
        if (editor.isDisposed) return;
        const page = editor.getAncestorPageId(pin.id);
        if (!page) return;
        if (editor.getCurrentPageId() !== page) editor.setCurrentPage(page);
        revealEdits(editor, [pin.id]);
      });
    },
  })), [items, following, sizes, localSizes, modes, localModes, localPositions, editor]);

  useLayoutEffect(() => {
    // A selected shape must not retain invisible editing handles behind its pin.
    if (pins.length) {
      const covered = editor.getShapeAndDescendantIds(pins.map(p => p.id));
      const ids = editor.getSelectedShapeIds();
      if (ids.some(id => covered.has(id))) editor.setSelectedShapes(ids.filter(id => !covered.has(id)));
    }
    channel.pins.set(pins);
  }, [editor, channel, pins]);
  useEffect(() => {
    const shared = includePins ? own.filter(pin => modes[pin.id] !== 'hidden')
      .map(pin => sizes[pin.id] ? { ...pin, width: sizes[pin.id] } : pin) : [];
    channel.broadcast.set(live && connected ? { token: live, pins: shared } : null);
  }, [live, connected, channel, own, sizes, modes, includePins]);
  useEffect(() => () => { channel.broadcast.set(null); channel.pins.set([]); }, [channel]);
  useEffect(() => {
    if (!connected) return;
    if (own.length !== personal.length) setPersonal(own);
  }, [connected, own, personal, setPersonal]);
  useEffect(() => {
    if (follow && !driver) {
      setFollow(null);
      notify(connected ? follow.name + ' stopped presenting.' : 'Disconnected. Following stopped.');
    }
    if (!connected && live) { setLive(''); setIncludePins(false); notify('Disconnected. Presenting stopped.'); }
  }, [driver, follow, connected, live, notify]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !menu.current?.contains(e.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [open, setOpen]);

  const pinShapes = useCallback((targets: TLShapeId[], position: PinPosition | 'pick') => {
    const ids = targets.filter(id => editor.getShape(id) && (!editor.isShapeHidden(id) || own.some(pin => pin.id === id)));
    if (!ids.length) return;
    if (position === 'pick') {
      if (ids.length === 1) channel.placing.set(ids[0]);
      setOpen(false);
      return;
    }
    const keep = (p: Pin) => !ids.includes(p.id) && !editor.getShapeAncestors(p.id).some(a => ids.includes(a.id));
    if (own.filter(keep).length + ids.length > pinLimit) {
      notify('Pin up to ' + pinLimit + ' items. Unpin one or select fewer objects.');
      return;
    }
    editor.complete();
    // Separate harness calls may arrive together before React has rendered either pin.
    setPersonal(previous => {
      const next = previous.filter(keep);
      return next.length + ids.length > pinLimit ? previous : [...next, ...ids.map(id => ({ id, ...position }))];
    });
    setModes(before => ({ ...before, ...Object.fromEntries(ids.map(id => [id, 'full' as const])) }));
    setOpen(false);
  }, [editor, channel, own, notify, setOpen]);
  useLayoutEffect(() => {
    channel.commands.set({ pin: following ? undefined : pinShapes, manage: () => setOpen(true) });
    if (following) channel.placing.set(null);
    return () => { channel.commands.set(null); };
  }, [channel, following, pinShapes, setOpen]);
  function join(d: Driver) {
    setLocalSizes({});
    setLocalModes({});
    setLocalPositions({});
    setFollow({ id: d.peer.id, token: d.token, name: d.peer.userName, paused: false, zoom: 1 });
    setOpen(false);
  }
  function leave() {
    setDismissed(follow?.token ?? '');
    setFollow(null);
    setOpen(false);
  }
  const explore = () => setFollow(prev => prev && !prev.paused ? { ...prev, paused: true } : prev);
  const stop = () => { setLive(''); setIncludePins(false); setOpen(false); };
  return <div ref={menu} className="view-controls" data-private="true">
    {follow && driver && !follow.paused && <FollowCamera editor={editor} peer={driver.peer} zoom={follow.zoom} explore={explore}/>}
    {!open && (live || offer || (follow && driver)) && <nav className="view-ribbon" aria-label="Presentation">
      {live ? <><i/><span>Presenting</span><button type="button" onClick={stop}>Stop</button></> :
        driver && follow ? <>
          {follow.paused ? <button type="button" className="view-join" onClick={() => setFollow({ ...follow, paused: false, zoom: 1 })}>
            Rejoin {driver.peer.userName}</button> : <>
            <i/><span>Following {driver.peer.userName}</span>
            <button type="button" aria-label="Zoom out while following" disabled={follow.zoom <= .25}
              onClick={() => setFollow({ ...follow, zoom: Math.max(.25, follow.zoom / 1.25) })}>−</button>
            <button type="button" aria-label="Zoom in while following" disabled={follow.zoom >= 4}
              onClick={() => setFollow({ ...follow, zoom: Math.min(4, follow.zoom * 1.25) })}>+</button>
            <button type="button" onClick={explore}>Explore</button>
          </>}
          <button type="button" aria-label="Manage pins" title="Manage pins" onClick={() => setOpen(true)}><Icon name="more" size={16}/></button>
          <button type="button" aria-label="Stop following" title="Stop following" onClick={leave}><Icon name="close" size={15}/></button>
        </> : offer && <>
          <button type="button" className="view-join" onClick={() => join(offer)}>Follow {offer.peer.userName}</button>
          <button type="button" aria-label="Dismiss presentation" onClick={() => setDismissed(offer.token)}><Icon name="close" size={15}/></button>
        </>}
    </nav>}
    {open && <section className="view-menu" aria-label="Pins and presentation">
      <header><strong>{driver ? driver.peer.userName + '’s pins' : 'Pins and presentation'}</strong>
        <button type="button" aria-label="Close view menu" onClick={() => setOpen(false)}><Icon name="close" size={17}/></button>
      </header>
      {driver ? <p>Hide or minimize pins just for you.</p> : selection.length ?
        <PinChoices free={selection.length === 1} choose={position => pinShapes(selection, position)}/> : <p>Right-click a widget to pin it. Drag a pin to a corner or Shift-drag to place it anywhere.</p>}
      {pins.map(pin => <div className="view-row" key={pin.id}>
        {pin.corner === 'free' ? <Icon name="move" size={16}/> : <i data-corner={pin.corner}/>}<span title={pin.title}>{pin.title}</span>
        <button type="button" onClick={() => pin.changeMode(pin.mode === 'hidden' ? 'full' : 'hidden')}>
          {pin.mode === 'hidden' ? 'Show' : 'Hide'}</button>
        {pin.unpin && <button type="button" onClick={pin.unpin}>Unpin</button>}
      </div>)}
      {controls}
      <footer>
        {live ? <button type="button" onClick={stop}>Stop presenting</button> :
          follow ? <button type="button" onClick={leave}>Stop following</button> :
            <button type="button" disabled={!connected} onClick={() => { setLive(crypto.randomUUID()); setOpen(false); }}>
              <Icon name="screen" size={17}/>Present my view</button>}
        {!live && connected && drivers.filter(d => d !== driver).map(d =>
          <button type="button" key={d.peer.id} onClick={() => join(d)}>Follow {d.peer.userName}</button>)}
        {!follow && <label className="view-option">
          <input type="checkbox" checked={includePins} onChange={event => setIncludePins(event.currentTarget.checked)}/>
          Share pins with followers
        </label>}
        {!follow && <p>{includePins ? 'Followers see your view and visible pins.' : 'Followers see only your canvas view.'}</p>}
      </footer>
    </section>}
  </div>;
}
