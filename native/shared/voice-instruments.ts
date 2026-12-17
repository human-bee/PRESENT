import { z } from 'zod';
import { crossingSchema } from './activity-records';
import { pageIdSchema } from './room';

// One small vocabulary shared by the Live schema, browser and server. Participant
// identity, room and page scope never come from model-authored fields.
export const pollCommands = ['status', 'edit', 'vote', 'retract', 'close', 'reopen'] as const;
export const debateCommands = [
  'status',
  'topic',
  'claim',
  'correct',
  'side_score',
  'claim_score',
  'dispute',
  'accept',
  'withdraw',
  'reopen',
  'source',
  'crossing',
] as const;
export const pollChoices = z.array(z.string().trim().min(1).max(64)).min(2).max(6);
const claim = z.union([z.number().int().positive(), z.string().trim().min(1).max(1500)]);
const debateFields = {
  side: z.string().trim().min(1).max(60).optional().describe('Debate side name, usually For or Against.'),
  score: z.number().int().min(0).max(100).optional(),
  claim: claim
    .optional()
    .describe('Existing claim by ID, one-based number in debate order, or unique original phrase.'),
  crossing: crossingSchema
    .partial()
    .strict()
    .optional()
    .describe('Change only the stated travel times in minutes.'),
  url: z
    .string()
    .trim()
    .max(2048)
    .optional()
    .describe('Only for source. Supply the cited URL and exact quote in text.'),
};
export const liveInstrumentFields = {
  pollCommand: z
    .enum(pollCommands)
    .optional()
    .describe('Vote or change vote using text=option. Edit uses text=new question and/or options.'),
  options: pollChoices.optional(),
  debateCommand: z
    .enum(debateCommands)
    .optional()
    .describe('For topic, claim or correct supply the new wording in text.'),
  ...debateFields,
};
const control = z.object({
  pageId: pageIdSchema,
  id: z
    .string()
    .regex(/^(?:shape:)?[\w-]{1,100}$/)
    .optional(),
});
export const pollControl = control
  .extend({
    command: z.enum(pollCommands),
    text: z.string().trim().min(1).max(180).optional(),
    options: pollChoices.optional(),
  })
  .strict();
export const debateControl = control
  .extend({
    command: z.enum(debateCommands),
    text: z.string().trim().min(1).max(2000).optional(),
    ...debateFields,
  })
  .strict();
