import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ThreadEntry, WorkspaceCommand, WorkspaceReply } from '../../shared/codex-workspace';
import type { CodexHost } from '../../shared/feature-request';
import type { CodexModel } from './codex';
import { record, type CodexWire } from './codex-wire';
import { readExactThread } from './feature-threads';
import { controls, rememberStart } from './thread-controls';

type Reader = Pick<CodexWire, 'request'>;
type Input = Extract<WorkspaceCommand, { action: 'projects' | 'start' | 'move' }>;
type Connect = (
  host: CodexHost,
  run: (wire: Reader, roots: string[], models: CodexModel[]) => Promise<WorkspaceReply>,
) => Promise<WorkspaceReply>;
const label = (host: CodexHost) => (host === 'mini' ? 'Mac Mini' : 'MacBook');
const blocked = (message: string, status: WorkspaceReply['status'] = 'unverifiable'): WorkspaceReply => ({
  status,
  message,
});
const projectPage = z.object({
  data: z.array(z.object({ id: z.string(), name: z.string(), roots: z.array(z.object({ path: z.string() })) })),
  nextCursor: z.string().nullish(),
});
type Project = { id: string; name: string; cwd: string };
const recent = new WeakMap<Reader, { at: number; list: Project[] }>();

async function projects(wire: Reader, roots: string[]) {
  const list: Project[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const page = projectPage.parse(await wire.request('project/list', { limit: 100, ...(cursor && { cursor }) }));
    for (const p of page.data) {
      if (p.roots.length && p.roots.every((r) => roots.includes(r.path)))
        list.push({ id: p.id, name: p.name, cwd: p.roots[0].path });
    }
    if (!page.nextCursor) {
      recent.set(wire, { at: Date.now(), list });
      return list;
    }
    cursor = page.nextCursor;
  }
  throw Error('Incomplete project list');
}
export async function projectName(wire: Reader, roots: string[], id?: string | null) {
  if (!id) return;
  try {
    const known = recent.get(wire);
    const list = known && Date.now() - known.at < 60000 ? known.list : await projects(wire, roots);
    return list.find((p) => p.id === id)?.name;
  } catch {
    return;
  }
}
const created = new Map<string, { key: string; receipt: Promise<WorkspaceReply> }>();
async function create(
  wire: Reader,
  roots: string[],
  models: CodexModel[],
  host: CodexHost,
  input: Extract<Input, { action: 'start' }>,
): Promise<WorkspaceReply> {
  if (input.projectName && input.projectId !== undefined) return blocked('Specify one project or choose No project.');
  let project: Project | undefined;
  if (input.projectId !== null) {
    let available: Project[];
    try {
      available = await projects(wire, roots);
    } catch {
      return blocked(
        'Could not list authorized projects on ' + label(host) + '. Reconnect or choose No project.',
        'unavailable',
      );
    }
    const matches = input.projectId
      ? available.filter((p) => p.id === input.projectId)
      : available.filter((p) => p.name.toLowerCase() === (input.projectName ?? 'PRESENT').toLowerCase());
    if (matches.length !== 1)
      return blocked(
        'Choose one authorized project on ' + label(host) + ' or select No project. No thread started.',
        matches.length ? 'unverifiable' : 'no_match',
      );
    project = matches[0];
  }
  const cwd = project?.cwd ?? roots.at(-1);
  const projectId = project?.id ?? null;
  const model = 'gpt-6.1-sol';
  if (!cwd || !models.some((m) => m.model === model && !m.hidden))
    return blocked(
      'Check the workspace and GPT-6.1 Sol access on ' + label(host) + '. No thread started.',
      'unavailable',
    );
  let id: string | undefined;
  try {
    const result = await wire.request<{ thread?: { id?: string } }>(
      'thread/start',
      { projectId, cwd, model, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, environments: [] },
      30000,
    );
    id = z.uuid().parse(result.thread?.id);
    await wire.request('thread/name/set', { threadId: id, name: input.title || 'New PRESENT thread' });
    const { target, check } = await readExactThread(wire, id, host, roots);
    if (!target || target.cwd !== cwd || target.projectId !== projectId || !target.model) throw Error();
    const thread: ThreadEntry = {
      id,
      host,
      title: check.name ?? id,
      cwd,
      projectId,
      projectName: project?.name,
      model: target.model,
      busy: target.busy,
    };
    try { await rememberStart(input.roomId, thread, models); }
    catch {
      return { status: 'verified', thread, roots, history: [],
        message: 'Thread created. Could not save its starting model. Select it in settings if needed after reconnecting.' };
    }
    return {
      status: 'verified',
      thread,
      roots,
      history: [],
      message: 'Started on ' + label(host) + ' · ' + (project?.name ?? 'No project') + '. No message sent.',
    };
  } catch {
    return blocked(
      'Could not verify the new thread' +
        (id ? ' ' + id : '') +
        ' on ' +
        label(host) +
        '. Check Codex before retrying. No message sent.',
    );
  }
}

// A move is a handoff only when Codex can prove BOTH hosts already serve
// exactly the same conversation. Never copy raw session logs or fork a thread.
async function move(input: Extract<Input, { action: 'move' }>, connect: Connect): Promise<WorkspaceReply> {
  const { host, to, threadId, roomId } = input;
  if (host === to) return blocked('Already on ' + label(host) + '.');
  let fingerprint: string | undefined;
  const inspect = (where: CodexHost, metadataOnly = false) =>
    connect(where, async (wire, roots, models) => {
      const { target, check } = await readExactThread(wire, threadId, where, roots);
      if (!target?.cwd) {
        if (check.status === 'not_found')
          return blocked(
            'Move blocked. ' +
              label(where) +
              ' cannot load the same thread ID. These servers cannot transfer the original history. Keep using ' +
              label(host) +
              '. No replacement created.',
            'no_match',
          );
        return blocked(
          'Move blocked on ' + label(where) + '. ' + check.message,
          /outside|unauthorized/i.test(check.message) ? 'unauthorized' : 'unverifiable',
        );
      }
      if (target.busy)
        return blocked('Move blocked. Wait for the active turn on ' + label(where) + ' to finish.', 'busy');
      if (metadataOnly) return { status: 'verified', message: 'Destination accessible.' };
      const local = await controls({ action: 'watch', roomId, host: where, threadId }, models);
      const q = await wire.request<{ data: unknown[]; nextCursor?: string }>('thread/queue/list', {
        threadId,
        limit: 1,
      });
      if (local.queue.length || !Array.isArray(q.data) || q.data.length || q.nextCursor)
        return blocked('Move blocked. Check the Codex queue and held drafts on ' + label(where) + ' first.', 'busy');
      const { thread: t } = await wire.request<{
        thread?: {
          id: string;
          cwd: string;
          status?: { type: string };
          turns: unknown[];
          archived?: boolean;
          ephemeral?: boolean;
        };
      }>('thread/read', { threadId, includeTurns: true }, 25000);
      if (
        !t ||
        t.id !== threadId ||
        t.cwd !== target.cwd ||
        t.archived ||
        t.ephemeral ||
        t.status?.type === 'active' ||
        !Array.isArray(t.turns) ||
        t.turns.some((raw) => {
          const turn = record(raw);
          return (
            !turn.id ||
            !['completed', 'interrupted', 'failed'].includes(String(turn.status)) ||
            !Array.isArray(turn.items) ||
            (turn.itemsView && turn.itemsView !== 'full')
          );
        })
      )
        return blocked(
          'Move blocked. Could not verify all completed turns on ' + label(where) + '. Keep using the original thread.',
        );
      const digest = createHash('sha256').update(JSON.stringify(t.turns)).digest('hex');
      if (where === host) {
        fingerprint = digest;
        return { status: 'verified', message: 'Checked source.' };
      }
      if (fingerprint !== digest)
        return blocked('Move blocked. The histories differ. Keep using the original host until they match.');
      const name = await projectName(wire, roots, target.projectId);
      return {
        status: 'verified',
        roots,
        thread: {
          ...target,
          id: threadId,
          cwd: target.cwd,
          host: to,
          title: check.name ?? threadId,
          projectName: name,
        },
        message: 'Switched to the same verified conversation on ' + label(to) + '. Original history preserved.',
      };
    });
  // Check cheap destination metadata before loading a potentially large history.
  const destination = await inspect(to, true);
  if (destination.status !== 'verified') return destination;
  const source = await inspect(host);
  return source.status === 'verified' && fingerprint ? inspect(to) : source;
}

export function lifecycle(input: Input, connect: Connect): Promise<WorkspaceReply> {
  if (input.action === 'move') return move(input, connect);
  const defaultHost = process.env.PRESENT_CODEX_MACBOOK_SSH ? 'macbook' : 'mini';
  const host = input.host ?? defaultHost;
  if (input.action === 'projects')
    return connect(host, async (wire, roots) => ({
      status: 'connected',
      defaultHost,
      projects: (await projects(wire, roots)).map(({ id, name }) => ({ id, name })),
      message: 'Projects available on ' + label(host) + '.',
    }));
  const key = JSON.stringify({ input, host });
  const previous = created.get(input.requestId);
  if (previous)
    return previous.key === key
      ? previous.receipt
      : Promise.resolve(blocked('The start request changed. Check the original thread.'));
  const receipt = connect(host, (wire, roots, models) => create(wire, roots, models, host, input));
  created.set(input.requestId, { key, receipt });
  if (created.size > 256) created.delete(created.keys().next().value!);
  return receipt;
}
