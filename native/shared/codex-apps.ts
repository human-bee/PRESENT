import { z } from 'zod';
import { codexLinearConnectionSchema } from './codex-linear';

export const codexAppIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,150}$/);
const appName = z.string().trim().min(1).max(150);
export const appRequestSchema = z.object({ app: appName, prompt: z.string().trim().min(1).max(3000) }).strict();
export const codexAppRunSchema = appRequestSchema.extend({
  roomId: codexLinearConnectionSchema.shape.roomId,
  accountRef: codexLinearConnectionSchema.shape.accountRef.optional(),
}).strict();
export const codexAppApprovalSchema = z.object({
  roomId: codexLinearConnectionSchema.shape.roomId,
  approvalId: z.uuid(),
}).strict();

export type CodexApp = { id: string; name: string };
export type AppRequest = z.infer<typeof appRequestSchema>;
export type AppRequestReceipt = { status: 'app_request_started'; app: string; resultLocation: 'connected_apps' };
export type AppAccount = { accountRef: string; label: string };
export type AppApproval = { approvalId: string; action: string; tool: string; parameters: Record<string, unknown>; account?: string };
export type CodexAppResult =
  | { status: 'choose_account'; app: CodexApp; accounts: AppAccount[] }
  | { status: 'review'; app: CodexApp; summary: string; approval: AppApproval }
  | { status: 'complete'; app: CodexApp; summary: string; model?: string };

export function findCodexApp(apps: CodexApp[], ref: string): CodexApp | undefined {
  const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const name = key(ref);
  const matches = apps.filter(app => app.id === ref || key(app.name) === name);
  return matches.length === 1 ? matches[0] : undefined;
}

/** The explicit composer form leaves ordinary canvas prompts on their existing path. */
