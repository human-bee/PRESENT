import { PageRecordType, type Editor } from 'tldraw';
import { threadWidgetName, threadRef } from '../../shared/thread-feed';
import type { CanvasSelection } from '../../shared/canvas-commands';

// Read selected records directly. Offscreen, zero-size and obscured shapes are
// still selected, and should never depend on the viewport or its shape limit.
export function selectedRecords(editor: Editor): CanvasSelection {
  const selectedIds = [...editor.getSelectedShapeIds()];
  const objects = selectedIds.slice(0, 8).flatMap<NonNullable<CanvasSelection['objects']>[number]>(id => {
    const shape = editor.getShape(id);
    if (!shape) return [];
    if (shape.type === 'custom' && shape.props.name === threadWidgetName) {
      const ref = threadRef.safeParse(shape.props.state);
      return [{ id, type: shape.type, ...(ref.success && { thread: ref.data }) }];
    }
    let text = '';
    try { text = editor.getShapeUtil(shape).getText(shape) ?? ''; } catch { /* Some custom shapes have no text utility. */ }
    const url = 'url' in shape.props && typeof shape.props.url === 'string' ? shape.props.url : '';
    return [{ id, type: shape.type, ...(text && { text: text.slice(0, 2000), truncated: text.length > 2000 }),
      ...(url && { url: url.slice(0, 2000) }), ...(shape.type === 'present-widget' && { title: shape.props.title }) }];
  });
  return { pageId: editor.getCurrentPageId(), selectedIds, objects };
}

export function openBlankPage(editor: Editor | null) {
  if (!editor) throw Error('The canvas is unavailable.');
  if (editor.getIsReadonly()) throw Error('You need edit access to add a page.');
  const pages = editor.getPages(), previousPageId = editor.getCurrentPageId();
  if (pages.length >= editor.options.maxPages) throw Error('The canvas has reached its page limit.');
  let number = pages.length + 1;
  while (pages.some(page => page.name === 'Page ' + number)) number++;
  const id = PageRecordType.createId(), name = 'Page ' + number;
  editor.markHistoryStoppingPoint('New page by voice');
  editor.run(() => {
    editor.createPage({ id, name });
    if (editor.getPage(id)) editor.setCurrentPage(id);
  });
  if (!editor.getPage(id)) throw Error('The editor did not create a new page.');
  if (editor.getCurrentPageId() !== id || editor.getPages().length !== pages.length + 1 ||
      !editor.getPage(previousPageId) || editor.getCurrentPageShapeIds().size) {
    throw Error('The page was created but I could not verify an empty active page. Check the page menu before continuing.');
  }
  return { status: 'page_created', pageId: id, previousPageId, name, blank: true,
    message: 'Opened ' + name + ' on this canvas.' };
}
