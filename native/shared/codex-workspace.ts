import { type ThreadControls, queueChange, revision, threadText, turnId } from './thread-controls';
import { turnRef, type FeedPage } from './thread-feed';
import { z } from 'zod';
import { codexHost, featureImageSchema } from './feature-request';

const base = z.object({ roomId: z.string().regex(/^[0-9a-f]{24,64}$/) });
const connected = base.extend({ host: codexHost });
const page = z.string().min(1).max(4096).optional();
export const workspaceCommand = z.discriminatedUnion('action', [
  base.extend({ action: z.literal('projects'), host: codexHost.optional() }).strict(),
  base
    .extend({
      action: z.literal('start'),
      host: codexHost.optional(),
      requestId: z.uuid(),
      projectId: z.string().trim().min(1).max(128).nullable().optional(),
      projectName: z.string().trim().min(1).max(100).optional(),
      title: z.string().trim().min(1).max(100).optional(),
    })
    .strict(),
  connected.extend({ action: z.literal('move'), threadId: z.uuid(), to: codexHost }).strict(),
  connected.extend({ action: z.literal('controls'), threadId: z.uuid(), revision, change: queueChange }).strict(),
  base.extend({ action: z.literal('target'), threadId: z.uuid(), host: codexHost.optional() }).strict(),
  connected
    .extend({
      action: z.literal('queueReceipt'),
      threadId: z.uuid(),
      requestId: z.uuid(),
      submissionId: z.string().min(1).max(200),
      text: threadText,
      image: featureImageSchema.optional(),
    })
    .strict(),
  connected.extend({ action: z.literal('queueList'), threadId: z.uuid() }).strict(),
  connected.extend({ action: z.literal('watch'), threadId: z.uuid() }).strict(),
  connected.extend({ action: z.literal('turns'), threadId: z.uuid(), cursor: page }).strict(),
  connected.extend({ action: z.literal('turn'), threadId: z.uuid(), turnId: turnRef.shape.turnId }).strict(),
  connected
    .extend({
      action: z.literal('list'),
      root: z.number().int().min(0).max(1).default(0),
      query: z.string().trim().max(200).default(''),
      cursor: page,
    })
    .strict(),
  base.extend({ action: z.literal('open'), threadId: z.uuid(), host: codexHost.optional(), cursor: page }).strict(),
  connected
    .extend({ action: z.literal('file'), root: z.number().int().min(0).max(1), path: z.string().max(450) })
    .strict(),
  connected
    .extend({
      action: z.literal('continue'),
      threadId: z.uuid(),
      model: z.string().min(1).max(150).optional(),
      cwd: z.string().min(1).max(1024),
      requestId: z.uuid(),
      approved: z.literal(true),
      text: threadText,
      dispatch: z
        .discriminatedUnion('mode', [
          z
            .object({
              mode: z.literal('send'),
              voice: z.literal(true).optional(),
              revision,
              queuedId: z.uuid().optional(),
              latest: turnId.nullable(),
            })
            .strict(),
          z
            .object({
              mode: z.literal('queue'),
              image: featureImageSchema.optional(),
              revision,
              queuedId: z.uuid().optional(),
              latest: turnId.nullable(),
            })
            .strict(),
          z.object({ mode: z.literal('steer'), revision, queuedId: z.uuid().optional(), latest: turnId }).strict(),
        ])
        .optional(),
    })
    .strict()
    .refine((c) => c.dispatch?.mode === 'queue' || !!c.model),
  base.extend({ action: z.literal('research'), query: z.string().trim().min(3).max(500) }).strict(),
]);
export type WorkspaceCommand = z.infer<typeof workspaceCommand>;
export type ThreadEntry = {
  id: string;
  title: string;
  host: 'mini' | 'macbook';
  cwd: string;
  model?: string;
  busy: boolean;
  projectId?: string | null;
  projectName?: string;
  effort?: string;
};
export type WorkspaceAsset = { kind: 'image' | 'link' | 'file' | 'reference'; title: string; value?: string };
export type HistoryMessage = {
  id: string;
  turn: string;
  role: 'user' | 'assistant' | 'asset' | 'forwarded';
  text: string;
  assets: WorkspaceAsset[];
};
export type WorkspaceReply = {
  projects?: { id: string; name: string }[];
  defaultHost?: ThreadEntry['host'];
  page?: FeedPage;
  controls?: ThreadControls;
  revision?: number;
  // Effective send settings on the private target read. No queue or message data.
  sendOptions?: ThreadControls['options'];
  // Set only when the server can rule out a submitted user message.
  notSubmitted?: true;
  submissionId?: string;
  screenshotAttached?: boolean;
  deliveryReceipt?: {
    source?: 'history' | 'event';
    host: ThreadEntry['host'];
    threadId: string;
    requestId: string;
    turnId: string;
  };
  remoteQueue?: { id: string; text: string; screenshotAttached?: boolean }[];
  checkedAt?: number;
  update?: 'history' | 'event';
  status:
    | 'queued'
    | 'saved'
    | 'verified'
    | 'connected'
    | 'no_match'
    | 'unauthorized'
    | 'disconnected'
    | 'unverifiable'
    | 'busy'
    | 'delivered'
    | 'accepted'
    | 'unavailable'
    | 'sourced';
  message: string;
  roots?: string[];
  rows?: ThreadEntry[];
  thread?: ThreadEntry;
  history?: HistoryMessage[];
  cursor?: string;
  turnId?: string;
  files?: string[];
  file?: WorkspaceAsset;
  summary?: string;
  sources?: { title: string; url: string; id: string }[];
};

// The owner can browse project documentation and exported media. Paths supplied
// by a thread are untrusted references, never authority to read arbitrary files.
export function workspacePath(path: string) {
  return (
    /^(?:README\.md|(?:docs|exports|public|artifacts)\/(?:[\w -]+\/){0,6}[\w -][\w .-]*\.(?:txt|md|png|jpe?g|webp))$/i.test(
      path,
    ) &&
    !/(?:^|[./_ -])(?:env|private|credential[s]?|secret[s]?|password[s]?|tokens?|auth|key[s]?)(?:[./_ -]|$)/i.test(path)
  );
}
export function workspaceFolder(path: string) {
  return (
    !path || (/^(?:docs|exports|public|artifacts)(?:\/[\w -]+){0,6}$/.test(path) && workspacePath(path + '/index.md'))
  );
}
