import { z } from 'zod';

// Keep the capacity of the former 24-claim stage and 20-claim desk together.
export const MAX_DEBATE_CLAIMS = 44;

const id = z.string().min(1).max(100);
const score = z.number().int().min(0).max(100);
export const debateRelationSchema = z.enum(['support', 'challenge', 'question']);
export const debateRelationLabels = {
  support: 'Supports',
  challenge: 'Challenges',
  question: 'Questions',
};
export const debateContributionSchema = z.object({
  id,
  claimId: id,
  claimVersion: z.number().int().min(1),
  claimText: z.string().max(1500),
  relation: debateRelationSchema,
  text: z.string().min(1).max(1200),
  actor: id,
  at: z.number(),
  withdrawn: z.boolean(),
});
export const debateDeskImportSchema = z.object({
  objectId: id,
  title: z.string().max(200),
  state: z.record(z.string(), z.json()),
});
export type DebateDeskImport = z.infer<typeof debateDeskImportSchema>;

const savedClaim = z.object({
  id,
  text: z.string().trim().min(1).max(1200),
  side: z.enum(['Affirmative', 'Negative']).default('Affirmative'),
  quotedEvidence: z.string().max(2000).optional(),
  sourceURLs: z.array(z.string()).max(5).optional(),
  status: z.enum(['pending', 'verified', 'disputed']).optional(),
  createdBy: id.optional(),
  verifiedBy: id.nullable().optional(),
  verifiedAt: z.number().nullable().optional(),
});
const savedContribution = z.object({
  id,
  text: z.string().min(1).max(1200),
  createdBy: id.optional(),
  links: z
    .array(z.object({ claimId: id, claimText: z.string().max(1200), relation: debateRelationSchema }))
    .max(5)
    .optional(),
});

export function readDebateDesk(state: DebateDeskImport['state']) {
  const claims = Object.entries(state).flatMap(([key, value]) => {
    if (!key.startsWith('claim:')) return [];
    const parsed = savedClaim.safeParse(value);
    return parsed.success && key === `claim:${parsed.data.id}` ? [parsed.data] : [];
  });
  const contributions = Object.entries(state).flatMap(([key, value]) => {
    if (!key.startsWith('contribution:')) return [];
    const parsed = savedContribution.safeParse(value);
    return parsed.success && key === `contribution:${parsed.data.id}` ? [parsed.data] : [];
  });
  return {
    claims,
    contributions,
    scores: [
      score.safeParse(state['score:affirmative']).data,
      score.safeParse(state['score:negative']).data,
    ] as const,
  };
}
