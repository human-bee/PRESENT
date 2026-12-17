import { createShapeId, toRichText, type Editor } from 'tldraw';
import type { WorkspaceReply } from '../shared/codex-workspace';
export { type StartWorkspace } from './workspace-intent';
import { findOpenPosition } from './tldraw/placement';
import { fitCanvas } from './tldraw/focus';

export async function workspacePost(roomId: string, command: object): Promise<WorkspaceReply> {
  try {
    const r = await fetch('/api/codex-workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, ...command }),
      signal: AbortSignal.timeout(60000),
    });
    if (r.status===413) return {status:'unavailable',message:'Screenshot exceeds the upload limit. Attach a smaller PNG or JPEG.'};
    if (r.status === 403 || r.status === 401){
      const denial=await r.json().catch(()=>null);
      if(denial?.status==='unauthorized'&&typeof denial.message==='string')return {status:'unauthorized',message:denial.message};
      return { status: 'unauthorized', message: 'Private room access expired or was denied. Reopen the room from the owner account.' };
    }
    const result = await r.json();
    if (r.ok && result.status && result.message) return result;
    return { status: 'unverifiable', message: 'Could not verify the response. No automatic retry.' };
  } catch {
    return { status: 'disconnected', message: 'The server is unreachable. Reconnect and check history before retrying.' };
  }
}
function linkedText(text: string) {
  const rich = toRichText(text);
  for (const line of rich.content as { content?: { type: string; text?: string }[] }[]) {
    if (!line.content) continue;
    line.content = line.content.flatMap((node) =>
      !node.text
        ? [node]
        : String(node.text)
            .split(/(https?:\/\/[^\s<>()]+)/g)
            .filter(Boolean)
            .map((part) =>
              /^https?:\/\//.test(part)
                ? {
                    type: 'text',
                    text: part,
                    marks: [{ type: 'link', attrs: { href: part, target: '_blank', rel: 'noopener noreferrer' } }],
                  }
                : { type: 'text', text: part },
            ),
    );
  }
  return rich;
}
export async function addToCanvas(editor: Editor | null, text: string, source: string, image?: string) {
  if (!editor || editor.getIsReadonly()) throw Error('Open an editable canvas first.');
  const page = editor.getCurrentPageId(),
    bounds = editor.getViewportPageBounds();
  const occupied = editor.getCurrentPageShapes().flatMap((s) => editor.getShapePageBounds(s) ?? []);
  let id = createShapeId();
  const x = bounds.center.x - 260,
    y = bounds.center.y - 150;
  if (image) {
    const data = await (await fetch(image)).blob();
    if (page !== editor.getCurrentPageId()) throw Error('The page changed. Nothing was added.');
    const previous = new Set(editor.getCurrentPageShapeIds());
    const file = new File([data], 'codex.' + data.type.split('/')[1], { type: data.type });
    await editor.putExternalContent({ type: 'files', files: [file], point: bounds.center });
    const created = editor
      .getCurrentPageShapes()
      .filter((s) => !previous.has(s.id) && s.type === 'image' && s.props.assetId);
    if (created.length !== 1 || page !== editor.getCurrentPageId())
      throw Error('Image import could not be verified. Check the page before retrying.');
    id = created[0].id;
    editor.updateShape({ id, type: 'image', meta: { provenance: source } });
  } else {
    if (!text.trim() || text.length > 45000) throw Error('Select an excerpt of up to 45,000 characters.');
    const body = text + (source ? '\n\n' + source : '');
    editor.createShape({
      id,
      type: 'text',
      parentId: page,
      x,
      y,
      props: { richText: linkedText(body), autoSize: false, w: 520, color: 'black' },
      meta: { provenance: source },
    });
    const shape = editor.getShape(id);
    if (shape?.type !== 'text' || editor.getShapeUtil(shape).getText(shape)?.trim() !== body.trim()) {
      if (shape) editor.deleteShape(id);
      throw Error('Text could not be verified on this page.');
    }
  }
  const box = editor.getShapePageBounds(id);
  if (!box || editor.getShape(id)?.meta.provenance !== source)
    throw Error('Check the imported object. Its source could not be verified.');
  const point = findOpenPosition({ x, y, w: box.w, h: box.h }, occupied, 20);
  editor.updateShape({ id, type: image ? 'image' : 'text', ...point });
  editor.select(id);
  fitCanvas(editor, [id], 0, false);
  return id;
}
export const webText = (r: WorkspaceReply) =>
  [r.summary, ...(r.sources ?? []).map((src) => '[' + src.id + '] ' + src.title + '\n' + src.url)].join('\n\n');
