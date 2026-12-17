import { z } from 'zod';
import { threadOptions, threadText } from '../../shared/thread-controls';
import type { WorkspaceReply } from '../../shared/codex-workspace';
import { turnRef, type ThreadRef } from '../../shared/thread-feed';
import {
  privateViewActions,
  viewAction,
  viewRequest,
  type ViewRequest,
  type CanvasThreadAction,
} from '../../shared/thread-actions';

const adjust = threadOptions.extend({ access: z.enum(['read-only', 'workspace-write']).optional() });
export type WidgetCommand =
  | ViewRequest
  | CanvasThreadAction
  | { action: 'editHeld' | 'removeHeld'; queuedId: string; text?: string; revision: number }
  | { action: 'editHeldAt' | 'removeHeldAt'; index: number; text?: string }
  | { action: 'inspect' | 'queueList' | 'held' | 'settings' }
  | { action: 'configure'; options: z.infer<typeof adjust> }
  | { action: 'queue' | 'hold' | 'send' | 'steer'; text: string; expectedTurnId?: string | null; queuedId?: string };
export type WidgetRequest = { id: string; target?: ThreadRef; command: WidgetCommand };
type Endpoint = {
  revision?:string;
  host?: ThreadRef['host'];
  threadId: string;
  page: string;
  run: (
    command: WidgetCommand,
  ) => Promise<{ status: WorkspaceReply['status'] | 'held'; message: string } & Record<string, unknown>>;
};
const active = new Map<string, Endpoint>();
// A local invalidation key only. No messages, titles or IDs are sent with a refresh hint.
export function widgetRevision(id:string){return active.get(id)?.revision;}
export function connectWidget(id: string, endpoint: Endpoint) {
  active.set(id, endpoint);
  return () => {
    if (active.get(id) === endpoint) active.delete(id);
  };
}
export const agentSchema = z
  .object({
    shapeId: z.string().regex(/^shape:[\w-]+$/),
    action: z.enum([
      ...privateViewActions,
      'spread',
      'gather',
      'link',
      'unlink',
      'editHeld',
      'removeHeld',
      'inspect',
      'queueList',
      'held',
      'settings',
      'configure',
      'hold',
      'queue',
      'send',
      'steer',
    ]),
    host: turnRef.shape.host.optional(),
    turnId: turnRef.shape.turnId.optional(),
    query: viewRequest.shape.query,
    offset: viewRequest.shape.offset,
    index: viewRequest.shape.index,
    promptId: z
      .string()
      .regex(/^shape:[\w-]+$/)
      .optional(),
    assetId: z
      .string()
      .regex(/^[0-9a-f]{24}$/)
      .optional(),
    revision: z.number().int().nonnegative().optional(),
    threadId: z.uuid().optional(),
    expectedTurnId: turnRef.shape.turnId.nullable().optional(),
    queuedId: z.uuid().optional(),
    text: threadText.optional(),
    options: adjust.optional(),
    approved: z.boolean().optional(),
  })
  .strict();
export function controlWidget(raw: unknown, page?: string) {
  const c = agentSchema.parse(raw);
  const widget = active.get(c.shapeId);
  if (!widget || widget.page !== page) throw Error('Open the private thread widget on this page first.');
  if ((c.host && c.host !== widget.host) || (c.threadId && widget.threadId !== c.threadId))
    throw Error('The destination changed. Inspect the widget again.');
  const action = c.action;
  if (viewAction.safeParse(action).success) {
    return widget.run(
      viewRequest.parse({ action, query: c.query, turnId: c.turnId, offset: c.offset, index: c.index }),
    );
  }
  if (action === 'inspect' || action === 'settings' || action === 'queueList' || action === 'held')
    return widget.run({ action });
  if (c.threadId !== widget.threadId) throw Error('Use the exact ID from Inspect.');
  if (widget.host && widget.host !== c.host) throw Error('Use the exact host from Inspect.');
  if (action === 'editHeld' || action === 'removeHeld') {
    if (!c.approved || !c.queuedId || c.revision === undefined || (action === 'editHeld' && !c.text))
      throw Error('Confirm the exact held draft and include its latest revision.');
    return widget.run({ action, revision: c.revision, queuedId: c.queuedId, text: c.text });
  }
  if (action === 'spread' || action === 'gather' || action === 'link' || action === 'unlink') {
    if (!c.approved) throw Error('Confirm the requested canvas change.');
    if ((action === 'link' || action === 'unlink') && (!c.turnId || !c.promptId))
      throw Error('Include both the exact turn and prompt ID.');
    return widget.run({ action, turnId: c.turnId, assetId: c.assetId, promptId: c.promptId, index: c.index });
  }
  if (action === 'configure') {
    if (!c.options || !c.approved) throw Error('Confirm the requested settings change.');
    return widget.run({ action, options: c.options });
  }
  if (!c.text) throw Error('Include the exact follow-up text.');
  if (action !== 'hold' && (!c.approved || c.expectedTurnId === undefined || (action === 'steer' && !c.expectedTurnId)))
    throw Error('Confirm sending and include the current turn ID.');
  if (action === 'hold' && c.queuedId) throw Error('Edit held drafts in the review panel.');
  return widget.run({ action, text: c.text, expectedTurnId: c.expectedTurnId, queuedId: c.queuedId });
}

export class ViewerNotReady extends Error {}
export async function runWidget(req: WidgetRequest, page?: string) {
  const widget = active.get(req.id);
  if(!widget)throw new ViewerNotReady('Select the live Codex widget on this page.');
  if(widget.page!==page)throw Error('The widget page changed. Select its current page.');
  if (req.target && (req.target.threadId !== widget.threadId || req.target.host !== widget.host))
    throw Error('That widget changed host or thread. Inspect the destination again.');
  return widget.run(req.command);
}
