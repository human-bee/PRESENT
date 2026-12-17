import { selectedRecords } from './tldraw/voice-page';
import {clientCallSchema} from '../shared/voice-canvas';
import {validateRoomCall} from '../shared/action-authority';
import {executeLocal} from './voice/local-action';
import {createThreadConversation} from './threads/conversation';
import {runWidget} from './threads/thread-commands';
import { ThreadAccess } from './threads/thread-widget';
import { openThreadWidget,switchThreadHost } from './threads/thread-source';
import { exactThreadId } from '../shared/feature-request';
import { CodexWorkspace } from './codex-workspace';
import { workspacePost, webText, addToCanvas, type StartWorkspace } from './workspace-actions';
import { useViewerControls } from './access/viewer';
import type { RoomGrant } from '../shared/room-access';
import { RoomPanel } from './access/room-panel';
import { SceneControls } from './scenes/scene-controls';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { makeObject, type Operation } from '../shared/room';
import { Canvas, type Viewport } from './canvas';
import { createShapeId, getIndexAbove, useValue } from 'tldraw';
import { AskPresent, type AskHandle } from './ask-present';
import { objectToShape, shapeIdForObject } from '../shared/tldraw-adapter';
import { createCanvasContext } from './tldraw/context';
import type { CanvasStill } from '../shared/canvas-commands';
import { ROOM_APPS } from '../shared/room-apps';
import { type ClassicName, isClassicName } from '../shared/classic-catalog';
import { APP_INTENT } from './widgets/room-app-intents';
import { mcpAppSchema } from '../shared/mcp-app';
import { AddMenu, addRoomApp, type AddKind } from './add-menu';
import { createCapability } from './widgets/packs';
import { isCapabilityKind } from '../shared/capabilities';
import { CanvasMediaProvider } from './media/media-context';
import { makeMediaObject } from '../shared/media-reference';
import { makeVideoObject } from '../shared/video-reference';
import { navigateToRoom } from './identity';
import { getRoomId, useRoom } from './room-client';
import { Icon, type IconName } from './icons';
import { createStarter } from './widgets/presets';
import { providerSchema, composerOptionsSchema, agentNames, readProviderPreference, providerUnavailableReason, type ProviderAvailability, type AgentProvider, type ComposerOptions } from '../shared/agent-models';
import { controlNativeCanvas } from './tldraw/native-controls';
import { useWebMCP } from './webmcp';
import { useMedia } from './media/use-media';
import { RoomAudio } from './media/media-elements';
import { People, type PeopleLayout } from './people';
import { ViewControls } from './view/view-controls';
import { CLASSIC_ACTION } from './tldraw/classic-shapes';
import { useCompactControls } from './use-compact-controls';
import { Settings } from './settings';
import { ConnectionsPanel } from './connections-panel';
import { RoomLibraryPanel, VersionHistory } from './room-library-panel';
import { CodexLinearPanel } from './codex-linear-panel';
import { CodexAppsPanel, useCodexAppTask } from './codex-apps-panel';
import { type AppRequest, type AppRequestReceipt } from '../shared/codex-apps';
import { VoiceControl } from './voice-control';
import { gameVoiceLab } from './media/microphone';
import { RoomMemory } from './room-memory';
import { FeatureRequestsContext } from './requests/feature-request-panel';
import { requestBoard } from './requests/request-board';

import type { FeatureRequestReceipt } from '../shared/feature-request';
import { useFeatureRequests } from './requests/use-feature-requests';
import { MAX_SELECTED_DOCUMENT_SOURCES, readDocumentText } from '../shared/document-sources';
import { fitCanvas, focusResult } from './tldraw/focus';
import { ActivityController } from './activities/activity-stage';
import { launchActivity, openActivity } from './activities/activity-api';
import { savePendingGeneration, updatePendingGeneration, loadPendingGeneration, forgetPendingGeneration, type PendingGeneration } from './requests/pending-generation';
import { WIDGET_SHORTCUT_EVENT } from './widgets/sandbox';
import { findOpenPosition } from './tldraw/placement';
import { createPlanningReview, createPlanningObserver, readPlanningReceipt, savePlanningReceipt, type PlanningReceipt } from './onboarding/planning-review';

export function App({ accessGrant, onRoomOpen, onAccessLeave }: { accessGrant?: RoomGrant; onRoomOpen?: (id: string) => void | Promise<void>; onAccessLeave?: () => void } = {}) {
  const viewer = accessGrant?.role === 'viewer';
  useViewerControls(viewer);
  const [roomId] = useState(() => accessGrant?.roomId ?? getRoomId());
  const [name, setName] = useState(() => localStorage.getItem('present:name') || 'Guest');
  const { compact, roomRoot } = useCompactControls(!gameVoiceLab && !viewer);
  const [layout, setLayout] = useState<PeopleLayout>('corners');
  const room = useRoom(roomId, name, accessGrant);
  const media = useMedia(roomId, room.selfId, name);
  const viewport = room.viewport;
  const selected = room.selected[0] ?? null;
  const select = (id: string | null) => room.editor?.setSelectedShapes(id ? [shapeIdForObject(id)] : []);
  const setViewport = (v: Viewport) => room.editor?.setCamera({ x: v.x / v.zoom, y: v.y / v.zoom, z: v.zoom });
  const [linearTarget, setLinearTarget] = useState<string>();
  const [panel, setPanel] = useState<'view' | 'add' | 'more' | 'settings' | 'history' | 'room' | 'voice' | 'planning' | 'connections' | 'codex-linear' | 'codex-apps' | 'workspace' | 'room-library' | 'versions' | null>(null);
  useEffect(() => {
    if (!compact) {
      if (panel === 'more') setPanel(null);
      return;
    }
    if (!panel || !['more', 'add', 'voice', 'settings', 'history', 'planning'].includes(panel)) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Element && !event.target.closest('.popover, .bottom-area')) setPanel(null);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [compact, panel]);
  const [showLibrary, setShowLibrary] = useState(false);
  const [prefillSource, setPrefillSource] = useState(false);
  useEffect(() => {
    if (panel !== 'add') setShowLibrary(false);
    if (panel !== 'history') setPrefillSource(false);
  }, [panel]);
  useEffect(() => {
    if (viewer) return;
    const open = (event: Event) => {
      const action: unknown = (event as CustomEvent).detail;
      if (!accessGrant && action && typeof action === 'object' && 'refresh' in action && typeof action.refresh === 'string') {
        setLinearTarget(action.refresh);
        setPanel('codex-linear');
        return;
      }
      if (action && typeof action === 'object' && 'draft' in action && typeof action.draft === 'string') {
        const draft = action.draft.slice(0, 3000);
        setPrompt(current => current || draft);
        setPanel(null);
        requestAnimationFrame(() => input.current?.focus());
      }
      if (action==='library') {setShowLibrary(true);setPanel('add');}
      if (action==='source') {setPrefillSource(true);setPanel('history');}
      if (action === 'add' || action === 'history' || action === 'room' || action === 'voice') setPanel(action);
      if (!accessGrant && (action === 'codex-linear' || action === 'connections')) setPanel(action);
    };
    window.addEventListener(CLASSIC_ACTION, open);
    window.addEventListener(APP_INTENT, open);
    return () => { window.removeEventListener(CLASSIC_ACTION, open); window.removeEventListener(APP_INTENT, open); };
  }, [viewer, accessGrant]);
  useEffect(() => { if (panel !== 'codex-linear') setLinearTarget(undefined); }, [panel]);
  const codexAppTask = useCodexAppTask(roomId);
  const startCodexApp = codexAppTask.start;
  const openCodexApp = useCallback((request: AppRequest): AppRequestReceipt => {
    if (accessGrant) throw new Error('Codex apps are available in the local preview.');
    startCodexApp(request);
    setPanel('codex-apps');
    return { status: 'app_request_started', app: request.app, resultLocation: 'connected_apps' };
  }, [accessGrant, startCodexApp]);
  const [toast, setToast] = useState('');
  const [voiceActive, setVoiceActive] = useState(false);
  const [showCallNotice, setShowCallNotice] = useState(false);
  useEffect(() => {
    const disconnected = media.status === 'disconnected';
    setShowCallNotice(disconnected);
    if (!disconnected) return;
    const timeout = setTimeout(() => setShowCallNotice(false), 8000);
    return () => clearTimeout(timeout);
  }, [media.status]);
  const revealRequests = useCallback(() => {
    setPanel(null);
    requestBoard(room.editor, true);
  }, [room.editor]);
  const featureDrafts = useFeatureRequests(roomId, room.editor, setToast, revealRequests, !accessGrant && !viewer);
  const dogfood = accessGrant || viewer ? undefined : featureDrafts.session;
  const openDraft = featureDrafts.open;
  const openFeatureRequest = useCallback((suggestion?: string): FeatureRequestReceipt => {
    if (viewer) throw new Error('Feature requests are unavailable in this view.');
    revealRequests();
    return openDraft(undefined, suggestion);
  }, [viewer, openDraft, revealRequests]);
  function requestFeature() {
    try { openFeatureRequest(); }
    catch (error) { setToast(error instanceof Error ? error.message : 'Could not open feature requests.'); }
  }
  const draftFeatureRequest = viewer ? undefined : openFeatureRequest;
  const recentRequests = accessGrant || viewer ? undefined : featureDrafts.recentRequests;
  const fileFeatureRequest = accessGrant || viewer ? undefined : featureDrafts.file;
  const runCodexApp = accessGrant ? undefined : openCodexApp;
  const instrument = useRef<((key:ClassicName)=>Promise<void>) | undefined>(undefined);
  useEffect(()=>{
    instrument.current=key=>chooseClassic(key,which=>{
      setPanel('add'); setShowLibrary(false);
      requestAnimationFrame(()=>{if(which==='mcp')document.querySelector<HTMLButtonElement>('.add-menu button[aria-expanded="false"]')?.click();
        else document.querySelector<HTMLInputElement>('.video-link-entry input')?.focus()});
    });
  });
  const openInstrument=useCallback(async (key:unknown)=>{
    if(!isClassicName(key)||!instrument.current)throw Error('Unknown Classic tool.');
    await instrument.current(key);
    return {status:'opened',instrument:key};
  },[]);
  const [workspaceStart, setWorkspaceStart] = useState<StartWorkspace>({ tab: 'threads' });
  const workspace = useCallback(async (start: StartWorkspace) => {
    if (accessGrant || viewer) throw Error('Only the private room owner can open this workspace.');
    if(start.lifecycle){
      const job=start.lifecycle;
      const editor=room.editor;
      if(!editor || editor.getIsReadonly())throw Error('Open an editable canvas first.');
      const page=editor.getCurrentPageId();
      const result=await workspacePost(roomId,job.action==='start'?{...job,requestId:crypto.randomUUID()}:
        {action:'move',threadId:job.threadId,host:job.host,to:job.to});
      if(result.status!=='verified'||!result.thread){setToast(result.message);return {status:result.status,message:result.message};}
      const thread=result.thread;
      if(editor.getCurrentPageId()!==page)throw Error(job.action==='start'?'Thread created on '+thread.host+'. Open '+thread.id+' in Codex. The page changed.':'The page changed. The widget has not moved.');
      const shapeId=job.action==='move'?switchThreadHost(editor,job,thread,job.selectedId):openThreadWidget(editor,thread);
      if(job.action==='start'&&shapeId)editor.select(shapeId);
      setToast(result.message);
      return {status:'verified',shapeId,host:thread.host,threadId:thread.id,project:thread.projectName??thread.projectId,message:result.message};
    }
    if(start.command){
      const result=await runWidget(start.command,room.editor?.getCurrentPageId());
      setToast(result.message);
      return result;
    }
    if(start.widget){
      const threadId=exactThreadId(start.query);
      if(!threadId)throw Error('Use a complete Codex thread link.');
      const page=room.editor?.getCurrentPageId();
      const result=await workspacePost(roomId,{action:'open',threadId});
      if(result.status!=='verified'||result.thread?.id!==threadId)throw Error(result.message);
      if(room.editor?.getCurrentPageId()!==page)throw Error('The page changed. Open the thread again.');
      const id=openThreadWidget(room.editor,result.thread);
      setPanel(null);
      return {status:'opened',shapeId:id,message:'Opened the verified thread widget. Check its sync status for updates.'};
    }
    if (start.tab === 'web' && start.query) {
      const page = room.editor?.getCurrentPageId();
      setToast('Checking public sources…');
      const result = await workspacePost(roomId, { action:'research', query:start.query });
      let added = false;
      if (result.status === 'sourced' && start.share && room.editor?.getCurrentPageId() === page) {
        await addToCanvas(room.editor, webText(result), 'Public web research');
        added = true;
      }
      setToast(added ? 'Added findings and sources to the canvas.' : result.message);
      setWorkspaceStart({ ...start, result }); setPanel('workspace');
      return { ...result, added };
    }
    setWorkspaceStart({ ...start }); setPanel('workspace');
    if(start.citation)return {status:'opened',message:'Checking the linked turn in the private draft panel. Nothing sent.'};
    return { status:'opened', message:start.tab==='web' ? 'What public question should I search?' : 'Opened the private Codex browser. Check the result there.' };
  }, [roomId, room.editor, accessGrant, viewer]);
  const canvasContext = useMemo(() => ({
    ...createCanvasContext(room.editor, room.viewChannel),
    selection: () => featureDrafts.savedRequests.snapshot(room.editor ? selectedRecords(room.editor) : null),
    savedRequests: accessGrant || viewer ? undefined : featureDrafts.savedRequests, dogfood, draftFeatureRequest, fileFeatureRequest, reviewDraft:featureDrafts.reviewDraft, recentRequests, runCodexApp, notify: setToast,
    openInstrument:accessGrant||viewer?undefined:openInstrument, workspace:accessGrant||viewer?undefined:workspace,
  }), [room.editor, room.viewChannel, dogfood, draftFeatureRequest, fileFeatureRequest, featureDrafts.savedRequests, featureDrafts.reviewDraft, recentRequests, runCodexApp, accessGrant, viewer, openInstrument, workspace]);
  const currentCanvas = useRef(canvasContext);
  currentCanvas.current = canvasContext;
  const conversation = useMemo(() => createThreadConversation({
    context: () => currentCanvas.current, post: command => workspacePost(roomId,command),
    personal: true, current: () => !!currentCanvas.current.workspace,
  }), [roomId, viewer, accessGrant]);
  const [planningReceipt, setPlanningReceipt] = useState<PlanningReceipt | null>(() => readPlanningReceipt(roomId));
  const [observePlanning, setObservePlanning] = useState(() => Boolean(readPlanningReceipt(roomId)));
  const planningObserver = useRef<ReturnType<typeof createPlanningObserver> | null>(null);
  const [prompt, setPrompt] = useState('');
  const [sourceSelection, setSourceSelection] = useState<string[]>([]);
  const contextSourceIds = sourceSelection.filter(id =>
    room.room.objects.some(object => object.id === id && readDocumentText(object).trim()));
  const [capabilities, setCapabilities] = useState<Record<string, unknown>>({});
  const providerStorageKey = accessGrant ? 'present:invite-provider' : 'present:provider';
  const [providerPreference, setProvider] = useState<AgentProvider | undefined>(() => { try { return readProviderPreference(localStorage.getItem(providerStorageKey)); } catch { return undefined; } });
  const serverProvider = providerSchema.safeParse(capabilities.defaultProvider);
  // An explicit preference always wins. Only an unconfigured first visit uses the operator's transport choice.
  const provider = providerPreference ?? (serverProvider.success ? serverProvider.data : accessGrant ? 'cerebras' : 'sol');
  const providerProblem = providerUnavailableReason(provider, (capabilities.providers ?? []) as ProviderAvailability[]);
  const [generationOptions, setGenerationOptions] = useState<ComposerOptions>(() => { try { return composerOptionsSchema.parse(JSON.parse(localStorage.getItem('present:generation-options') ?? '{"reasoning":"low","fast":false}')); } catch { return { reasoning: 'low', fast: false }; } });
  useEffect(() => { try { if (providerPreference) localStorage.setItem(providerStorageKey, providerPreference); localStorage.setItem('present:generation-options', JSON.stringify(generationOptions)); } catch { /* Session-only if storage is blocked. */ } }, [providerStorageKey, providerPreference, generationOptions]);
  const [busy, setBusy] = useState(false);
  const [lastGeneration, setLastGeneration] = useState('');
  const [pendingGeneration, setPendingGeneration] = useState<PendingGeneration | null>(null);
  const generationController = useRef<AbortController | null>(null);
  useEffect(() => () => generationController.current?.abort(), []);
  useEffect(() => {
    if (!room.selfId) return;
    const saved = loadPendingGeneration(roomId, room.selfId);
    setPendingGeneration(saved);
    if (saved) setPrompt(saved.prompt);
  }, [roomId, room.selfId]);
  const input = useRef<AskHandle>(null);
  const darkMode = useValue('room theme', () => room.editor?.user.getIsDarkMode() ?? false, [room.editor]);
  const focusMode = useValue('room focus mode', () => room.editor?.getInstanceState().isFocusMode ?? false, [room.editor]);
  useLayoutEffect(() => {
    if (focusMode) setPanel(null);
    input.current?.blur();
  }, [focusMode]);
  useEffect(() => { fetch('/api/agents').then(r => r.json()).then(setCapabilities).catch(() => {}); }, []);
  useEffect(() => { localStorage.setItem('present:name', name); }, [name]);
  useEffect(() => { if (!toast) return; const timeout = setTimeout(() => setToast(''), 6500); return () => clearTimeout(timeout); }, [toast]);
  useEffect(() => {
    if (!observePlanning || !room.connected) return;
    planningObserver.current ??= createPlanningObserver(readPlanningReceipt(roomId));
    const receipt = planningObserver.current.observe(room.room.objects);
    try { savePlanningReceipt(roomId, receipt); setPlanningReceipt(receipt); }
    catch { setObservePlanning(false); planningObserver.current = null; setToast('Local observations could not be saved.'); }
  }, [observePlanning, room.connected, room.room.objects, roomId]);
  const attempt = (op: Operation) => { void room.act(op).catch(error => setToast(error.message)); };
  const position = (size = { w: 390, h: 390 }) => {
    const editor = room.editor, view = editor?.getViewportPageBounds();
    const x = (view ? view.x + view.w / 2 : (innerWidth / 2 - viewport.x) / viewport.zoom) - size.w / 2;
    const y = (view ? view.y + view.h / 2 : (innerHeight / 2 - viewport.y) / viewport.zoom) - size.h / 2;
    const occupied = editor?.getCurrentPageShapes().flatMap(shape => { const bounds = editor.getShapePageBounds(shape); return bounds ? [bounds] : []; }) ?? room.room.objects;
    return findOpenPosition({ x, y, w: size.w, h: size.h }, occupied);
  };
  function addContextSource(title: string, text: string, frame = false): boolean {
    const editor = room.editor;
    if (!editor || viewer || !room.connected) return false;
    const object = createCapability('document', room.selfId, { x: 0, y: 0 });
    Object.assign(object, position(object), { title });
    object.data.state = { markdown: text };
    const index = getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index);
    editor.markHistoryStoppingPoint('Add context source');
    editor.createShape(objectToShape(object, { parentId: editor.getCurrentPageId(), index }));
    if (frame) void focusResult(editor, [shapeIdForObject(object.id)]);
    return true;
  }
  function toggleContextSource(id: string) {
    if (contextSourceIds.includes(id)) setSourceSelection(contextSourceIds.filter(sourceId => sourceId !== id));
    else if (contextSourceIds.length < MAX_SELECTED_DOCUMENT_SOURCES) setSourceSelection([...contextSourceIds, id]);
  }
  function add(kind: AddKind) {
    const editor = room.editor;
    if (!editor || viewer) return;
    if (kind === 'debate') {
      setPanel(null);
      void launchActivity(editor, roomId, room.selfId, 'debate')
        .then(result => openActivity(result.activityId))
        .catch(error => setToast(error.message));
      return;
    }
    const object = isCapabilityKind(kind) ? createCapability(kind, room.selfId, { x: 0, y: 0 }) : createStarter(kind, room.selfId, { x: 0, y: 0 });
    Object.assign(object, position(object));
    const index = getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index);
    editor.markHistoryStoppingPoint(`Add ${kind}`);
    editor.createShape(objectToShape(object, { parentId: editor.getCurrentPageId(), index }));
    select(object.id); setPanel(null);
    // Instruments have different sizes. Frame the actual new shape above the
    // composer and dock so their controls cannot steal its first interactions.
    fitCanvas(editor, [shapeIdForObject(object.id)], 0);
  }
  async function chooseClassic(key: ClassicName, pick: (which:'mcp'|'video')=>void) {
    const editor=room.editor;
    if (!editor || !room.connected || viewer || accessGrant) throw Error('Reconnect to the local room first.');
    switch(key) {
      case 'RetroTimerEnhanced': return add('timer');
      case 'ActionItemTracker': return add('kanban');
      case 'MeetingSummaryWidget': return add('brief');
      case 'DocumentEditor': return add('document');
      case 'LiveCaptions': return add('captions');
      case 'DiceWidget': return add('dice');
      case 'CardWidget': return add('cards');
      case 'CrowdPulseWidget': return add('audience');
      case 'DebateScorecard': return add('debate');
      case 'LinearKanbanBoard': setLinearTarget(undefined); return setPanel('codex-linear');
      case 'ContextFeeder': setPrefillSource(true); return setPanel('history');
      case 'MemoryRecallWidget': return setPanel('history');
      case 'McpAppWidget': return pick('mcp');
      case 'YoutubeEmbed': return pick('video');
      case 'ResearchPanel': return addRoomApp(placement,ROOM_APPS,'research',{});
      case 'WeatherForecast': return addRoomApp(placement,ROOM_APPS,'weather',{});
      case 'YoutubeSearchEnhanced': return addRoomApp(placement,ROOM_APPS,'video_search',{});
      case 'CodexRemoteWidget': return addWork('');
      default: {
        const id=createShapeId();
        const size=key==='AIImageGenerator'||key==='InfographicWidget'?{w:510,h:590}:{w:420,h:360};
        editor.markHistoryStoppingPoint('Add Classic tool');
        editor.createShape({id,type:'custom',...position(size),props:{name:key,customComponent:id.slice(6),...size,state:{}}});
        setPanel(null);
        fitCanvas(editor,[id],0);
      }
    }
  }
  function addWork(prompt:string) {
    const object = makeObject('widget', room.selfId, position(), { capability: 'work', owner: name, prompt });
    object.title = 'Follow through'; object.w = 390; object.h = 390;
    attempt({ type:'put',object });
    setPanel(null);
    if(room.editor)void focusResult(room.editor,[shapeIdForObject(object.id)]);
  }
  function focus(ids: string[] = []) {
    const editor = room.editor;
    if (!editor) return;
    const targets = ids.map(shapeIdForObject).filter(id => editor.getShape(id));
    fitCanvas(editor, targets);
  }
  function openPlanningReview() {
    const editor = room.editor;
    if (!editor || viewer || !room.connected) return;
    let brief = room.room.objects.find(object => object.data.planningReview === true && object.data.capability === 'brief');
    if (!brief) {
      const objects = createPlanningReview(room.selfId, position({ w: 1032, h: 740 }));
      editor.markHistoryStoppingPoint('Start planning & review');
      let index = getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index);
      for (const object of objects) { editor.createShape(objectToShape(object, { parentId: editor.getCurrentPageId(), index })); index = getIndexAbove(index); }
      brief = objects[0];
    }
    select(brief.id); fitCanvas(editor, [shapeIdForObject(brief.id)], 0); setPanel('planning');
  }
  const webmcp = useWebMCP({ threadOwner:!accessGrant&&!viewer, viewChannel: room.viewChannel, room: room.room, participants: room.participants, selected, viewport, act: room.act, focus, editor: room.editor, draftFeatureRequest });
  async function generate(text: string, mode: 'new' | 'recover' | 'continue' = 'new') {
    if (viewer || !text.trim() || busy || !room.connected) return;
    if (mode === 'new' && pendingGeneration) { setToast('Check the saved request before starting another one.'); return; }
    if (mode === 'continue' && !['failed', 'missing', 'interrupted'].includes(pendingGeneration?.outcome ?? '')) return;
    if (mode !== 'recover' && providerProblem) { setToast(providerProblem); return; }
    const controller = new AbortController(); generationController.current = controller;
    const snapshot=canvasContext.selection?.();
    setBusy(true); setPrompt(''); setPanel(null);
    try {
      const view = room.editor?.getViewportPageBounds();
      let saved: PendingGeneration;
      if (mode === 'recover') {
        if (!pendingGeneration) return;
        saved = pendingGeneration;
      } else {
        const selection = snapshot?.selectedIds.map(id=>id.startsWith('shape:')?id.slice(6):id) ?? [...room.selected], pageId = room.editor?.getCurrentPageId();
        const selectedShapes=room.editor?.getSelectedShapes()??[];
        const nativeSelected=selectedShapes.length && !snapshot?.objects?.some(o=>o.thread) && !snapshot?.request &&
          selectedShapes.every(shape=>shape.type!=='custom' && shape.type!=='present-widget');
        let still: CanvasStill | null | undefined;
        if (nativeSelected) {
          let timeout: ReturnType<typeof setTimeout> | undefined;
          let rejectCapture: (reason: unknown) => void = () => {};
          const interrupted = new Promise<never>((_, reject) => { rejectCapture = reject; });
          const cancelCapture = () => rejectCapture(controller.signal.reason);
          controller.signal.addEventListener('abort', cancelCapture, { once: true });
          try { still = await Promise.race([canvasContext.capture?.('selection'), interrupted, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('The selected picture could not be captured in time. Try again.')), 6000); })]); }
          finally { clearTimeout(timeout); controller.signal.removeEventListener('abort', cancelCapture); }
          if (!still || still.dataUrl.length > 1500000) throw new Error('The selected picture could not be captured within the image limit. Select a smaller area and try again.');
          if (pageId !== room.editor?.getCurrentPageId() || JSON.stringify(selection) !== JSON.stringify(room.editor?.getSelectedShapeIds().map(id => id.slice(6)))) throw new Error('Your selection changed during capture. Select it again.');
        }
        controller.signal.throwIfAborted();
        saved = savePendingGeneration({ ...generationOptions, roomId, pageId, viewport: view && { x: view.x, y: view.y, w: view.w, h: view.h }, prompt: text, provider, position: position(), selection, ...(contextSourceIds.length && { contextSourceIds }), actor: room.selfId, ...(still ? { canvasImage: still.dataUrl, canvasImageCaption: still.caption } : {}) });
      }
      setPendingGeneration(saved);
      for (let attempt = saved.attempt; attempt < 2; attempt++) {
        const response = await fetch('/api/agents/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal, body: JSON.stringify({ ...saved.payload, requestId: `${saved.requestId}:${attempt}`, ...(mode === 'recover' ? { recoverOnly: true } : {}) }) });
        const result = await response.json();
        if (!response.ok) {
          if (mode === 'recover' && ['running', 'failed', 'missing', 'interrupted'].includes(result.requestState)) { saved = updatePendingGeneration({ ...saved, outcome: result.requestState }); setPendingGeneration(saved); }
          throw new Error(result.error || 'The agent could not finish that. Check the saved request.');
        }
        if (result.clientTool) {
          // A saved planning response can never replay a browser side effect.
          if(result.replayed||mode!=='new'){setToast('Found a past editor plan. No action repeated.');break;}
          controller.signal.throwIfAborted();
          forgetPendingGeneration(roomId,room.selfId);setPendingGeneration(null);
          const call=validateRoomCall(clientCallSchema.parse(result.clientTool));
          const canvas=currentCanvas.current;
          if(saved.payload.pageId!==canvas.selection()?.pageId)throw Error('The page changed. Nothing applied.');
          const receipt=await executeLocal(call,{id:saved.requestId,text,selection:snapshot,at:Date.now()},{canvas,conversation});
          if(receipt&&typeof receipt==='object'&&'message' in receipt&&typeof receipt.message==='string')setToast(receipt.message);
          break;
        }
        if (result.nativeControl) {
          if (result.replayed && result.nativeControl.command !== 'discover') {
            setToast('The earlier editor action was already returned. Check the canvas before repeating it.');
            break;
          }
          const outcome = await controlNativeCanvas(room.editor, result.nativeControl);
          if (outcome && typeof outcome === 'object' && 'message' in outcome && typeof outcome.message === 'string') setToast(outcome.message);
          if (result.nativeControl.command === 'discover') {
            if (attempt === 1) throw new Error('Native tools were discovered, but the agent did not select an action.');
            // Replay must never open the next paid planning turn. The original
            // caller stores that step before dispatch so reload can replay it.
            if (mode === 'recover') { saved = updatePendingGeneration({ ...saved, outcome: 'missing' }); setPendingGeneration(saved); setToast('Discovery was recovered. Start a new continuation to request an action.'); return; }
            saved = updatePendingGeneration({ ...saved, attempt: 1, payload: { ...saved.payload, nativeCatalog: outcome } }); setPendingGeneration(saved); continue;
          }
        }
        const ids = result.objectIds ?? (result.objectId ? [result.objectId] : []);
        if (room.editor && ids.length) void focusResult(room.editor, ids.map(shapeIdForObject), result.kind !== 'scene');
        setLastGeneration(result.replayed ? 'Recovered the previous result' : `${result.providerName || agentNames[result.provider as AgentProvider]} · ${(result.elapsedMs / 1000).toFixed(1)}s`);
        break;
      }
      forgetPendingGeneration(roomId, room.selfId); setPendingGeneration(null);
    } catch (error) { setToast(controller.signal.aborted ? 'Interrupted. Check the saved result before starting another request.' : error instanceof Error ? error.message : 'Something went wrong.'); setPrompt(text); }
    finally { generationController.current = null; setBusy(false); }
  }
  useEffect(() => {
    const editor = room.editor;
    if (!busy || !editor) return;
    let framed = false;
    const timer = setInterval(() => {
      const drafts = editor.getCurrentPageShapes().filter(s => s.meta.sceneDraft);
      if (!framed && drafts.length >= 4) { fitCanvas(editor, drafts.map(s => s.id), 220, false); framed = true; }
    }, 400);
    return () => clearInterval(timer);
  }, [busy, room.editor]);
  useEffect(() => {
    const shortcut = (command: unknown) => {
      if (!gameVoiceLab && command === 'composer') { setPanel(null); input.current?.focus(); }
      if (command === 'escape') { setPanel(null); input.current?.blur(); }
    };
    function key(event: KeyboardEvent) {
      if (event.isComposing) return;
      // tldraw deliberately skips shortcuts in text inputs. Keep its native
      // focus state available while typing a prompt, without handling it twice.
      if (room.editor && event.target instanceof HTMLInputElement && event.target.closest('.ask-room') &&
          (event.metaKey || event.ctrlKey) && event.key === '.' && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) room.editor.updateInstanceState({ isFocusMode: !room.editor.getInstanceState().isFocusMode });
        return;
      }
      if (!gameVoiceLab && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') { event.preventDefault(); event.stopPropagation(); shortcut('composer'); }
      if (event.key === 'Escape') shortcut('escape');
    }
    const widgetKey = (event: Event) => {
      const command = (event as CustomEvent).detail;
      // Blurring an iframe alone can strand keyboard focus in its browsing context.
      if (command === 'escape') room.editor?.focus();
      shortcut(command);
    };
    window.addEventListener('keydown', key, true); window.addEventListener(WIDGET_SHORTCUT_EVENT, widgetKey);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener(WIDGET_SHORTCUT_EVENT, widgetKey); };
  }, [room.editor]);
  const placement = { roomId, actor: room.selfId, position, pageId: () => room.editor?.getCurrentPageId(), onAdded: (id: string) => { setPanel(null); if (room.editor) void focusResult(room.editor, [shapeIdForObject(id)], true, 0); } };
  const setViewOpen = useCallback((next: boolean) => setPanel(next ? 'view' : null), []);
  const toggle = (next: typeof panel) => setPanel(panel === next ? null : next);
  async function submitComposer(){await generate(prompt);}
  const cameraButton = <DockButton icon="camera" label={media.camera ? 'Turn camera off' : 'Turn camera on'} onClick={() => { if (compact) setPanel(null); void media.toggleCamera(); }} active={media.camera}/>;
  const screenButton = <DockButton icon="screen" label={media.screen ? 'Stop screen sharing' : 'Share screen'} onClick={() => { if (compact) setPanel(null); void media.toggleScreen(); }} active={media.screen}/>;
  const historyButton = <DockButton icon="history" label="Room memory" onClick={() => toggle('history')} active={panel === 'history'}/>;
  const noteButton = <DockButton icon="note" label="Planning and review" onClick={() => toggle('planning')} active={panel === 'planning'}/>;
  const settingsButton = <DockButton icon="settings" label="Room settings" onClick={() => toggle('settings')} active={panel === 'settings'}/>;
  return <div ref={roomRoot} className="present-room" data-theme={darkMode ? 'dark' : 'light'} data-focus-mode={focusMode || undefined} data-compact={compact || undefined} data-game-voice={gameVoiceLab || undefined}>
    {!viewer && <ActivityController editor={room.editor} roomId={roomId} selfId={room.selfId} name={name} connected={room.connected}/>}
    <FeatureRequestsContext.Provider value={{ roomId, drafts: featureDrafts, canSend: !accessGrant && !viewer, viewer }}>
    <ThreadAccess.Provider value={accessGrant || viewer ? null : {roomId, draft: citation => workspace({tab:'threads',citation})}}>
    <CanvasMediaProvider media={media}><Canvas compact={compact} focusMode={focusMode} sync={room.sync} viewChannel={room.viewChannel} roomId={roomId} selfId={room.selfId} onMount={room.setEditor} act={room.actWidget} onError={setToast}/></CanvasMediaProvider>
    </ThreadAccess.Provider>
    </FeatureRequestsContext.Provider>
    <header className="topbar overlay"><div className="brand"><img src="/orbit.svg" alt=""/><span>present</span></div><span className="top-divider"/><input className="room-title" aria-label="Room name" readOnly={viewer} defaultValue={room.room.title} key={`${roomId}-${room.room.title}`} onBlur={event => { const title = event.target.value.trim(); if (title && title !== room.room.title) attempt({ type: 'rename', title }); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/>
      {room.editor && <ViewControls local={!accessGrant} editor={room.editor} channel={room.viewChannel} roomId={roomId} selfId={room.selfId} connected={room.connected}
        open={panel === 'view'} setOpen={setViewOpen} notify={setToast}/>}
      <div className="room-status"><i className={room.connected ? 'online' : ''}/>{room.connected ? 'here, together' : 'connecting…'}</div><button type="button" className="invite" onClick={() => toggle('room')}><Icon name="plus" size={15}/>{!accessGrant || accessGrant.role === 'owner' ? 'Invite' : 'Room'}</button></header>
    {!viewer && <SceneControls roomId={roomId} editor={room.editor}/>}
    <People layout={layout} participants={room.participants} selfId={room.selfId} media={media} place={(id, name, kind) => attempt({ type: 'put', object: makeMediaObject(id, name, kind, room.selfId, position()) })}/><RoomAudio participants={media.participants}/>
    {!viewer && <div className="bottom-area overlay">

      {!gameVoiceLab && <>
      {(busy || lastGeneration) && <div className={`agent-progress${busy ? ' working' : ''}`} aria-live="polite"><span className="mini-orbit"/>{busy ? 'Making room for your idea…' : lastGeneration}{busy && <button type="button" onClick={() => generationController.current?.abort()}>Stop generation</button>}</div>}
      {!busy && providerProblem && <div className="agent-progress" role="status"><span>{providerProblem}</span><button type="button" onClick={() => setPanel('settings')}>Choose model</button></div>}
      {!busy && pendingGeneration && <div className="agent-progress request-recovery" role="status"><span>{pendingGeneration.outcome === 'running' ? 'The saved request is still running.' : pendingGeneration.outcome === 'interrupted' ? 'The earlier process ended. Inspect the room before starting a new continuation.' : 'An unfinished request is saved.'}</span><button type="button" disabled={!room.connected} onClick={() => void generate(pendingGeneration.prompt, 'recover')}>Recover result</button>{['failed', 'missing', 'interrupted'].includes(pendingGeneration.outcome) && <button type="button" disabled={!room.connected || !!providerProblem || !prompt.trim()} onClick={() => void generate(prompt, 'continue')}>Start a new continuation</button>}<button type="button" onClick={() => { forgetPendingGeneration(roomId, room.selfId); setPendingGeneration(null); }}>Dismiss</button></div>}
      </>}
      <nav className="dock" aria-label="Room controls">
        <DockButton icon="plus" label="Add to room" onClick={() => toggle('add')} active={panel === 'add'}/>
        {!compact && noteButton}
        <span className="dock-divider"/>
        <VoiceControl connected={room.connected} voiceConfig={capabilities.voice} editor={room.editor} open={panel === 'voice'} setOpen={open => setPanel(current => open ? 'voice' : current === 'voice' ? null : current)}
          provider={provider} generationOptions={generationOptions} contextSourceIds={contextSourceIds} canvasContext={canvasContext} roomId={roomId} selfId={room.selfId} position={position}
          callMic={media.mic} toggleCallMic={media.toggleMic} onVoiceActiveChange={setVoiceActive} onFeatureRequest={requestFeature}
          audioStreams={media.participants.filter(p => !p.isLocal).flatMap(p => [p.stream, p.screenStream].filter((s): s is MediaStream => Boolean(s)))}>
          {!gameVoiceLab && !compact && <>{cameraButton}{screenButton}<span className="dock-divider"/></>}
        </VoiceControl>
        {!compact && historyButton}
        {!compact && settingsButton}
        {compact && <button type="button" className="dock-button" data-action="more" aria-expanded={panel === 'more'}
          aria-label="More room controls" aria-controls={panel === 'more' ? 'room-tools' : undefined}
          onClick={() => toggle('more')}>
          <Icon name={panel === 'more' ? 'close' : media.screen ? 'screen' : media.camera ? 'camera' : 'more'} size={21}/>
          {(media.camera || media.screen) && <span className="device-on" aria-label={media.screen ? 'Sharing screen' : 'Camera on'}/>}
        </button>}
      </nav>
      {!gameVoiceLab && <AskPresent ref={input} prompt={prompt} setPrompt={setPrompt} selected={!!selected}
        busy={busy} panelOpen={panel !== null} closePanel={() => setPanel(null)}
        disabled={!prompt.trim() || busy || !room.connected || !!providerProblem || !!pendingGeneration}
        submit={submitComposer}/>}
    </div>
    }
    {viewer && <div className="viewer-banner">View only · You can explore the canvas and listen <button type="button" onClick={() => void media.connect()} disabled={media.status === 'connected'}>Join call</button></div>}
    <div className="canvas-navigation overlay"><button type="button" aria-label="Zoom out" onClick={() => setViewport({ ...viewport, zoom: Math.max(.2, viewport.zoom - .1) })}>−</button><span>{Math.round(viewport.zoom * 100)}%</span><button type="button" aria-label="Zoom in" onClick={() => setViewport({ ...viewport, zoom: Math.min(2.5, viewport.zoom + .1) })}>+</button><button type="button" aria-label="Fit everything" title="Fit everything" onClick={() => focus()}><Icon name="fit" size={16}/></button></div>
    <span className="canvas-hint">draw a thought · space to wander</span>
    {compact && panel === 'more' && <aside className="popover overlay room-tools" id="room-tools" aria-label="Room tools">
      {cameraButton}{screenButton}
      <DockButton icon="wave" label="Voice options" onClick={() => setPanel('voice')}/>
      {noteButton}{historyButton}{settingsButton}
    </aside>}
    {panel === 'planning' && <section className="popover overlay" aria-label="Planning and review" style={compact ? undefined : { left: 20, bottom: 145, transform: 'none', width: 'min(320px, calc(100vw - 40px))', maxHeight: 'calc(100vh - 225px)', overflowY: 'auto', padding: 18 }}><button type="button" aria-label="Close planning guide" onClick={() => setPanel(null)} style={{ float: 'right' }}>×</button><h3>Plan, then return to review</h3><p>Keep one outcome, a decision, and an action with an owner in the brief. Correct it together. Return to this same room to review progress.</p><p>You decide; invited editors can edit and viewers can read. The five-minute timer starts when you press Start. Agent work starts only when you ask.</p><button type="button" onClick={() => { openPlanningReview(); setPanel(null); }}>Open planning brief</button><label style={{ display: 'block', marginTop: 12 }}><input type="checkbox" checked={observePlanning} onChange={event => { if (event.target.checked) setObservePlanning(true); else { try { savePlanningReceipt(roomId, null); } catch { /* Still stop observation if storage becomes unavailable. */ } planningObserver.current = null; setPlanningReceipt(null); setObservePlanning(false); } }}/> Keep local review observations</label><small>Optional counts in this browser only. No text, names, recording or uploads. Turning this off clears the counts.</small>{observePlanning && planningReceipt && <output aria-label="Local review observations" style={{ display: 'block', marginTop: 10 }}>Joins {planningReceipt.joins} · returns/reloads {planningReceipt.returns} · briefs seen {planningReceipt.artifacts} · text corrections observed {planningReceipt.corrections} · actions marked Done {planningReceipt.reportedDone}</output>}<small style={{ display: 'block', marginTop: 8 }}>These are observed changes and reported progress, not proof of usefulness, completed work or retention.</small></section>}
    {panel === 'room' && <RoomPanel grant={accessGrant} roomId={roomId} close={() => setPanel(null)} onLeave={() => onAccessLeave?.()} onOpen={id => onRoomOpen ? onRoomOpen(id) : navigateToRoom(id)}/>}
    {panel === 'add' && <AddMenu workspace={accessGrant || viewer ? undefined : tab => void workspace({ tab })} initialLibrary={showLibrary} chooseClassic={accessGrant ? undefined : chooseClassic} featureRequest={requestFeature}
      plan={openPlanningReview} makeTogether={busy || !room.connected || !!providerProblem ? undefined : () => {
        setPanel(null);
        void generate('Create a beautiful shared interactive constellation where each participant can name a star, with connections between them.');
      }}
      openCodexApps={accessGrant ? undefined : () => setPanel('codex-apps')} openLinear={accessGrant ? undefined : () => setPanel('codex-linear')} manageApps={accessGrant ? undefined : () => setPanel('connections')} mcp={placement} buildApp={() => {
        setPanel(null);
        setPrompt(current => current || 'Build an interactive canvas widget that ');
        requestAnimationFrame(() => input.current?.focus());
      }} add={add} upload={files => { setPanel(null); void room.editor?.putExternalContent({ type: 'files', files, point: position() }).catch(error => setToast(error.message)); }} video={url => { try { attempt({ type: 'put', object: makeVideoObject(url, room.selfId, position()) }); setPanel(null); } catch (error) { setToast(error instanceof Error ? error.message : 'Use a valid video link.'); } }} work={() => addWork('')}/>}
    {panel === 'connections' && <ConnectionsPanel roomId={roomId} close={() => setPanel(null)} openLinear={() => setPanel('codex-linear')} openCodexApps={() => setPanel('codex-apps')}/>}
    {panel === 'workspace' && !accessGrant && !viewer && <CodexWorkspace key={JSON.stringify([workspaceStart.tab,workspaceStart.query,workspaceStart.result?.summary,workspaceStart.citation])} roomId={roomId} editor={room.editor} start={workspaceStart} drafts={featureDrafts} close={()=>setPanel(null)}/>}
    {panel === 'codex-apps' && !accessGrant && <CodexAppsPanel controller={codexAppTask} close={() => setPanel(null)} manage={() => setPanel('connections')}/>}
    {panel === 'codex-linear' && <CodexLinearPanel roomId={roomId} close={() => setPanel(null)} manage={() => setPanel('connections')}
      refreshing={!!linearTarget}
      onBoard={async result => {
        const toolInput = { account: result.account, items: result.items };
        if (!linearTarget) return addRoomApp(placement, ROOM_APPS, 'linear_board', toolInput);
        const editor = room.editor, shape = editor?.getShape(shapeIdForObject(linearTarget));
        if (!editor || editor.getIsReadonly() || shape?.type !== 'present-widget') throw Error('Reopen the issue board to refresh it.');
        const ref = mcpAppSchema.parse(shape.props.data);
        if (ref.serverProfile !== ROOM_APPS || ref.toolName !== 'linear_board' || ref.toolInput.account !== result.account)
          throw Error('The board or workspace changed. Open it again before sharing.');
        editor.markHistoryStoppingPoint('Refresh Linear issues');
        editor.updateShape({ id: shape.id, type: shape.type, props: { data: { ...shape.props.data, toolInput } } });
        setPanel(null);
      }}
      onAdd={(title, text) => addContextSource(title, text, true)}/>}
    {panel === 'versions' && !accessGrant && <VersionHistory roomId={roomId} editor={room.editor} connected={room.connected} close={() => setPanel('settings')}/>}
    {panel === 'room-library' && !accessGrant && <RoomLibraryPanel currentRoomId={roomId} close={() => setPanel('settings')}/>}
    {panel === 'settings' && <Settings openTranscript={viewer ? undefined : () => setPanel('voice')} openView={() => setViewOpen(true)} layout={layout} setLayout={setLayout} manageApps={accessGrant ? undefined : () => setPanel('connections')} openVersions={() => setPanel('versions')} openLibrary={accessGrant ? undefined : () => setPanel('room-library')} connected={room.connected} editor={room.editor} onError={setToast} name={name} setName={setName} provider={provider} setProvider={setProvider} generationOptions={generationOptions} setGenerationOptions={setGenerationOptions} webmcp={webmcp} capabilities={capabilities} room={room.room} hosted={!!accessGrant} close={() => setPanel(null)}/>}
    {panel === 'history' && <RoomMemory roomId={accessGrant?undefined:roomId} openSource={prefillSource} editor={room.editor} events={room.room.events} documents={room.room.objects} selected={contextSourceIds}
      onAddSource={viewer ? undefined : addContextSource} onToggleSource={toggleContextSource}/>}
    {(toast || media.error || room.error) ? <div className="toast overlay" role="status">{toast || media.error || room.error}</div>
      : media.status === 'disconnected' && showCallNotice && <div className="toast overlay call-notice">
        <span role="status">Room call disconnected.{!viewer && voiceActive && ' PRESENT voice is still on.'}</span>
        <button type="button" title="Rejoin with the call mic and camera off" onClick={() => void media.connect()}>Rejoin call</button>
        <button type="button" aria-label="Dismiss call notice" onClick={() => setShowCallNotice(false)}><Icon name="close" size={16}/></button>
      </div>}
  </div>;
}
export function DockButton({ icon, label, onClick, active }: { icon: IconName; label: string; onClick: () => void; active?: boolean }) {
  return <button type="button" data-action={icon} className={`dock-button${active ? ' active' : ''}`} aria-label={label} aria-pressed={Boolean(active)} title={label} onClick={onClick}><Icon name={icon}/></button>;
}
