import { z } from 'zod';
import { turnRef } from './thread-feed';

// These operations stay inside the owner's private viewer. The shared board,
// saved controls, local holds and outbound messages have separate write gates.
export const privateViewActions = [
  'read',
  'search',
  'jump',
  'nextMatch',
  'previousMatch',
  'older',
  'newer',
  'first',
  'latest',
  'loadEarlier',
  'scrollUp',
  'scrollDown',
  'tools',
  'collapseTools',
  'attachments',
  'refresh',
  'close',
] as const;
export const viewAction = z.enum(privateViewActions);
export const viewRequest = z
  .object({
    action: viewAction,
    query: z.string().trim().min(1).max(200).optional(),
    turnId: turnRef.shape.turnId.optional(),
    offset: z.number().int().min(0).max(4_000_000).optional(),
    index: z.number().int().min(1).max(100000).optional(),
  })
  .strict();
export type ViewRequest = z.infer<typeof viewRequest>;
export type CanvasThreadAction = {
  action: 'spread' | 'gather' | 'link' | 'unlink';
  turnId?: string;
  assetId?: string;
  promptId?: string;
  index?: number;
};
