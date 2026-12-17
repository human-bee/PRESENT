import { type WidgetRequest } from './threads/thread-commands';
import type { CitationRequest } from './threads/thread-source';
import type { WorkspaceCommand, WorkspaceReply } from '../shared/codex-workspace';
export type StartWorkspace = {
  tab: 'threads' | 'web';
  query?: string;
  share?: boolean;
  result?: WorkspaceReply;
  widget?: boolean;
  command?: WidgetRequest;
  citation?: CitationRequest;
  lifecycle?:
    | Omit<Extract<WorkspaceCommand, { action: 'start' }>, 'roomId' | 'requestId'>
    | (Omit<Extract<WorkspaceCommand, { action: 'move' }>, 'roomId'> & { selectedId?: string });
};
