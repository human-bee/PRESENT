import { selectedWidgetHint } from '../threads/thread-intent';
import type { CanvasContextProvider, CanvasSelection } from '../../shared/canvas-commands';

export function inspectSelection(provider?: CanvasContextProvider): CanvasSelection | null {
  const selected = provider?.selection?.();
  if (selected === null || selected?.objects) return selected;
  const view = provider?.read(selected?.selectedIds);
  if (!view) return selected ?? null;
  const { pageId, selectedIds } = selected ?? view;
  return { pageId, selectedIds, objects: view.pageId === pageId ?
    view.shapes.filter(s => selectedIds.includes(s.id)).slice(0, 8).map(({ id, type, text, title }) => ({ id, type, text, title })) : [] };
}

export function selectionResult(snapshot: CanvasSelection | null) {
  if (!snapshot) throw Error('I couldn’t access this editor’s selection. Try again when the canvas is connected.');
  const { pageId, selectedIds, objects = [] } = snapshot;
  const missing = selectedIds.filter(id => !objects.some(s => s.id === id));
  const message = !selectedIds.length ? 'Nothing was selected when you asked.' : !objects.length ?
    'The selection was recorded, but the selected objects could not be read.' :
    objects.map(s => [s.thread ? 'Codex thread widget' : s.type, s.text || s.url || s.title || s.id].join(' · ')).join('\n').slice(0, 420);
  return { status: 'selection_read', contentTrust: 'untrusted-canvas-data', pageId, selectedIds, objects, missing, message, selectedWidget: selectedWidgetHint(snapshot) };
}
