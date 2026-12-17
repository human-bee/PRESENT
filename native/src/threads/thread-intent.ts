import { viewRequest } from '../../shared/thread-actions';
import type { CanvasSelection } from '../../shared/canvas-commands';
import type { RoomCall } from '../../shared/voice-canvas';
import type { WidgetCommand, WidgetRequest } from './thread-commands';
export function selectedThread(selection?: CanvasSelection | null) {
  // A partial snapshot (for example the first eight of many shapes) cannot
  // establish that there's just one thread among the selected objects.
  if (!selection?.objects || selection.objects.length < selection.selectedIds.length) return;
  const threads = selection.objects.filter((o) => o.thread && selection.selectedIds.includes(o.id));
  return threads?.length === 1 ? threads[0] : undefined;
}

// Passive model context describes the capability, never the conversation.
export function selectedWidgetHint(selection?: CanvasSelection | null) {
  const widget = selectedThread(selection);
  if (!widget?.thread) return;
  return (
    'Codex thread widget on ' +
    (widget.thread.host === 'macbook' ? 'MacBook' : 'Mac Mini') +
    '. This live selection supersedes previous answers. For each question, including “summarize this turn”, delegate look with threadCommand read again and use the new result.'
  );
}

// A selected widget carries a route to the private viewer. Shape
// labels, links and feedback receipts are never substitutes for this reference.
export function threadSelectionIssue(snapshot?: CanvasSelection | null) {
  if (!snapshot) return 'The editor did not supply a selection. Wait for the canvas to reconnect.';
  if (!snapshot.selectedIds.length) return 'Nothing was selected when you asked. Select a Codex thread widget.';
  const selected = snapshot.objects?.filter((o) => snapshot.selectedIds.includes(o.id)) ?? [];
  if (selected.filter((o) => o.thread).length > 1)
    return 'Multiple Codex thread widgets were selected. Choose one thread to read.';
  if (selected.length !== snapshot.selectedIds.length)
    return 'Some selected objects were unavailable. Wait for the canvas to finish loading.';
  if (!selectedThread(snapshot))
    return 'The selection does not contain a Codex thread widget. Select the conversation itself.';
}

// The model chooses the operation. Only the captured selection supplies the widget.
export function viewerRequest(args: RoomCall, selection?: CanvasSelection | null): WidgetRequest {
  const widget = selectedThread(selection);
  if (!widget?.thread) throw Error(threadSelectionIssue(selection) ?? 'No selected Codex thread.');
  const target = widget.thread;
  if (
    (args.threadId && args.threadId !== target.threadId) ||
    (args.host && args.host !== target.host) ||
    (args.target && args.target !== widget.id && 'shape:' + args.target !== widget.id)
  )
    throw Error('The proposed destination differs from the selected thread.');
  const action = args.threadCommand;
  let command: WidgetCommand;
  switch (action) {
    case 'inspect':
    case 'settings':
    case 'held':
    case 'queueList':
      command = { action };
      break;
    case 'configure':
      if (!args.settings || !Object.keys(args.settings).length) throw Error('Choose a setting to change.');
      command = { action, options: args.settings };
      break;
    case 'editHeldAt':
    case 'removeHeldAt':
      if (!args.index || (action === 'editHeldAt' && !args.text))
        throw Error('Specify the held draft number and new text for an edit.');
      command =
        action === 'removeHeldAt' ? { action, index: args.index } : { action, index: args.index, text: args.text! };
      break;
    case 'spread':
    case 'gather':
      command = { action, index: args.index, turnId: args.threadTurnId };
      break;
    case 'link':
    case 'unlink': {
      const prompts =
        selection!.objects?.filter(
          (o) => selection!.selectedIds.includes(o.id) && ['text', 'note', 'geo'].includes(o.type),
        ) ?? [];
      if (prompts.length !== 1) throw Error('Select the widget and one prompt to link this turn.');
      command = { action, promptId: prompts[0].id, turnId: args.threadTurnId };
      break;
    }
    default:
      command = viewRequest.parse({
        action,
        ...(args.query && { query: args.query }),
        ...(args.index && { index: args.index }),
        ...(args.threadTurnId && { turnId: args.threadTurnId }),
        ...(args.offset !== undefined && { offset: args.offset }),
      });
  }
  return { id: widget.id, target, command };
}
