import type { CodexHost, ThreadCheck } from '../../shared/feature-request';
import type { StoredRequest } from './dogfood-store';
import { record, type CodexWire } from './codex-wire';

type Reader = Pick<CodexWire, 'request'>;
type Target = { projectId?:string|null; model?: string; effort?: string; cwd?: string; busy: boolean };
type Readback = { check: ThreadCheck; target?: Target };

export function matchesSubmission(turn: unknown, requestId: string) {
  const items = record(turn).items;
  return Array.isArray(items) && items.some(item => {
    const user = record(item);
    if (user.type !== 'userMessage') return false;
    if (user.clientId === requestId) return true;
    return Array.isArray(user.content) && user.content.some(part => {
      const input = record(part);
      return input.type === 'text' && typeof input.text === 'string' &&
        input.text.split(/\r?\n/).includes('Request ID ' + requestId);
    });
  });
}

export function unavailableCheck(message = 'Couldn’t reach Codex to check this thread. Try again when the Mini is connected.'): ThreadCheck {
  return { status: 'unavailable', message, checkedAt: Date.now() };
}

// A user-supplied link proves no prior delivery. Resolve just the exact thread
// and expose metadata only. No thread/list, thread/resume or turn/start here.
export async function readExactThread(wire: Reader, threadId: string, host: CodexHost, roots: string[]): Promise<Readback> {
  const check = (status: ThreadCheck['status'], message: string): ThreadCheck =>
    ({ status, message, checkedAt: Date.now(), host, threadId });
  try {
    const { thread } = await wire.request<{ thread?: { id: string; ephemeral?: boolean; archived?: boolean;
      name?: string; projectId?:string|null; cwd?: string; model?: string; reasoningEffort?: string; status?: { type: string } } }>(
      'thread/read', { threadId, includeTurns: false }, 8000);
    if (!thread || thread.id !== threadId || thread.ephemeral || thread.archived) {
      return { check: check('mismatch', 'Codex did not return the exact persistent thread. Nothing was sent.') };
    }
    if (!thread.cwd || !roots.includes(thread.cwd)) {
      return { check: check('unavailable', 'That thread is outside the configured PRESENT workspaces. Nothing was sent.') };
    }
    const name = thread.name?.trim().slice(0, 100);
    return {
      check: { ...check('verified', 'Verified the exact thread in Codex. This does not confirm a message was delivered.'), ...(name && { name }) },
      target: { ...(thread.projectId!==undefined && {projectId:thread.projectId}), model: thread.model, ...(thread.reasoningEffort && {effort:thread.reasoningEffort}), cwd: thread.cwd, busy: thread.status?.type === 'active' },
    };
  } catch (cause) {
    const rpc = record(cause instanceof Error ? cause.cause : null);
    if (typeof rpc.message === 'string' && /unauthorized|forbidden|access denied|permission denied|not authorized/i.test(rpc.message)) {
      return { check: check('unavailable', 'Unauthorized. Codex denied access to this thread.') };
    }
    const missing = typeof rpc.message === 'string' &&
      /^(?:thread not (?:loaded|found)|no rollout found for thread|unknown thread)\b/i.test(rpc.message);
    return { check: missing ? check('not_found', 'Codex could not locate that thread on this host.') :
      check('unavailable', 'Couldn’t check that Codex host. Nothing was sent.') };
  }
}

// Reading the thread and the original user turn is independent of the receipt,
// a retest marker and any client-provided metadata. Never resume during a lookup.
export async function readFeatureThread(wire: Reader, entry: StoredRequest): Promise<Readback> {
  const { threadId, turnId } = entry.receipt;
  const result = (status: ThreadCheck['status'], message: string): ThreadCheck => ({
    status, message, checkedAt: Date.now(), threadId, turnId,
  });
  let thread;
  try {
    const reply = await wire.request<{ thread: { id: string; ephemeral?: boolean; name?: string;
      status?: { type: string }; model?: string; cwd?: string } }>('thread/read', { threadId, includeTurns: false });
    thread = reply?.thread;
  } catch (cause) {
    const rpc = record(cause instanceof Error ? cause.cause : null);
    if (rpc.code === -32600 && typeof rpc.message === 'string' &&
      /^(?:thread not (?:loaded|found)|no rollout found for thread|unknown thread)\b/i.test(rpc.message)) {
      return { check: result('not_found', 'Thread not found in the connected Codex history. The receipt is still saved.') };
    }
    return { check: unavailableCheck() };
  }
  if (!thread?.id) return { check: unavailableCheck('Codex returned no thread details. Try again.') };
  if (thread.id !== threadId || thread.ephemeral) {
    return { check: result('mismatch', 'Codex did not return the saved thread from this receipt.') };
  }
  let cursor: string | null = null;
  let busy = thread.status?.type === 'active';
  for (let page = 0; page < 12; page++) {
    const history: { data: unknown[]; nextCursor?: string | null } = await wire.request('thread/turns/list', {
      threadId, limit: 25, itemsView: 'full', sortDirection: 'desc', ...(cursor && { cursor }),
    }, 12000);
    if (!Array.isArray(history?.data)) break;
    if (!page && record(history.data[0]).status === 'inProgress') busy = true;
    const turn = history.data.map(record).find(t => t.id === turnId);
    if (turn) {
      if (turn.status !== 'completed' || !matchesSubmission(turn, entry.requestId)) {
        return { check: result('mismatch', 'Thread found, but the recorded turn doesn’t confirm this request.') };
      }
      return {
        check: { ...result('verified', 'Verified the thread and original message in Codex.'),
          ...(typeof thread.name === 'string' && { name: thread.name.trim().slice(0, 150) }) },
        target: { model: thread.model, cwd: thread.cwd, busy },
      };
    }
    if (!history.nextCursor) return { check: result('mismatch', 'Thread found, but this receipt’s turn is missing.') };
    cursor = history.nextCursor;
  }
  return { check: unavailableCheck('Codex history was incomplete. The original message could not be checked.') };
}
