import { z } from 'zod';
import { turnRef } from './thread-feed';

export const threadOptions = z
  .object({
    model: z.string().min(1).max(150).optional(),
    effort: z.string().min(1).max(32).optional(),
    speed: z.string().min(1).max(48).optional(),
    access: z.enum(['read-only', 'workspace-write']).default('read-only'),
  })
  .strict();
export type ThreadOptions = z.infer<typeof threadOptions>;
export type ThreadControls = {
  revision: number;
  initialModel?: string;
  options: ThreadOptions;
  models: { id: string; label: string; efforts: string[]; speeds: { id: string; name: string }[] }[];
  queue: { id: string; text: string; createdAt: number }[];
};
export const threadText = z.string().trim().min(1).max(8000);
export const revision = z.number().int().nonnegative();
export const queueChange = z.discriminatedUnion('op', [
  z.object({ op: z.literal('queue'), id: z.uuid(), text: threadText }).strict(),
  z.object({ op: z.literal('remove'), id: z.uuid() }).strict(),
  z.object({ op: z.literal('settings'), options: threadOptions }).strict(),
]);
export const turnId = turnRef.shape.turnId;
export function turnOpen(turn?: { status?: string }) {
  return turn?.status === 'inProgress' || turn?.status === 'unconfirmed';
}
