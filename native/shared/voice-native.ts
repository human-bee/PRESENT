import { z } from 'zod';
import type { viewportCorners } from './native-controls';

export const voiceColor = z.enum([
  'black',
  'grey',
  'light-violet',
  'violet',
  'blue',
  'light-blue',
  'yellow',
  'orange',
  'green',
  'light-green',
  'light-red',
  'red',
  'white',
]);
export const canvasReference = z.string().trim().min(1).max(160);
export const objectPlacement = z.union([
  z.object({ side: z.enum(['above', 'below', 'left', 'right']), reference: canvasReference }).strict(),
  z.object({ corner: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']) }).strict(),
  z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
  z.object({ deltaX: z.number().finite(), deltaY: z.number().finite() }).strict(),
]);

export const voiceViewCommand = z.enum(['focus_on', 'focus_off', 'fit_canvas', 'zoom_selection']);
export type VoiceViewCommand = z.infer<typeof voiceViewCommand>;

const batchEdge = z.enum(['left', 'right', 'top', 'bottom']);
export const batchEditSchema = z
  .object({
    alignEdge: batchEdge.optional(),
    spacing: z.enum(['vertical', 'horizontal']).optional(),
    color: voiceColor.optional(),
    scale: z.number().min(0.1).max(8).optional(),
    deltaX: z.number().finite().optional(),
    deltaY: z.number().finite().optional(),
    expectedCount: z.number().int().positive().optional(),
    order: z.literal('oldest-first').optional(),
    draftScope: z.enum(['selected', 'board']).optional(),
  })
  .strict();
export type BatchEdit = z.infer<typeof batchEditSchema>;

export const edgeAlignment = z
  .object({
    edge: batchEdge,
    reference: canvasReference,
  })
  .strict();

export function edgePosition(
  box: { x: number; y: number; w: number; h: number },
  edge: z.infer<typeof edgeAlignment>['edge'],
) {
  switch (edge) {
    case 'left':
      return box.x;
    case 'right':
      return box.x + box.w;
    case 'top':
      return box.y;
    case 'bottom':
      return box.y + box.h;
  }
}

export const voiceEditSchema = z
  .object({
    target: canvasReference.optional(),
    targetType: z.enum(['text', 'arrow', 'timer', 'custom']).optional(),
    objectPlacement: objectPlacement.optional(),
    alignment: edgeAlignment.optional(),
    scale: z.number().min(0.1).max(8).optional(),
    color: voiceColor.optional(),
    labelColor: voiceColor.optional(),
    text: z.string().max(3000).optional(),
  })
  .strict();
export type VoiceEdit = z.infer<typeof voiceEditSchema>;

export function isColorOnlyEdit(edit?: VoiceEdit) {
  return (
    !!edit?.color &&
    !edit.objectPlacement &&
    !edit.alignment &&
    edit.scale === undefined &&
    edit.text === undefined &&
    !edit.labelColor
  );
}

export const calloutSchema = z
  .object({
    kind: z.enum(['label', 'arrow', 'box']),
    target: canvasReference.optional(),
    text: z.string().trim().min(1).max(200).optional(),
    color: voiceColor.optional(),
  })
  .strict();
export const calloutsSchema = z.array(calloutSchema).min(1).max(6);
export type CanvasCallout = z.infer<typeof calloutSchema>;
