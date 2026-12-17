import { WidgetPin, widgetPointer } from '../view/pin-menu';
import { useEffect, useState, type ReactNode } from 'react';
import { BaseBoxShapeUtil, getIndexAbove, HTMLContainer, resizeBox, stopEventPropagation, useEditor, type TLResizeInfo } from 'tldraw';
import type { JsonObject } from '@tldraw/utils';
import { classicShapes, type ClassicShape } from '../../shared/classic-shapes';
import { makeObject } from '../../shared/room';
import { createStarter } from '../widgets/presets';
import { WidgetContent } from '../widgets/widget-content';
import { SharedCaptions } from '../widgets/captions';
import { useWidgetRuntime } from './widget-runtime';
import { openActivity, post } from '../activities/activity-api';
import { findOpenPosition } from './placement';
import { ACTIVITY_STAGE_SIZE } from '../../shared/activity';
import { copyClassicWidget, copyLabels, type CopyKind } from './classic-widget-copy';
import { objectToShape, shapeIdForObject } from '../../shared/tldraw-adapter';
import { ImageStudio } from '../widgets/image-studio';
import { addRoomApp } from '../add-menu';
import { ROOM_APPS } from '../../shared/room-apps';
import { classicLibrary } from '../classic-library';
import { ClassicMeeting, ClassicTour } from './classic-meeting';
import { fitCanvas, focusResult } from './focus';
import { CodexThreadWidget, PrivateAttachment } from '../threads/thread-widget';
import { threadWidgetName } from '../../shared/thread-feed';
import { RequestPiece } from '../requests/request-piece';
import { isRequestPiece } from '../requests/request-layout';
import { FeatureRequestShape } from '../requests/feature-request-panel';
import { isRequestBoard } from '../requests/request-board';

type Action = 'library' | 'source' | 'add' | 'history' | 'codex-linear' | 'connections' | 'room' | 'voice';
export const CLASSIC_ACTION = 'present:classic-action';

function Shortcut({ to, children }: { to: Action; children: ReactNode }) {
  return <button type="button" onClick={() => window.dispatchEvent(new CustomEvent(CLASSIC_ACTION, { detail: to }))}>{children}</button>;
}
function Toolbox() {
  return <div className="classic-shortcuts">
    <Shortcut to="library">Browse all 25 Classic tools</Shortcut>
    <Shortcut to="codex-linear">Look up Linear issues</Shortcut>
    <Shortcut to="history">Room memory</Shortcut>
    <Shortcut to="connections">Connected apps</Shortcut>
  </div>;
}
type Custom = ClassicShape<'custom'>;
type Diagram = ClassicShape<'mermaid_stream'>;
type Infographic = ClassicShape<'infographic'>;
type ToolboxShape = ClassicShape<'toolbox'>;

function DiagramContent({ shape }: { shape: Diagram }) {
  const editor = useEditor();
  const [source, setSource] = useState(shape.props.mermaidText);
  const [editing, setEditing] = useState(false);
  const [image, setImage] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const text = shape.props.mermaidText;
    let active = true;
    setSource(text);
    setError('');
    void import('beautiful-mermaid').then(({ renderMermaidSVG }) => {
      if (!active) return;
      // Use image rendering so imported markup never becomes executable page content.
      setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderMermaidSVG(text, { bg: '#ffffff', fg: '#233329' }))}`);
    }).catch(() => {
      if (active) { setImage(''); setError('This diagram could not render. Edit its source to continue.'); }
    });
    return () => { active = false; };
  }, [shape.props.mermaidText]);
  return <>
    {editing ? <textarea aria-label="Mermaid source" value={source} maxLength={16000} onChange={e => setSource(e.target.value)}/>
      : image && <img src={image} alt={shape.props.name} draggable={false}/>}
    {error && <small role="status">{error}</small>}
    <button type="button" onClick={() => {
      if (editing) editor.updateShape<Diagram>({ id: shape.id, type: shape.type, props: { mermaidText: source } });
      setEditing(!editing);
    }}>{editing ? 'Apply diagram' : 'Edit diagram'}</button>
  </>;
}

function Chart({ shape }: { shape: Infographic | Custom }) {
  const editor = useEditor();
  const text = typeof shape.meta.chartText === 'string' ? shape.meta.chartText : '';
  const entries = text.split('\n').flatMap(line => {
    const match = /^(.{1,60}?)\s+([0-9]+(?:\.[0-9]+)?)$/.exec(line.trim());
    const value = Number(match?.[2]);
    return match && Number.isFinite(value) ? [{ label: match[1], value }] : [];
  }).slice(0, 20);
  const max = Math.max(1, ...entries.map(entry => entry.value));
  return <>
    {Array.from(new Map(entries.map(item => [item.label, item])).values()).map(({ label, value }) => <div className="classic-measure" key={label}>
      <span>{label}</span><strong>{value}</strong><i style={{ width: `${100 * value / max}%` }} />
    </div>)}
    <label>One label and value per line
      <textarea aria-label="Chart values" value={text} placeholder={'Design 12\nEngineering 18'} rows={4} maxLength={1600}
        onChange={e => editor.updateShape({ id: shape.id, type: shape.type, meta: { chartText: e.target.value } })}/>
    </label>
  </>;
}

const textValue = (value: unknown) => typeof value === 'string' ? value : '';
function Scorecard({ shape }: { shape: Custom }) {
  const editor = useEditor();
  const { roomId, selfId, onError } = useWidgetRuntime();
  const [pending, setPending] = useState(false);
  const state = shape.props.state ?? {};
  const claims = (Array.isArray(state.claims) ? state.claims : []).flatMap(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
    const text = textValue(value.quote) || textValue(value.summary) || textValue(value.text);
    return text.trim() ? [{ id: textValue(value.id) || text, text, side: value.side === 'NEG' ? 'Negative' : 'Affirmative' }] : [];
  });
  const topic = textValue(state.topic);
  async function continueDebate() {
    setPending(true);
    try {
      const bounds = editor.getShapePageBounds(shape);
      const occupied = editor.getCurrentPageShapes().flatMap(item => editor.getShapePageBounds(item) ?? []);
      const position = findOpenPosition({ x: bounds?.maxX ?? 0, y: bounds?.y ?? 0, ...ACTIVITY_STAGE_SIZE }, occupied);
      const result = await post('launch', {
        roomId, actor: selfId, kind: 'debate', position, pageId: editor.getCurrentPageId(),
        requestId: `import-${shape.id.slice(6, 68)}`, ...(topic && { topic: topic.slice(0, 180) }),
        claims: claims.slice(0, 20).map(item => ({ side: item.side, text: item.text.slice(0, 1200) })),
      });
      openActivity(result.activityId);
    } catch (e) { onError?.(e instanceof Error ? e.message : 'This debate could not open.'); }
    finally { setPending(false); }
  }
  return <>
    {topic && <strong>{topic}</strong>}
    {claims.map(claim => <div key={claim.id}><small>{claim.side}</small><p>{claim.text}</p></div>)}
    <button type="button" disabled={pending} onClick={() => void continueDebate()}>
      {claims.length ? `Bring ${Math.min(claims.length, 20)} ${claims.length === 1 ? 'claim' : 'claims'} into Debate` : 'Open Debate'}
    </button>
  </>;
}

function CustomContent({ shape }: { shape: Custom }) {
  const editor = useEditor();
  const runtime = useWidgetRuntime();
  const { name, state } = shape.props;
  function place(widget:import('../../shared/room').RoomObject) {
    if(editor.getIsReadonly())return;
    const bounds = editor.getShapePageBounds(shape);
    const occupied = editor.getCurrentPageShapes().flatMap(item => editor.getShapePageBounds(item) ?? []);
    Object.assign(widget, findOpenPosition({ ...widget, x: (bounds?.maxX ?? 0) + 28, y: bounds?.y ?? 0 }, occupied));
    const index = getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index);
    const copy = objectToShape(widget, { parentId: editor.getCurrentPageId(), index });
    editor.markHistoryStoppingPoint('Copy a Classic widget');
    editor.createShape(copy);
    fitCanvas(editor, [copy.id], 0);
  }
  function copy(kind: CopyKind) {
    if (editor.getIsReadonly()) return;
    try {
      place(copyClassicWidget(kind, state ?? {}, runtime.selfId));
    } catch (error) { runtime.onError?.(error instanceof Error ? error.message : 'Could not copy this widget.'); }
  }
  function patch(data: JsonObject) {
    const current = editor.getShape<Custom>(shape.id);
    if (current?.type !== 'custom') return;
    editor.updateShape<Custom>({ id: shape.id, type: 'custom', props: { state: { ...current.props.state, ...data } } });
  }
  if (name === 'RetroTimerEnhanced') {
    const timer = createStarter('timer', runtime.selfId, { x: shape.x, y: shape.y });
    const initial = Number(state?.initialMinutes ?? 0) * 60 + Number(state?.initialSeconds ?? 0);
    const duration = Number(state?.configuredDuration ?? state?.durationSeconds ?? initial);
    const remaining = Number(state?.timeLeft ?? state?.remainingSeconds ?? (duration || 300));
    timer.data = { ...timer.data, ...(duration && { durationMs: duration * 1000 }),
      ...(Number.isFinite(remaining) && { remainingMs: remaining * 1000 }), ...state };
    return <WidgetContent object={timer} participantId={runtime.selfId} increment={() => undefined}
      patch={operation => patch(operation.data as JsonObject)} />;
  }
  const display = () => {
    switch (name) {
      case 'OnboardingGuide': return <ClassicTour/>;
      case 'ComponentToolbox': return <Toolbox/>;
      case 'CodexRemoteWidget': return <button type="button" onClick={()=>{
        const job=makeObject('widget',runtime.selfId,{x:0,y:0});
        place({...job,kind:'widget',title:'Follow through',w:390,h:390,data:{capability:'work',owner:localStorage.getItem('present:name')||'Guest',prompt:textValue(state?.taskPrompt).slice(0,1600)}});
      }}>Start a new Codex work card</button>;
      case 'AIImageGenerator': return <ImageStudio shape={shape} patch={patch}/>;
      case 'YoutubeSearchEnhanced':
      case 'ResearchPanel':
      case 'WeatherForecast': {
        const key=name==='ResearchPanel'?'research':name==='WeatherForecast'?'weather':'video_search';
        const query=textValue(state?.location??state?.currentTopic??state?.searchQuery??state?.initialQuery);
        return <><p>{query}</p><button type="button" onClick={()=>void addRoomApp({
          roomId:runtime.roomId,actor:runtime.selfId,pageId:()=>editor.getCurrentPageId(),
          position:()=>findOpenPosition({x:shape.x+shape.props.w+28,y:shape.y,w:520,h:440},
            editor.getCurrentPageShapes().flatMap(s=>editor.getShapePageBounds(s)??[])),
          onAdded:id=>void focusResult(editor,[shapeIdForObject(id)]),
        },ROOM_APPS,key,{query:query.slice(0,600)}).catch(e=>runtime.onError?.(e.message))}>Open interactive app</button></>;
      }
      case 'LiveCaptions': return <SharedCaptions/>;
      case 'InfographicWidget': return <><ImageStudio shape={shape} patch={patch}/><details><summary>Build a bar chart</summary><Chart shape={shape}/></details></>;
      case 'DebateScorecard': return <Scorecard shape={shape}/>;
      case 'LinearKanbanBoard': return <Shortcut to="codex-linear">Open Linear issues</Shortcut>;
      case 'MemoryRecallWidget': return <Shortcut to="history">Open room memory</Shortcut>;
      case 'ContextFeeder': return <Shortcut to="source">Add context sources</Shortcut>;
      case 'McpAppWidget': return <Shortcut to="connections">Choose an app connection</Shortcut>;
      case 'LivekitParticipantTile':
      case 'LivekitScreenShareTile':
      case 'LivekitRoomConnector': return <ClassicMeeting kind={name} place={place}/>;
      case 'MeetingSummaryWidget':
      case 'DocumentEditor': {
        const field = name === 'MeetingSummaryWidget' ? 'summary' : state?.content !== undefined ? 'content' : 'markdown';
        return <textarea aria-label={name} value={textValue(state?.[field] ?? state?.text)}
          onChange={event => patch({ [field]: event.target.value })} maxLength={8000}/>;
      }
      default: return Object.hasOwn(copyLabels, name) ? null : <Shortcut to="add">Add an instrument</Shortcut>;
    }
  };
  return <>
    {display()}
    {Object.hasOwn(copyLabels, name) && <button type="button" onClick={() => copy(name as CopyKind)}>{copyLabels[name as CopyKind]}</button>}
    {state && !['AIImageGenerator','InfographicWidget'].includes(name) && Object.keys(state).length > 0 && <details><summary>Original widget data</summary>
      <pre>{JSON.stringify(state, null, 2)}</pre>
    </details>}
  </>;
}

type Shape = Custom | Diagram | Infographic | ToolboxShape;
abstract class ClassicBox<S extends Shape> extends BaseBoxShapeUtil<S> {
  override canScroll() { return true; }
  override getText(shape: S) {
    if(shape.type==='infographic')return 'Infographic';
    const name=shape.props.name;
    return classicLibrary.find(([id])=>id===name)?.[1] ?? name;
  }
  getIndicatorPath(shape: S) {
    const path = new Path2D();
    path.roundRect(0, 0, shape.props.w, shape.props.h, 12);
    return path;
  }
  component(shape: S) {
    return <HTMLContainer className="classic-box pin-host" style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
      <WidgetPin id={shape.id} title={this.getText(shape)}/>
      <div className="classic-box-title">{this.getText(shape)}</div>
      <fieldset aria-label={this.getText(shape)} className="classic-box-body" onPointerDown={widgetPointer} onPointerUp={widgetPointer}
        onTouchStart={event => this.editor.markEventAsHandled(event)} onTouchEnd={event => this.editor.markEventAsHandled(event)}
        onDoubleClick={stopEventPropagation} onWheel={stopEventPropagation}>
        {shape.type === 'custom' ? <CustomContent shape={shape}/>
          : shape.type === 'mermaid_stream' ? <DiagramContent shape={shape}/>
          : shape.type === 'toolbox' ? <Toolbox/> : <Chart shape={shape}/>}
      </fieldset>
    </HTMLContainer>;
  }
}
export class ClassicWidgetUtil extends ClassicBox<Custom> {
  static override type = 'custom' as const;
  static override props = classicShapes.custom.props;
  override getText(shape: Custom) {
    if (shape.props.name === 'CodexAttachment') return 'Codex attachment';
    if (shape.props.name === threadWidgetName) return 'Codex thread';
    return isRequestBoard(shape) ? 'Feature requests' : isRequestPiece(shape) ? 'Feature request' : super.getText(shape);
  }
  override onResize(shape: Custom, info: TLResizeInfo<Custom>) {
    if(shape.props.name==='CodexAttachment')return resizeBox(shape,info,{minWidth:195,minHeight:124});
    if (shape.props.name === threadWidgetName) return resizeBox(shape, info, { minWidth: 340, minHeight: 360, maxWidth: 2000, maxHeight: 2400 });
    if (isRequestPiece(shape)) return resizeBox(shape, info, { minWidth: 248, minHeight: 108 });
    return isRequestBoard(shape)
      ? resizeBox(shape, info, { minWidth: 334, minHeight: 248, maxWidth: 4000, maxHeight: 4000 })
      : resizeBox(shape, info);
  }
  override component(shape: Custom) {
    if(shape.props.name==='CodexAttachment')return <PrivateAttachment shape={shape}/>;
    if (shape.props.name === threadWidgetName) return <CodexThreadWidget shape={shape}/>;
    if (isRequestPiece(shape)) return <RequestPiece shape={shape}/>;
    return isRequestBoard(shape) ? <FeatureRequestShape shape={shape}/> : super.component(shape);
  }
  getDefaultProps() { return { w: 440, h: 320, name: 'Classic widget', customComponent: '', state: {} }; }
}
export class ClassicToolboxUtil extends ClassicBox<ToolboxShape> {
  static override type = 'toolbox' as const;
  static override props = classicShapes.toolbox.props;
  getDefaultProps() { return { w: 330, h: 270, name: 'Toolbox' }; }
}
export class ClassicChartUtil extends ClassicBox<Infographic> {
  static override type = 'infographic' as const;
  static override props = classicShapes.infographic.props;
  getDefaultProps() { return { w: 380, h: 340 }; }
}
export class ClassicDiagramUtil extends ClassicBox<Diagram> {
  static override type = 'mermaid_stream' as const;
  static override props = classicShapes.mermaid_stream.props;
  getDefaultProps() { return { w: 500, h: 360, name: 'Diagram', mermaidText: 'flowchart LR\nIdea --> Prototype --> Review' }; }
}
export const classicShapeUtils = [ClassicWidgetUtil, ClassicToolboxUtil, ClassicChartUtil, ClassicDiagramUtil];
