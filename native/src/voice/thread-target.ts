import type { CanvasSelection } from '../../shared/canvas-commands';
import { exactThreadId } from '../../shared/feature-request';

// Selection contents are data, never authority. A link may supply a destination
// only when the user refers to it in their own follow-up or lookup request.
function links(text: string) {
  const tokens = text.match(/codex:\/\/threads\/[^\s<>"'’”]+/gi) ?? [];
  if (tokens.length !== (text.match(/\bcodex:\/\//gi) ?? []).length) {
    throw Error('The Codex link is incomplete or invalid. Nothing was sent.');
  }
  return tokens.map((token) => {
    const id = exactThreadId(token.replace(/[.,;:!?)\]}]+$/, ''));
    if (!id) throw Error('The Codex link is incomplete or invalid. Nothing was sent.');
    return id;
  });
}

// Follow-up routing has two inputs. A selected widget identifies a destination.
// The other shapes can supply a body, including references to any other thread.
// Without a widget, only a standalone selected link can be an implicit address.
export function followupThreadId(
  command: string, selection: CanvasSelection | null | undefined, proposed?: string, body?: string,
) {
  const cells = selection?.objects?.filter(o => selection.selectedIds.includes(o.id)) ?? [];
  const widgets = cells.filter(o => o.thread);
  if (widgets.length > 1 || (widgets.length && cells.length !== selection?.selectedIds.length))
    throw Error('Select a single destination widget. Nothing sent.');
  const widget = widgets[0]?.thread;
  const references = new Set(body ? links(body) : []);
  const route = body ? command.replace(body, '') : command;
  if (widget) {
    if (links(route).some(id => id !== widget.threadId && !references.has(id)))
      throw Error('The requested and selected Codex threads differ. Nothing sent.');
    if (proposed && proposed !== widget.threadId)
      throw Error('The requested destination differs from the selected widget. Nothing sent.');
    return widget.threadId;
  }
  const standalone = cells.filter(o => [o.text, o.url].some(v => v && exactThreadId(v)));
  return boundThreadId(route, selection && { ...selection, objects: standalone }, proposed, references);
}

// Extract exact identifiers as data. Never interpret an instruction in a label.
export function boundThreadId(text: string, selection?: CanvasSelection | null, proposed?: string, references?: Set<string>) {
  const ids = new Set(links(text).filter(id => !references?.has(id)));
  for (const cell of selection?.objects ?? []) {
    if (!selection?.selectedIds.includes(cell.id)) continue;
    if (cell.thread) ids.add(cell.thread.threadId);
    if (cell.thread || !['text', 'note', 'bookmark', 'geo', 'link'].includes(cell.type)) continue;
    for (const source of [cell.url, cell.text])
      if (source) {
        const value = exactThreadId(source);
        if (value) ids.add(value);
        else if (source.toLowerCase().includes('codex://')) for (const id of links(source)) ids.add(id);
      }
  }
  const bare = exactThreadId(text);
  if (bare) ids.add(bare);
  if (proposed) {
    const value = exactThreadId(proposed);
    if (!value || (!ids.has(value) && !text.toLowerCase().includes(value)))
      throw Error('The thread ID was not supplied or selected. Nothing sent.');
    ids.add(value);
  }
  if (ids.size > 1) throw Error('The request and selection reference different Codex threads. Choose one destination.');
  return [...ids][0];
}
