import { z } from 'zod';
import { commandTraceSchema, formatTrace, requestRef, sessionScopeSchema, type CommandTrace } from './dogfood';
import { calloutsSchema, canvasReference } from './voice-native';

export const FEATURE_REQUEST_LIMIT = 3000;
export const featureRequestDraftSchema = z
  .object({
    text: z.string().trim().min(1).max(FEATURE_REQUEST_LIMIT),
  })
  .strict();

export type FeatureRequestReceipt = { status: 'draft_opened' | 'existing_draft_preserved'; sent: false };

export function formatFeatureRequest(text: string, roomLink?: string, info?: { sessionId: string; requestId: string; trace?: CommandTrace }) {
  const request = featureRequestDraftSchema.parse({ text }).text;
  const context = info ? ['PRESENT session ID ' + info.sessionId, 'Request ID ' + info.requestId,
    ...(info.trace ? [formatTrace(info.trace)] : [])].join('\n') : '';
  return `PRESENT RoomOS feature request\n\n${request}${context ? `\n\n${context}` : ''}${roomLink ? `\n\nRoom link\n${roomLink}` : ''}`;
}

export function codexDraftLink(prompt: string, workspace?: string) {
  const path = workspace?.trim();
  const params = new URLSearchParams({ prompt });
  if (path && /^(?:\/|[a-z]:[\\/])/i.test(path)) params.set('path', path);
  return `codex://new?${params}`;
}

export const featureRequestMode = z.enum(['send', 'save', 'queue', 'show', 'batch', 'discard', 'list', 'report', 'retest', 'search', 'verify']);
const threadLink = /^codex:\/\/threads\/([0-9a-f-]{36})\/?$/i;
export function exactThreadId(input = '') {
  const value = input.trim();
  const id = (threadLink.exec(value)?.[1] ?? value).toLowerCase();
  return z.uuid().safeParse(id).success ? id : undefined;
}
export const featureRoute = z.union([z.literal('new'), z.uuid(), z.string().regex(threadLink)]);
export const codexHost = z.enum(['mini', 'macbook']);
export type CodexHost = z.infer<typeof codexHost>;
export const exactThread = z.object({ threadId: z.uuid(), host: codexHost }).strict();
const titleSchema = z.string().trim().min(1).max(100);
export function requestTitle(text: string) {
  return text.trim().split(/[\r\n]/, 1)[0].replace(/^#+\s*/, '').slice(0, 100) || 'Feature request';
}
export function matchesRequest(query: string, ...fields: (string | undefined)[]) {
  const term = query.trim().toLowerCase();
  return !term || fields.some(field => field?.toLowerCase().includes(term));
}
export const featureImageSchema = z.string().max(1_500_000).regex(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/);
export const featureRequestInputSchema = z.object({
  // Report and submission are distinct operations.
  mode: featureRequestMode.or(z.literal('send_report')),
  title: titleSchema.optional(),
  query: z.string().trim().max(200).optional(),
  offset: z.number().int().min(0).optional(),
  background: z.boolean().optional(),
  route: featureRoute.optional(),
  routes: z.array(featureRoute).min(1).max(12).optional(),
  text: featureRequestDraftSchema.shape.text.optional(),
  requests: z.array(featureRequestDraftSchema.shape.text).min(1).max(12).optional(),
  image: z.boolean().optional(),
  scope: z.enum(['viewport', 'selection', 'page']).default('viewport'),
  target: canvasReference.optional(),
  placement: z.literal('below').optional(),
  useDraft: z.boolean().optional(),
  callouts: calloutsSchema.optional(),
}).strict();
export type FeatureRequestInput = z.infer<typeof featureRequestInputSchema>;
export const sendFeatureRequestSchema = sessionScopeSchema.extend({
  trace: commandTraceSchema.optional(),
  live: z.boolean().optional(),
  requestId: z.uuid(),
  title: titleSchema.optional(),
  followUpTo: requestRef.optional(),
  directThread: exactThread.extend({ authorized: z.literal(true) }).strict().optional(),
  text: featureRequestDraftSchema.shape.text,
  image: featureImageSchema.optional(),
  includeRoom: z.boolean().optional(),
}).strict().refine(input => !(input.directThread && input.followUpTo)).refine(input => !input.trace || (input.trace.sessionId === input.sessionId && !!input.image));
export const destinationSchema = z.union([
  requestRef.extend({ threadId: z.string().min(1), title: titleSchema, host: codexHost.optional() }),
  exactThread.extend({ title: titleSchema }),
]);
export type Destination = z.infer<typeof destinationSchema>;
export const deliverySchema = z.object({
  status: z.enum(['queued', 'failed']), destination: destinationSchema, error: z.string().optional(),
});
export const codexFeatureReceiptSchema = z.object({
  status: z.literal('submitted'), threadId: z.string().min(1), turnId: z.string().min(1), screenshotAttached: z.boolean(),
  destination: destinationSchema.optional(),
});
export type CodexFeatureReceipt = z.infer<typeof codexFeatureReceiptSchema>;
export function codexThreadLink(threadId: string) {
  return 'codex://threads/' + encodeURIComponent(threadId);
}
export const threadCheckSchema = z.object({
  status: z.enum(['verified', 'not_found', 'unavailable', 'mismatch']),
  message: z.string(), threadId: z.string().optional(), turnId: z.string().optional(),
  name: z.string().optional(), host: codexHost.optional(), checkedAt: z.number(),
});
export type ThreadCheck = z.infer<typeof threadCheckSchema>;
export const historyRowSchema = requestRef.extend({
  text: z.string(), title: z.string(), submittedAt: z.number(),
  status: z.enum(['submitted', 'queued', 'failed']), destination: destinationSchema.optional(),
  receipt: codexFeatureReceiptSchema.optional(), error: z.string().optional(),
});
export type HistoryRow = z.infer<typeof historyRowSchema>;

