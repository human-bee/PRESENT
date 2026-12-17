import type { CanvasSelection } from '../../shared/canvas-commands';
import type { Destination } from '../../shared/feature-request';
import type { ThreadRef } from '../../shared/thread-feed';

export type SavedRequest = {
  id: string;
  boardId: string;
  text: string;
  title?: string;
  held?: boolean;
  attachmentId?: string;
  needsCapture?: boolean;
  destination?: Destination;
};
export type DraftContext = {
  draft?: SavedRequest;
  thread?: Partial<ThreadRef> & { threadId: string };
  ambiguous?: boolean;
  remembered?: boolean;
  matchedBody?: string;
};
export type DraftService = {
  resolve: (selection: CanvasSelection | null | undefined, query?: string, supplied?: string) => DraftContext;
  current: (draft: SavedRequest) => boolean;
  attach?: (draft: SavedRequest, shapeId: string) => Promise<SavedRequest>;
  screenshot?: (draft: SavedRequest) => string | undefined;
  edit: (draft: SavedRequest, text: string) => boolean;
  record: (draft: SavedRequest, destination: Destination, submissionId?: string) => boolean;
};

export function editRequestByCommand(
  service: DraftService,
  selection: CanvasSelection | null | undefined,
  edit: { replace: boolean; value: string; requestId?: string; query?: string },
) {
  const { draft, remembered } = service.resolve(selection, edit.query, edit.requestId);
  if (!draft || (!selection?.request && !remembered && !edit.requestId && !edit.query))
    throw Error('Select one saved feature request card or open its saved row first. Nothing changed.');
  if (!edit.value.trim()) throw Error('Which detail should I save?');
  const text = edit.replace ? edit.value : draft.text.trimEnd() + '\n\n' + edit.value;
  if (!edit.replace && draft.text.trimEnd().endsWith(edit.value))
    return {
      status: 'saved',
      requestId: draft.id,
      sent: false,
      message: 'That detail is already in the saved draft. Nothing sent.',
    };
  if (!service.edit(draft, text))
    throw Error('The saved draft changed or is locked. Reopen the latest draft and try again. Nothing sent.');
  return {
    status: 'saved',
    requestId: draft.id,
    sent: false,
    message: 'Updated the same saved request on its card and board. Nothing sent.',
  };
}
