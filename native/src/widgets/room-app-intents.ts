import { getIndexAbove, type Editor } from 'tldraw';
import { mcpAppSchema } from '../../shared/mcp-app';
import { findings, roomAction, ROOM_APPS, roomActions } from '../../shared/room-apps';
import { objectToShape, shapeIdForObject } from '../../shared/tldraw-adapter';
import { makeVideoObject } from '../../shared/video-reference';
import { createCapability } from './packs';
import { fitCanvas } from '../tldraw/focus';
import { findOpenPosition } from '../tldraw/placement';

export const APP_INTENT = 'present:room-app-intent';

// Apply only the authenticated response to a named tool of this exact bundled view.
// Links and remote MCP markup cannot submit a composer request or authorize a change.
export function handleRoomAppIntent(
  editor: Editor,
  actor: string,
  id: string,
  name: string,
  result: unknown,
) {
  if (!['embed_video', 'review_linear', 'add_research'].includes(name)) return;
  const shape = editor.getShape(shapeIdForObject(id));
  if (editor.getIsReadonly() || shape?.type !== 'present-widget')
    throw Error('This widget is no longer editable.');
  const ref = mcpAppSchema.parse(shape.props.data);
  if (ref.serverProfile !== ROOM_APPS || !roomAction(ref.toolName, name))
    throw Error('This tool is unavailable.');
  if (name === 'review_linear') {
    const input = roomActions.review_linear.input.parse(result);
    const detail =
      input.action === 'lookup'
        ? { refresh: id }
        : {
            draft:
              'Use Linear to ' +
              input.action +
              ' issue ' +
              (input.issue || '') +
              ' in ' +
              String(ref.toolInput.account) +
              '. ' +
              (input.text || ''),
          };
    window.dispatchEvent(new CustomEvent(APP_INTENT, { detail }));
    return;
  }
  const bounds = editor.getShapePageBounds(shape);
  const origin = { x: (bounds?.maxX ?? 0) + 32, y: bounds?.y ?? 0 };
  const widget =
    name === 'embed_video'
      ? makeVideoObject(roomActions.embed_video.input.parse(result).url, actor, origin)
      : createCapability('document', actor, origin);
  if (name === 'add_research') {
    const report = findings.parse(ref.state?.latest);
    widget.title = report.query.slice(0, 100);
    widget.data.state = {
      markdown: [report.query, report.answer, ...report.sources.map((link) => link.title + ' · ' + link.url)]
        .join('\n\n')
        .slice(0, 6000),
    };
  }
  const occupied = editor.getCurrentPageShapes().flatMap((item) => editor.getShapePageBounds(item) ?? []);
  Object.assign(widget, findOpenPosition(widget, occupied));
  const copy = objectToShape(widget, {
    parentId: editor.getCurrentPageId(),
    index: getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index),
  });
  editor.markHistoryStoppingPoint('Place app result');
  editor.createShape(copy);
  fitCanvas(editor, [copy.id], 0);
}
