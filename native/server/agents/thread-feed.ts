import type { ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { ThreadEntry, WorkspaceCommand, WorkspaceReply } from '../../shared/codex-workspace';
import { turnRef, type TurnItem, type VisibleTurn } from '../../shared/thread-feed';
import { uncertainTurn } from './thread-controls';
import { displayText, assetsFor } from './thread-content';
import { record, type CodexWire, type WireMessage } from './codex-wire';

type ReadInput = Extract<WorkspaceCommand, { action: 'turn' | 'turns' | 'watch' }>;
type Page = { data: unknown[]; nextCursor?: string | null };
type Reader = Pick<CodexWire, 'request'>;
// A newly named thread can exist before Codex writes its first rollout.
export async function listTurns(wire:Reader, args:{threadId:string;limit:number;itemsView:string;sortDirection:string;cursor?:string},timeout=20000):Promise<Page>{
 try{return await wire.request<Page>('thread/turns/list',args,timeout);}
 catch(error){
   const detail=String(record(record(error).cause).message??record(error).message);
   if(args.cursor||!/missing source rollout/i.test(detail))throw error;
   const {thread}=await wire.request<{thread?:{id:string;turns?:unknown[]}}>('thread/read',{threadId:args.threadId,includeTurns:true});
   if(thread?.id!==args.threadId||!Array.isArray(thread.turns)||thread.turns.length)throw error;
   return {data:[]};
 }
}
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => (Array.isArray(v) ? v.map(record) : []);
const label = (v: unknown) =>
  str(v)
    .replace(/[^\w./ -]/g, '')
    .slice(0, 100);
const status = (v: unknown) =>
  /^(completed|inProgress|started|failed|declined|interrupted|cancelled|running|success|error)$/i.test(str(v))
    ? str(v)
    : undefined;
// Codex Desktop forwards a cross-thread message as a narrowly typed input.
// Keep its text only. Other function outputs, including traces, stay private.
export function forwardedInput(i: Record<string, unknown>) {
  if (i.type !== 'functionCallOutput' || i.namespace !== 'codex_app' || i.name !== 'send_message_to_thread') return '';
  const match =
    /^\s*<codex_delegation>\s*<source_thread_id>[a-f0-9-]{36}<\/source_thread_id>\s*<input>([\s\S]*?)<\/input>\s*<\/codex_delegation>\s*$/i.exec(
      str(i.output),
    );
  return match && !/<\/?(?:input|codex_delegation|source_thread_id)>/i.test(match[1]) ? match[1].trim() : '';
}
export function publicAnswer(i: Record<string, unknown>) {
  const moderation = record(i.moderation);
  return (
    i.type === 'agentMessage' &&
    !moderation.moderated &&
    !moderation.display &&
    (i.phase == null || ['commentary', 'partial_answer', 'final_answer'].includes(str(i.phase)))
  );
}
// Only user-facing, bounded text blocks. Do not stringify RPC envelopes, private
// fields, arbitrary structured results, command source, traces, or reasoning.
function output(text: string) {
  if (
    !text ||
    /(?:^|\n)\s*[\[{]|(?:<think|reasoning|chain.of.thought|analysis[_ -]delta|private.key|password|authorization|api[_ -]?key|access[_ -]?token|sk-[\w-]{12})/i.test(
      text,
    )
  )
    return '';
  return text.length <= 1200 ? text : text.slice(0, 1200) + '…';
}
export function projectTurn(items: unknown[], includeImages = false, cwd?: string): TurnItem[] {
  let previewBytes = 0;
  const projected: TurnItem[] = [];
  for (const [n, raw] of items.entries()) {
    const i = record(raw),
      id = str(i.id) || 'item-' + n;
    const attachments = (text: string, parts: Record<string, unknown>[] = []) => {
      const assets = assetsFor(i, text, parts, includeImages && previewBytes < 8_000_000, cwd);
      for (const a of assets) if (a.preview && (previewBytes += a.preview.length) > 8_000_000) delete a.preview;
      return assets.length ? { assets } : {};
    };
    const forwarded = forwardedInput(i);
    if (forwarded) {
      projected.push({ id, kind: 'user', via: 'codex', text: forwarded });
    } else if (i.type === 'userMessage') {
      const text = list(i.content)
        .filter((p) => p.type === 'text')
        .map((p) => str(p.text))
        .join('\n');
      const clean = displayText(text, true);
      const files = attachments(clean, list(i.content));
      if (clean || files.assets)
        projected.push({
          id,
          kind: 'user',
          text: clean,
          ...files,
          ...(typeof i.clientId === 'string' ? { clientId: i.clientId } : {}),
        });
    } else if (i.type === 'agentMessage') {
      if (!publicAnswer(i)) {
        projected.push({ id, kind: 'unavailable', text: 'Message unavailable' });
        continue;
      }
      const text = displayText(str(i.text));
      if (text) projected.push({ id, kind: i.phase === 'commentary' ? 'progress' : 'reply', text, ...attachments(text) });
    } else {
      let text = '',
        result = '';
      switch (i.type) {
        case 'commandExecution': {
          const verbs = list(i.commandActions)
            .map((a) => ({ read: 'Read file', listFiles: 'List files', search: 'Search files' })[str(a.type)])
            .filter(Boolean);
          text = verbs.length ? [...new Set(verbs)].join(' · ') : 'Run command';
          const exit = Number.isInteger(i.exitCode) ? 'Exit ' + i.exitCode : '';
          result = [exit, output(str(i.aggregatedOutput))].filter(Boolean).join('\n');
          break;
        }
        case 'dynamicToolCall':
        case 'mcpToolCall': {
          text = [label(i.server ?? i.namespace), label(i.tool)].filter(Boolean).join(' · ') || 'Tool';
          const content = i.type === 'dynamicToolCall' ? i.contentItems : record(i.result).content;
          const body = list(content)
            .filter((c) => c.type === 'text' || c.type === 'inputText')
            .map((c) => str(c.text))
            .join('\n');
          result = output(body) || (i.error || i.success === false ? 'Tool failed' : i.success === true ? 'Succeeded' : '');
          break;
        }
        case 'fileChange': {
          text = 'File changes';
          const changes = list(i.changes);
          result =
            changes.length +
            ' file' +
            (changes.length === 1 ? '' : 's') +
            ' · ' +
            changes
              .slice(0, 8)
              .map((c) => label(str(c.path).split('/').at(-1)))
              .join(', ');
          break;
        }
        case 'webSearch': {
          text = 'Web search' + (i.query ? ' · ' + output(str(i.query)).slice(0, 220) : '');
          if (Array.isArray(i.results)) result = i.results.length + ' results';
          break;
        }
        case 'imageGeneration':
          text = 'Generate image';
          result = i.result ? 'Image available in Codex' : '';
          break;
        case 'imageView':
          text = 'View image';
          break;
        default:
          continue;
      }
      projected.push({
        id,
        kind: 'tool',
        text,
        status: status(i.status),
        result: result || undefined,
        ...(i.type === 'imageGeneration' ? attachments('') : {}),
      });
    }
  }
  return projected;
}

const unavailable = (): WorkspaceReply => ({
  status: 'unavailable',
  message: 'This turn or its contents are unavailable in Codex.',
});
export async function readTurns(wire: Reader, thread: ThreadEntry, input: ReadInput): Promise<WorkspaceReply> {
  const { threadId } = input;
  try {
    if (input.action === 'turn') {
      // Ask only for the cited turn. A server ignoring the turn filter fails closed.
      const items: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const r: Page = await wire.request(
          'thread/items/list',
          { threadId, turnId: input.turnId, limit: 100, sortDirection: 'asc', ...(cursor && { cursor }) },
          20000,
        );
        if (!Array.isArray(r.data) || r.data.some((x) => record(x).turnId !== input.turnId)) return unavailable();
        items.push(...r.data.map((x) => record(x).item));
        if (!r.nextCursor) break;
        if (page === 49 || cursor === r.nextCursor) return unavailable();
        cursor = r.nextCursor;
      }
      const shown = projectTurn(items, true, thread.cwd);
      if (!shown.length) return unavailable();
      return {
        status: 'verified',
        thread,
        page: { turns: [{ id: input.turnId, items: shown }] },
        message: 'Verified turn in Codex',
      };
    }
    const cursor = input.action === 'turns' ? input.cursor : undefined;
    const r = await listTurns(wire,
      { threadId, itemsView: 'full', limit: cursor ? 6 : 3, sortDirection: 'desc', ...(cursor && { cursor }) },
      20000,
    );
    if (!Array.isArray(r.data)) return unavailable();
    const turns: VisibleTurn[] = [];
    for (const t of r.data.map(record)) {
      if (
        !turnRef.shape.turnId.safeParse(t.id).success ||
        !Array.isArray(t.items) ||
        (t.itemsView && t.itemsView !== 'full')
      )
        return unavailable();
      turns.push({
        id: str(t.id),
        status:
          !cursor && turns.length === 0 && uncertainTurn(t)
            ? thread.busy
              ? 'inProgress'
              : 'unconfirmed'
            : status(t.status),
        ...(typeof t.startedAt === 'number' && { startedAt: t.startedAt }),
        items: projectTurn(t.items),
      });
    }
    return { status: 'verified', thread, page: { turns, cursor: r.nextCursor || undefined }, message: 'Synced with Codex' };
  } catch (e) {
    const rpc = record(record(e).cause);
    if (/unauthorized|forbidden|permission denied|access denied/i.test(str(rpc.message) || str(record(e).message)))
      return { status: 'unauthorized', message: 'Codex denied access to this history.' };
    if (
      rpc.code === -32601 ||
      /not found|not loaded|unsupported|unknown method|no rollout|not supported/i.test(str(rpc.message))
    )
      return unavailable();
    return { status: 'disconnected', message: 'Could not refresh Codex history. Reconnecting…' };
  }
}

// The stdio server sends notifications for its own loaded threads. Desktop
// activity can belong to a separate process, so reconcile persisted history as
// well. Only the filtered snapshot goes to the viewer, never raw notifications.
export async function streamThread(
  res: ServerResponse,
  threadId: string,
  read: (listen: (w: Reader) => void) => Promise<WorkspaceReply>,
) {
  res.writeHead(200, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'private, no-store, no-transform',
    'x-accel-buffering': 'no',
  });
  res.flushHeaders();
  const done = new AbortController();
  const close = () => done.abort();
  res.once('close', close);
  let last = '',
    dirty = false,
    listener: CodexWire['listeners'] | undefined,
    interrupt: AbortController | undefined;
  const changed = (event: WireMessage) => {
    if (
      record(event.params).threadId !== threadId ||
      !/^turn\/(?:started|completed)$|^item\/(?:started|completed|agentMessage\/delta)$/.test(event.method ?? '')
    )
      return;
    dirty = true;
    interrupt?.abort();
  };
  const listen = (wire: Reader) => {
    const next = (wire as CodexWire).listeners;
    if (listener !== next) {
      listener?.delete(changed);
      listener = next;
      listener?.add(changed);
    }
  };
  const start = Date.now();
  try {
    // Renew the authenticated HTTP request periodically and always on reconnect.
    while (!done.signal.aborted && !res.destroyed) {
      const update = dirty ? 'event' : 'history';
      dirty = false;
      const r = await read(listen);
      if (done.signal.aborted || res.destroyed) break;
      const digest = createHash('sha256').update(JSON.stringify(r)).digest('hex');
      const payload = digest === last ? { status: r.status, thread: r.thread, message: r.message } : r;
      last = digest;
      if (!res.write(JSON.stringify({ ...payload, checkedAt: Date.now(), update }) + '\n')) {
        await new Promise<void>((resolve) => {
          const finish = () => {
            res.off('drain', finish);
            res.off('close', finish);
            resolve();
          };
          res.once('drain', finish);
          res.once('close', finish);
        });
      }
      if (r.status !== 'verified' || Date.now() - start > 50000) break;
      const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }).catch(() => {});
      await sleep(350, done.signal);
      if (!dirty && !done.signal.aborted) {
        interrupt = new AbortController();
        const state = r.page?.turns[0]?.status;
        await sleep(
          state === 'inProgress' || state === 'unconfirmed' ? 850 : 2150,
          AbortSignal.any([interrupt.signal, done.signal]),
        );
      }
    }
  } finally {
    listener?.delete(changed);
    res.off('close', close);
    if (!res.destroyed) res.end();
  }
}
