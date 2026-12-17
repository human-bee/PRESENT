import { SourceClipping } from './source-clipping';
import { DebateResearch } from './debate-research';
import './debate-research.css';
import { isPollState } from '../../shared/poll';
import { Poll } from './poll/poll';
import { useEffect, useRef } from 'react';
import type { ObjectPatch, RoomObject } from '../../shared/room';
import { DocumentTools } from './writing-tools';
import { SandboxWidget } from './sandbox-widget';
import { Timer } from './timer';
import { localImageSource } from './image';
import { CanvasMediaView } from '../media/canvas-media';
import { WorkCard } from './work-card';
import { YouTubeVideo } from './youtube-video';
import { useWidgetRuntime } from '../tldraw/widget-runtime';
import { useEditor } from 'tldraw';
import { shapeIdForObject } from '../../shared/tldraw-adapter';
import { SharedCaptions } from './captions';
import { fitCanvas } from '../tldraw/focus';
import { McpApp } from './mcp-app';
import { ActivityWidget } from '../activities/activity-stage';
import { openActivity } from '../activities/activity-api';
import './widgets.css';

type Props = { object: RoomObject; patch: (value: ObjectPatch, requestId?: string) => unknown; participantId: string; increment: (key: string, by: number, requestId?: string) => unknown; receipts?: string[]; onInteract?: () => void };

function Note({ object, patch }: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const newlyAdded = useRef(!object.data.text && Date.now() - object.createdAt < 2500);
  useEffect(() => { if (newlyAdded.current) input.current?.focus(); }, []);
  return <textarea ref={input} className="widget-note" aria-label="Note text" placeholder="A thought, before it disappears…" value={typeof object.data.text === 'string' ? object.data.text : ''} spellCheck onChange={event => patch({ data: { text: event.target.value } })} />;
}

function Ink({ object }: Props) {
  const raw = Array.isArray(object.data.points) ? object.data.points : [];
  const points = raw.flatMap(point => {
    if (Array.isArray(point) && point.length >= 2 && point.slice(0, 2).every(value => typeof value === 'number' && Number.isFinite(value))) return [`${point[0]},${point[1]}`];
    if (point && typeof point === 'object' && typeof point.x === 'number' && typeof point.y === 'number' && Number.isFinite(point.x) && Number.isFinite(point.y)) return [`${point.x},${point.y}`];
    return [];
  }).join(' ');
  return <svg className="widget-ink" viewBox={`0 0 ${object.w} ${object.h}`} aria-label="Canvas sketch"><polyline points={points} fill="none" stroke={typeof object.data.color === 'string' ? object.data.color : '#617956'} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function Image({ object }: Props) {
  const source = localImageSource(object.data.src);
  return source ? <img className="widget-image" src={source} alt={typeof object.data.alt === 'string' ? object.data.alt : object.title} draggable={false} /> : <p>Image unavailable.</p>;
}

export function WidgetContent(props: Props) {
  const runtime = useWidgetRuntime();
  const editor = useEditor();
  if(props.object.data.capability==='debate-source') return <SourceClipping data={props.object.data}/>;
  if (props.object.kind === 'widget' && props.object.data.capability === 'debate-research') return <DebateResearch state={props.object.data.state} />;
  if (props.object.kind === 'widget' && isPollState(props.object.data.state)) {
    return <Poll state={props.object.data.state} participantId={props.participantId} patch={props.patch} />;
  }
  if (props.object.data.capability === 'activity-stage') return <ActivityWidget activityId={String(props.object.data.activityId)}/>;
  if (props.object.data.capability === 'activity-link' && typeof props.object.data.activityId === 'string') {
    return <fieldset aria-label={props.object.title} className="widget-content" onPointerDown={props.onInteract} onFocus={props.onInteract}>
      <button type="button" onClick={() => openActivity(String(props.object.data.activityId))}>Open linked debate</button>
    </fieldset>;
  }
  if (props.object.data.capability === 'participant' || props.object.data.capability === 'screen-share') return <CanvasMediaView object={props.object}/>;
  if (props.object.data.capability === 'youtube') return <YouTubeVideo object={props.object} roomId={runtime.roomId}/>;
  if (props.object.data.capability === 'captions') return <SharedCaptions/>;
  if (props.object.data.capability === 'mcp-app') return <McpApp roomId={runtime.roomId} object={props.object} selfId={props.participantId}/>;
  if (props.object.data.capability === 'work') return <WorkCard roomId={runtime.roomId} object={props.object} patch={props.patch} selfId={props.participantId} onOpenArtifact={id => fitCanvas(editor, [shapeIdForObject(id)])}/>;
  return <fieldset aria-label={props.object.title} className={`widget-content widget-content-${props.object.kind}`} onPointerDown={props.onInteract} onFocus={props.onInteract}>
    {['document','brief'].includes(String(props.object.data.capability))&&<DocumentTools object={props.object} save={state=>props.patch({data:{state}})}/>}
    {props.object.kind === 'note' ? <Note {...props} /> : props.object.kind === 'timer' ? <Timer {...props} /> : props.object.kind === 'ink' ? <Ink {...props} /> : props.object.kind === 'image' ? <Image {...props} /> : <SandboxWidget {...props} />}
  </fieldset>;
}
