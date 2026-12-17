import { z } from 'zod';
import { codexHost } from './feature-request';
export const threadWidgetName = 'CodexThread';
export const threadRef = z.object({ host: codexHost, threadId: z.uuid() }).strict();
export const turnRef = threadRef.extend({
  turnId: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[\w:-]+$/),
});
export type ThreadRef = z.infer<typeof threadRef>;
export type TurnRef = z.infer<typeof turnRef>;
export const threadAssetName = 'CodexAttachment';
export type ThreadAsset = {
  id: string;
  kind: 'image' | 'link' | 'file';
  title: string;
  href?: string;
  preview?: string;
  document?: string;
  path?: string;
};
export type TurnItem = {
  id: string;
  kind: 'user' | 'reply' | 'progress' | 'tool' | 'unavailable';
  text: string;
  assets?: ThreadAsset[];
  clientId?: string;
  via?: 'codex';
  result?: string;
  status?: string;
};
export type VisibleTurn = { id: string; items: TurnItem[]; status?: string; startedAt?: number };
export type FeedPage = { turns: VisibleTurn[]; cursor?: string };
export function sameThread(a: ThreadRef, b: ThreadRef) {
  return a.threadId === b.threadId && a.host === b.host;
}
export function sameTurn(a: TurnRef, b: TurnRef) {
  return sameThread(a, b) && a.turnId === b.turnId;
}
export function turnRefs(raw: unknown): TurnRef[] {
  const parsed = z.array(turnRef).max(8).safeParse(raw);
  return parsed.success ? parsed.data : [];
}
export function mergeTurns(current: VisibleTurn[], incoming: VisibleTurn[], older = false) {
  // Pages run newest first. A growing turn replaces its previous snapshot.
  const seen = new Set<string>();
  const joined = older ? [...current, ...incoming] : [...incoming, ...current];
  return joined.filter((t) => !seen.has(t.id) && !!seen.add(t.id));
}
export function turnMatches(turn: VisibleTurn, query: string) {
  const needle = query.trim().toLowerCase();
  return (
    !!needle &&
    (turn.id.toLowerCase() === needle ||
      turn.items.some((i) =>
        [i.text, i.result, i.status, ...(i.assets ?? []).map((a) => a.title)].some((v) =>
          v?.toLowerCase().includes(needle),
        ),
      ))
  );
}
