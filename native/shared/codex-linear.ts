import { z } from 'zod';

const roomId = z.string().regex(/^[a-f0-9]{24,64}$/);
const accountRef = z.string().regex(/^[a-f0-9]{64}$/);
export const codexLinearConnectionSchema = z.object({ roomId, accountRef }).strict();
export const codexLinearSavedSchema = codexLinearConnectionSchema
  .extend({
    label: z.string().min(1).max(100),
  })
  .strict();
export const linearLookupSchema = z
  .object({
    query: z.string().trim().min(1).max(160),
  })
  .strict();
export const codexLinearRequestSchema = linearLookupSchema.extend({ roomId }).strict();

export type CodexLinearConnection = z.infer<typeof codexLinearSavedSchema>;
export type CodexLinearAccount = { accountRef: string; label: string };
export type LinearIssue = { id: string; title: string; status?: string; url?: string };
export type CodexLinearResult = { account: string; items: LinearIssue[] };
