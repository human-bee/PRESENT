import { Assembly } from '../assembly/Assembly';
import { asPart } from '../../shared/assembly';
import { Orbit } from '../constellation/Orbit';
import { slot } from '../../shared/constellation';
import { useMemo, useRef, useState, type TouchEvent } from 'react';
import { BaseBoxShapeUtil, HTMLContainer, resizeBox, stopEventPropagation, useEditor, useValue, TLDOCUMENT_ID, type TLResizeInfo } from 'tldraw';
import { type PresentWidgetShape, presentWidgetMigrations, presentWidgetShapeProps } from '../../shared/tldraw-schema';
import { patchNativeShape, shapeToObject } from '../../shared/tldraw-adapter';
import type { Operation } from '../../shared/room';
import { formatRemaining, readTimer, timerStatus } from '../../shared/timer';
import { readMediaReference } from '../../shared/media-reference';
import { WidgetPin, widgetPointer } from '../view/pin-menu';
import { MediaTileSettings } from '../media/tile-settings';
import '../media/tile-chrome.css';
import { WidgetContent } from '../widgets/widget-content';
import { useWidgetRuntime } from './widget-runtime';
export { WidgetRuntimeProvider, type WidgetRuntime } from './widget-runtime';

function PresentWidget({ shape }: { shape: PresentWidgetShape }) {
  const editor = useEditor();
  const { act, selfId, onError } = useWidgetRuntime();
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<unknown>>(Promise.resolve());
  const object = useValue('present-widget-state', () => {
    const current = editor.getShape(shape.id);
    return current ? shapeToObject(current) : null;
  }, [editor, shape.id]);
  // Moving/resizing a widget must not resend unchanged state into its iframe.
  const receiptJSON = useValue('present-widget-receipts', () => {
    const document = editor.store.get(TLDOCUMENT_ID);
    const present = document?.typeName === 'document' ? document.meta.present : null;
    const requests = present && typeof present === 'object' && !Array.isArray(present) ? present.requests : null;
    return JSON.stringify(Array.isArray(requests) ? requests.flatMap(pair => Array.isArray(pair) && typeof pair[0] === 'string' ? [pair[0]] : []) : []);
  }, [editor]);
  const receipts = useMemo<string[]>(() => JSON.parse(receiptJSON), [receiptJSON]);
  const send = (operation: Operation, requestId?: string) => {
    setError(null);
    // Same-widget edits reach the server in input order; other participants remain independent.
    const result = pending.current.catch(() => undefined).then(() => act(operation, requestId));
    pending.current = result;
    return result.catch(cause => {
      const message = cause instanceof Error ? cause.message : 'This widget could not update. Try again.';
      setError(message); onError?.(message);
      throw cause;
    });
  };
  if (!object) return null;
  const mediaReference = readMediaReference(object.data);
  // A cancelled touchend suppresses the browser click, so a tap can look
  // like a sync failure even though no edit reached the document.
  const handleWidgetTouch = (event: TouchEvent) => editor.markEventAsHandled(event);
  const part=asPart(shape);
  if(part)return <Assembly shape={shape} part={part}/>
  const tile=slot(shape)
  if(tile){
    const patch=(patch:import('../../shared/room').ObjectPatch,requestId?:string)=>{
      if(patch.data && Object.hasOwn(patch.data, 'state'))return send({type:'patch',id:object.id,patch},requestId)
      const current=editor.getShape(shape.id)
      if(current&&!editor.getIsReadonly()&&!editor.isShapeOrAncestorLocked(shape.id)){
        editor.markHistoryStoppingPoint('Change instrument')
        editor.updateShape(patchNativeShape(current,patch))
      }
    }
    return <HTMLContainer id={shape.id} style={{width:shape.props.w,height:shape.props.h,pointerEvents:'all'}}>
      <Orbit shape={shape} tile={tile} object={object} patch={patch} participantId={selfId}>
        <WidgetContent object={object} participantId={selfId} receipts={receipts} patch={patch} increment={(key,by,id)=>send({type:'increment',id:object.id,key,by},id)} />
      </Orbit>
    </HTMLContainer>
  }
  return <HTMLContainer tabIndex={mediaReference ? 0 : undefined} className={mediaReference ? 'pin-host media-widget' : 'pin-host'} id={shape.id} style={{
    width: shape.props.w, height: shape.props.h, pointerEvents: 'all', display: 'flex', flexDirection: 'column',
    overflow: 'hidden', border: '1px solid var(--media-border, #dfe5d8)', borderRadius: 12, background: 'var(--media-surface, #fffef9)', color: '#28342a',
    boxShadow: '0 4px 20px #2637220b', fontFamily: 'ui-sans-serif, system-ui, sans-serif',
  }}>
    <WidgetPin id={shape.id} title={shape.props.title}/>
    {mediaReference?.capability === 'participant' ? (
      <MediaTileSettings participantId={mediaReference.participantId} />
    ) : <div className="widget-title-bar" style={{ height: 34, flexShrink: 0, display: 'flex', alignItems: 'center', padding: '0 14px',
      fontSize: 12, fontWeight: 500, color: 'var(--media-title, #6e786a)', userSelect: 'none', cursor: 'grab', borderBottom: '1px solid var(--media-border, #edf0e8)',
    }} title="Drag to move">
      <span style={{ overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{shape.props.title}</span>
      {mediaReference && <MediaTileSettings participantId={mediaReference.participantId} />}
    </div>}
    <fieldset aria-label={`${shape.props.title} controls`} onPointerDown={widgetPointer} onPointerUp={widgetPointer} onDoubleClick={stopEventPropagation}
      onTouchStart={handleWidgetTouch} onTouchEnd={handleWidgetTouch}
      onWheel={stopEventPropagation} style={{ flex: 1, minWidth: 0, minHeight: 0, margin: 0, padding: 0, border: 0, position: 'relative' }}>
      <WidgetContent object={object} participantId={selfId} receipts={receipts}
        patch={(patch, requestId) => {
          if (patch.data && Object.hasOwn(patch.data, 'state')) return send({ type: 'patch', id: object.id, patch }, requestId);
          const current = editor.getShape(shape.id);
          if (!current) return;
          try {
            if (shape.props.kind === 'timer') editor.markHistoryStoppingPoint('Change timer');
            editor.updateShape(patchNativeShape(current, patch));
          } catch (cause) { onError?.(cause instanceof Error ? cause.message : 'This widget could not update.'); }
        }}
        increment={(key, by, requestId) => send({ type: 'increment', id: object.id, key, by }, requestId)} />
    </fieldset>
    {error && <div role="status" style={{ padding: '6px 12px', fontSize: 12, color: '#9b4234' }}>{error}</div>}
  </HTMLContainer>;
}

export class PresentWidgetShapeUtil extends BaseBoxShapeUtil<PresentWidgetShape> {
  static override type = 'present-widget' as const;
  static override props = presentWidgetShapeProps;
  static override migrations = presentWidgetMigrations;
  getDefaultProps(): PresentWidgetShape['props'] {
    return { w: 360, h: 300, kind: 'widget', title: 'Something new', data: {}, pinned: false, createdBy: '', createdAt: 0, expiresAt: null };
  }
  override canEdit() { return false; }
  override canScroll() { return true; }
  override getText(shape: PresentWidgetShape) { return shape.props.title; }
  override onResize(shape: PresentWidgetShape, info: TLResizeInfo<PresentWidgetShape>) {
    if(slot(shape))return resizeBox(shape,info,{minWidth:240,minHeight:94,maxWidth:4000,maxHeight:4000});
    return resizeBox(shape, info, { minWidth: 220, minHeight: shape.props.data.capability === 'youtube' ? 234 : 160, maxWidth: 4000, maxHeight: 4000 });
  }
  component(shape: PresentWidgetShape) { return <PresentWidget shape={shape} />; }
  override toSvg(shape: PresentWidgetShape) {
    if (shape.props.kind !== 'timer') return null;
    const { w, h, title, data } = shape.props;
    const timer = timerStatus(readTimer(data), Date.now());
    const inset = Math.min(24, w / 10);
    const track = w - inset * 2;
    const dial = Math.round(h * .53);
    return <svg role="img" aria-label={title} width={w} height={h} viewBox={`0 0 ${w} ${h}`} fontFamily="ui-sans-serif, system-ui, sans-serif">
      <title>{title}</title>
      <rect x={.5} y={.5} width={w-1} height={h-1} rx={12} fill="#fffef9" stroke="#dfe5d8" />
      <text x={inset} y={23} fontSize={12} fill="#6e786a">{title.slice(0, 48)}</text>
      <line x1={0} y1={34} x2={w} y2={34} stroke="#edf0e8" />
      <text x={inset} y={dial} fontSize={Math.min(66, h / 3.5, w / 5.2)} fill="#28342a">{formatRemaining(timer.remainingMs)}</text>
      <rect x={inset} y={dial + 15} width={track} height={4} rx={2} fill="#ebeee5" />
      <rect x={inset} y={dial + 15} width={track * timer.remainingMs / timer.durationMs} height={4} rx={2} fill="#acc784" />
      <text x={inset} y={h-17} fontSize={12} fill="#6e786a">{timer.running ? 'Running' : timer.remainingMs ? 'Stopped' : 'Finished'} · {formatRemaining(timer.durationMs)} total</text>
    </svg>;
  }
  getIndicatorPath(shape: PresentWidgetShape) {
    const path = new Path2D(); path.roundRect(0, 0, shape.props.w, shape.props.h, 12); return path;
  }
}
