import { z } from 'zod';

export const studioModels = {
  'gpt-image-2.5-flare': 'GPT Image 2.5 Flare',
  'gpt-image-2.5-sunburst': 'GPT Image 2.5 Sunburst',
  'gpt-image-2': 'GPT Image 2',
  'gpt-image-1.5': 'GPT Image 1.5',
  'gemini-3.1-flash-image': 'Nano Banana 2',
  'grok-imagine-image-2.0': 'Grok Imagine 2',
  'fal-ai/flux-2/flash': 'FLUX.2 Flash',
} as const;
export type StudioModel = keyof typeof studioModels;
export const studioModel = z.enum(Object.keys(studioModels) as [StudioModel, ...StudioModel[]]);
export const frameSizes = ['1:1', '16:9', '9:16', '4:5', '3:4'] as const;
export const studioRequest = z
  .object({
    roomId: z.string().regex(/^[a-f0-9]{24,64}$/),
    requestId: z.uuid(),
    id: z.string().min(1).max(100),
    prompt: z.string().trim().min(1).max(2400),
    model: studioModel,
    ratio: z.enum(frameSizes),
    quality: z.enum(['low', 'medium', 'high']),
    resolution: z.enum(['1K', '2K', '4K']),
    style: z.string().max(80),
    reference: z.string().min(1).max(100).optional(),
    grounding: z.boolean(),
  })
  .strict();
export const studioImage = z.object({
  src: z.string().regex(/^\/api\/assets\/[a-f0-9]{64}\.(png|jpg|webp)$/),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  mime: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  prompt: z.string().max(2400),
  model: studioModel,
  at: z.number(),
});
export type StudioRequest = z.infer<typeof studioRequest>;
export type StudioImage = z.infer<typeof studioImage>;
export function sizesFor(model: StudioModel): string[] {
  if (model === 'gemini-3.1-flash-image') return ['1K', '2K', '4K'];
  if (model === 'grok-imagine-image-2.0') return ['1K', '2K'];
  return ['1K'];
}
export function supportsReference(model: StudioModel) {
  return model.startsWith('gpt-image-') || model === 'gemini-3.1-flash-image';
}
