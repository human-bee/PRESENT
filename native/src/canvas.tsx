import { classicShapeUtils } from './tldraw/classic-shapes';
import { fitCanvas, focusResult } from './tldraw/focus';
import { type TLShapeId } from 'tldraw';
import { RenderReceipts } from './tldraw/render-receipts';
import { BreakPointProvider, DefaultMenuPanel, DefaultToolbar, NoteShapeUtil, Tldraw, type Editor } from 'tldraw';
import type { RemoteTLStoreWithStatus } from '@tldraw/sync';
import { getAssetUrls } from '@tldraw/assets/selfHosted';
import { useState, useEffect } from 'react';
import { RoomSelectionOverlay, SelectionResize } from './tldraw/selection-resize';
import { NativeControls, type CanvasUiMode } from './tldraw/native-controls';
import type { Operation } from '../shared/room';
import { PresentWidgetShapeUtil, WidgetRuntimeProvider } from './tldraw/PresentWidgetShapeUtil';
import { CanvasToolbar, CanvasMenu, ToolStyles } from './tldraw/canvas-chrome';
import { ToolRail } from './tldraw/tool-rail';
import type { ViewChannel } from './view/viewport';
import { ViewportPins } from './view/viewport-pins';
import { PinContext, RoomContextMenu } from './view/pin-menu';
import 'tldraw/tldraw.css';
import './tldraw/canvas.css';

export type Viewport = { x: number; y: number; zoom: number };
const shapeUtils = [NoteShapeUtil.configure({ resizeMode: 'scale' }), PresentWidgetShapeUtil, ...classicShapeUtils];
const overlayUtils = [RoomSelectionOverlay];
const drawingComponents = {
  ContextMenu: RoomContextMenu,
  Toolbar: () => <ToolStyles><DefaultToolbar/></ToolStyles>,
};
// Switch just the controls on rotation or split-view resize. Remounting the
// editor to change its initial breakpoint would lose selection and camera.
const compactComponents = {
  ContextMenu: RoomContextMenu,
  MenuPanel: () => <BreakPointProvider forceMobile><DefaultMenuPanel/></BreakPointProvider>,
  Toolbar: () => <BreakPointProvider forceMobile><DefaultToolbar/></BreakPointProvider>,
  NavigationPanel: null,
};
const playbookComponents = { Toolbar: CanvasToolbar, MenuPanel: CanvasMenu, StylePanel: null, NavigationPanel: null };
const assetUrls = getAssetUrls({ baseUrl: '/tldraw-assets' });

export function Canvas({ playbook, compact, focusMode, sync, roomId, selfId, onMount, act, onError, viewChannel }: {
  viewChannel?: ViewChannel;
  playbook?: boolean; compact?: boolean; focusMode?: boolean; sync: RemoteTLStoreWithStatus; roomId: string; selfId: string;
  onMount: (editor: Editor) => void; act: (op: Operation, requestId?: string) => Promise<unknown>;
  onError: (message: string) => void;
}) {
  const [mode, setMode] = useState<CanvasUiMode>(() => {
    try { const saved = localStorage.getItem('present:canvas-ui'); return saved === 'hidden' ? 'hidden' : 'full'; } catch { return 'full'; }
  });
  useEffect(() => { try { localStorage.setItem('present:canvas-ui', mode); } catch { /* Session-only in restricted browsers. */ } }, [mode]);
  const controls = playbook ? playbookComponents : compact ? compactComponents : drawingComponents;
  return <main data-canvas-ui={mode} className="native-canvas" aria-label="Shared infinite canvas">
    <WidgetRuntimeProvider roomId={roomId} selfId={selfId} act={act} onError={onError}>
      <PinContext.Provider value={viewChannel}>
      <Tldraw colorScheme="system" store={sync} shapeUtils={shapeUtils} overlayUtils={overlayUtils} assetUrls={assetUrls} components={controls} getShapeVisibility={viewChannel?.getShapeVisibility} hideUi={mode !== 'full' && !focusMode} onMount={editor => {
        editor.user.updateUserPreferences({ isSnapMode: true });
        editor.updateInstanceState({ isGridMode: false });
        onMount(editor);
        const focus = new URLSearchParams(window.location.search).get('focus');
        // Frame deep links immediately. Animated camera motion blocks taps on embedded apps.
        if (focus && /^[\w-]{1,100}$/.test(focus)) {
          const target = `shape:${focus}` as TLShapeId;
          // The initial camera belongs to the first page, even for links into other pages.
          const pageId = editor.getAncestorPageId(target);
          if (pageId && pageId !== editor.getCurrentPageId()) editor.setCurrentPage(pageId);
          void focusResult(editor, [target], true, 0);
        } else fitCanvas(editor, [], 0, false);
        if (import.meta.env.DEV || import.meta.env.MODE === 'benchmark') (window as Window & { __presentEditor?: Editor }).__presentEditor = editor;
      }} licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY}>
        {import.meta.env.DEV && <RenderReceipts/>}
        <NativeControls mode={mode} setMode={setMode}/>
        <SelectionResize/>
        {viewChannel && <ViewportPins channel={viewChannel}/>}
        {mode === 'compact' && <ToolRail/>}
      </Tldraw>
      </PinContext.Provider>
    </WidgetRuntimeProvider>
    <fieldset className="canvas-ui-toggle overlay" style={{ padding: 0, border: 0, minWidth: 0, margin: 0 }} aria-label="Canvas controls visibility">
      <button type="button" className="canvas-tools-button" aria-label={mode === 'hidden' ? 'Show drawing tools' : 'Hide drawing tools'} aria-pressed={mode !== 'hidden'} title={mode === 'hidden' ? 'Show drawing tools' : 'Hide drawing tools'} onClick={() => setMode(mode === 'hidden' ? 'full' : 'hidden')}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m16 3 5 5-12 12-6 1 1-6L16 3Z"/><path d="m13 6 5 5M4 15l5 5"/></svg>
      </button>
    </fieldset>
  </main>;
}
