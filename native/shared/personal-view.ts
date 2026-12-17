import { z } from 'zod';
import { viewportCorners } from './native-controls';

const shape = z.string().regex(/^shape:[\w-]{1,120}$/);
const fraction = z.number().min(0).max(1);
const pin = z.union([
  z.object({ id: shape, corner: z.enum(viewportCorners) }),
  z.object({ id: shape, corner: z.literal('free'), x: fraction, y: fraction }),
]);
export const pinLayoutSchema = z.object({
  pins: z.array(pin).max(8),
  sizes: z.record(shape, z.number().int().min(64).max(720)).refine(value => Object.keys(value).length <= 100),
  modes: z.record(shape, z.enum(['full', 'mini', 'hidden'])).refine(value => Object.keys(value).length <= 100),
});
const camera = z.object({
  page: z.string().regex(/^page:[\w-]{1,120}$/), focus: z.boolean(),
  x: z.number().finite(), y: z.number().finite(), z: z.number().positive().max(1000),
  w: z.number().positive().max(100000), h: z.number().positive().max(100000),
});
export const personalViewSchema = z.object({ layout: pinLayoutSchema, camera });
export type PersonalView = z.infer<typeof personalViewSchema>;
const profile = z.object({ key: z.union([z.uuid(), z.literal('account')]) });
export const viewRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('offer'), key: z.uuid(), view: personalViewSchema }),
  z.object({ action: z.literal('enable'), key: z.literal('account'), view: personalViewSchema }),
  z.object({ action: z.literal('join'), code: z.string().regex(/^\d{8}$/) }),
  profile.extend({ action: z.literal('load') }),
  profile.extend({ action: z.literal('save'), layout: pinLayoutSchema.optional(), camera: camera.optional(), revision: z.number().int().nonnegative() }),
  profile.extend({ action: z.enum(['claim', 'watch', 'release']), listener: z.uuid() }),
]);
export type ViewRequest = z.infer<typeof viewRequest>;
export type ViewReply = {
  key?: string; code?: string; view?: PersonalView; revision?: number; conflict?: boolean;
  listener?: 'granted' | 'waiting' | 'stop' | 'released';
};
