import { openBlankPage, selectedRecords } from './voice-page';
import { Box, type Editor, type TLShapeId } from 'tldraw';
import type { CanvasContextProvider } from '../../shared/canvas-commands';
import { controlNativeCanvas } from './native-controls';
import { focusResult, setVoiceView } from './focus';
import { editCanvasSelection } from './voice-batch';
import { rememberEdit, rememberServerEdit, undoAssistantEdit } from './assistant-history';
import { editCanvasObject } from './voice-edit';
import { drawCanvasCallouts } from './voice-callouts';
import { readTimer, timerStatus } from '../../shared/timer';
import { readViewportPins, type ViewChannel } from '../view/viewport';

export function createCanvasContext(editor: Editor | null, channel?: ViewChannel): CanvasContextProvider {
  const pinFor = (id: TLShapeId) => channel?.pins.get().find(pin => pin.id === id);
  return {
    selection: () => editor ? selectedRecords(editor) : null,
    openPage: () => openBlankPage(editor),
    timers: () => editor?.getCurrentPageShapes().flatMap(s => {
      if (s.type !== 'present-widget' || s.props.kind !== 'timer' || (editor.isShapeHidden(s) && !pinFor(s.id))) return [];
      const { durationMs, endsAt } = readTimer(s.props.data);
      return [{ id: s.id, title: s.props.title, selected: editor.getSelectedShapeIds().includes(s.id), durationMs, endsAt }];
    }) ?? [],
    setView: command => setVoiceView(editor, command),
    control: input => controlNativeCanvas(editor, input),
    editObject: input => rememberEdit(editor, () => editCanvasObject(editor, input)),
    editSelection: (input, selection) => rememberEdit(editor, () => editCanvasSelection(editor, input, selection)),
    undoEdit: () => undoAssistantEdit(editor),
    rememberServerEdit: (pageId, changes) => rememberServerEdit(editor, pageId, changes),
    annotate: input => rememberEdit(editor, () => drawCanvasCallouts(editor, input)),
    reveal(ids) {
      if (editor?.getContainer().querySelector('[data-testid="live-desk"]')) return;
      const targets = ids.map(id => (id.startsWith('shape:') ? id : `shape:${id}`) as TLShapeId).filter(id => !pinFor(id));
      if (editor && targets.length) void focusResult(editor, targets);
    },
    read(includeIds = []) {
      if (!editor) return null;
      const viewport = editor.getViewportPageBounds();
      const capturedAt = Date.now();
      const selected = new Set(editor.getSelectedShapeIds());
      const requested = new Set(includeIds.map(id => id.startsWith('shape:') ? id : `shape:${id}`));
      const shapes = editor.getCurrentPageShapesSorted().flatMap(shape => {
        const bounds = editor.getShapePageBounds(shape);
        const pin = pinFor(shape.id);
        if (!bounds || !selected.has(shape.id) && !requested.has(shape.id) && (pin ? pin.mode === 'hidden' :
          bounds.maxX < viewport.x || bounds.x > viewport.maxX || bounds.maxY < viewport.y || bounds.y > viewport.maxY)) return [];
        const text = editor.getShapeUtil(shape).getText(shape)?.slice(0, 2000);
        return [{ id: shape.id, type: shape.type, x: shape.x, y: shape.y,
          bounds: { x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h },
          ...(text ? { text } : {}), ...(shape.type === 'present-widget' ? { title: shape.props.title } : {}),
          ...(shape.type === 'present-widget' && shape.props.kind === 'timer' ? { timer: timerStatus(readTimer(shape.props.data), capturedAt) } : {}) }];
      }).sort((a, b) => Number(selected.has(b.id) || requested.has(b.id)) - Number(selected.has(a.id) || requested.has(a.id))).slice(0, 120);
      return { pageId: editor.getCurrentPageId(), selectedIds: [...selected],
        viewport: { x: viewport.x, y: viewport.y, w: viewport.w, h: viewport.h, z: editor.getZoomLevel() },
        shapes, capturedAt, viewportPins: readViewportPins(channel) };
    },
    async capture(scope, targetId, includeIds = []) {
      if (!editor) return null;
      const pageShapes = editor.getCurrentPageShapesSorted().filter(shape => !editor.isShapeHidden(shape));
      const target = targetId ? pageShapes.find(shape => shape.id === targetId) : undefined;
      if (targetId && !target) return null;
      const pageBounds = scope === 'page' && !target ? pageShapes.flatMap(shape => { const box = editor.getShapePageBounds(shape); return box ? [box] : []; }) : [];
      const requiredBounds = includeIds.map(id => editor.getShapePageBounds(id as TLShapeId));
      if (includeIds.some(id => !pageShapes.some(shape => shape.id === id)) || requiredBounds.some(box => !box)) return null;
      const bounds = requiredBounds.length ? Box.Common(requiredBounds.filter(box => box !== undefined)).expandBy(20) : target ? editor.getShapePageBounds(target) : scope === 'page' ? (pageBounds.length ? Box.Common(pageBounds) : null) : scope === 'selection' ? editor.getSelectionPageBounds() : editor.getViewportPageBounds();
      if (!bounds) return null;
      const candidates = target && !includeIds.length ? [target] : scope === 'selection' && !includeIds.length ? editor.getSelectedShapes() : pageShapes.filter(shape => {
        const box = editor.getShapePageBounds(shape);
        return box && box.maxX >= bounds.x && box.x <= bounds.maxX && box.maxY >= bounds.y && box.y <= bounds.maxY;
      });
      const native = candidates.filter(shape => shape.type !== 'present-widget' || shape.props.kind === 'timer');
      if (!native.length || includeIds.some(id => pageShapes.find(shape => shape.id === id)?.meta.presentCallout && !native.some(shape => shape.id === id))) return null;
      try {
        const image = await editor.toImageDataUrl(native, { format: 'jpeg', quality: 0.8, bounds, padding: 0, pixelRatio: 1,
          scale: Math.min(1, 1200 / Math.max(bounds.w, bounds.h)), background: true });
        const omittedWidgetIds = candidates.filter(shape => shape.type === 'present-widget' && shape.props.kind !== 'timer').map(shape => shape.id);
        return { dataUrl: image.url, scope, capturedAt: Date.now(), omittedWidgetIds,
          caption: `Canvas ${scope} still. ${omittedWidgetIds.length ? 'Some widgets do not export to this raster; use structured context for their state.' : 'All scoped shapes included.'}` };
      } catch { return null; }
    },
  };
}
