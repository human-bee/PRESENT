import { createHash } from 'node:crypto';
import { z } from 'zod';
import { existsSync, globSync, readFileSync, unlinkSync } from 'node:fs';
import type { ThreadEntry, WorkspaceCommand, WorkspaceReply } from '../../shared/codex-workspace';
import { revision, threadOptions, threadText, type ThreadControls, type ThreadOptions } from '../../shared/thread-controls';
import { dataPath } from '../data-path';
import { readPrivate, roomRecords, type Address } from '../room-records';
import type { CodexModel } from './codex';
import { record } from './codex-wire';

type Input = Extract<WorkspaceCommand, { action: 'continue' | 'controls' | 'watch' }>;
const stateSchema = z.object({
  revision, options: threadOptions,
  initialModel: z.string().min(1).max(150).optional(),
  queue: z.array(z.object({ id: z.uuid(), text: threadText, createdAt: z.number() }).strict()).max(30),
}).strict();
const active = new Set<string>();
// Only the authenticated private owner reaches this path. Scope attempts and
// holds to the exact host as well as the thread, including after a move.
function address(input: Pick<Input, 'roomId' | 'host' | 'threadId'>): Address {
  return { room: input.roomId, owner: 'owner', kind: 'thread', id: input.host + ':' + input.threadId };
}
// A detached, empty thread can report no model after the App Server closes.
// Seed the private controls from the verified starting model and host catalog.
// An existing preference or a later native turn always takes precedence.
export async function rememberStart(roomId: string, thread: ThreadEntry, models: CodexModel[]) {
  const model = models.find(m => m.model === thread.model && !m.hidden);
  if (!model) return;
  const effort = model.supportedReasoningEfforts.find(e => e.reasoningEffort === model.defaultReasoningEffort)?.reasoningEffort;
  const project = thread.projectId && thread.projectName === 'PRESENT';
  const key = address({ roomId, host: thread.host, threadId: thread.id });
  await roomRecords().put(key, null, stateSchema.parse({
    initialModel: thread.model, revision: 0, queue: [],
    options: { speed: 'default', effort, access: project ? 'workspace-write' : 'read-only' },
  }));
}
function attempt(key: Address, digest: string): Address {
  return { ...key, kind: 'attempt', id: key.id + ':' + digest };
}
export const retryWindow = 120_000;

export async function importPendingAttempts() {
  const root = dataPath('private-thread-controls');
  if (!existsSync(root)) return;
  for (const path of globSync('*/*/*.json.voice', { cwd: root })) {
    const [roomId, host, file] = path.split('/');
    const threadId = file.slice(0, -'.json.voice'.length);
    if (!/^[a-f0-9]{24,64}$/.test(roomId) || (host !== 'macbook' && host !== 'mini') || !z.uuid().safeParse(threadId).success) continue;
    const old = dataPath(root, path);
    const rows = z.array(z.object({ digest: z.string().length(64), until: z.number() })).parse(JSON.parse(readFileSync(old, 'utf8')));
    for (const row of rows) {
      const ttl = Math.min(retryWindow, row.until - Date.now());
      if (ttl > 0) await roomRecords().put(attempt(address({ roomId, host, threadId }), row.digest), null, true, ttl);
    }
    unlinkSync(old);
  }
}

// A single atomic insert wins. Neither the message nor an attachment is copied.
type Send = Extract<Input, { action: 'continue' }>;
const reservation = (input: Send) =>
  attempt(address(input), createHash('sha256').update(input.text).digest('hex'));

export function reserveVoiceSend(input: Send) {
  return roomRecords().put(reservation(input), null, input.requestId, retryWindow);
}

// Only a definitive rejection before a turn exists can release its reservation.
// A timeout, an unexpected ID or a lost response must keep protecting the write.
export async function releaseRejectedSend(input: Send) {
  const store = roomRecords(), key = reservation(input);
  const own = await store.get(key);
  if (own?.value === input.requestId) await store.put(key, own.version, false, 0);
}

async function read(input: Input) {
  const old = dataPath('private-thread-controls', input.roomId, input.host, input.threadId + '.json');
  const stored = await readPrivate(address(input), value => stateSchema.parse(value), old);
  return {
    version: stored?.version ?? null,
    state: stored?.value ?? stateSchema.parse({ revision: 0, options: {}, queue: [] }),
  };
}
function save(input: Input, version: number | null, state: z.infer<typeof stateSchema>) {
  return roomRecords().put(address(input), version, { ...state, revision: state.revision + 1 });
}
export async function controls(input: Input, models: CodexModel[]): Promise<ThreadControls> {
  return {
    ...(await read(input)).state,
    models: models
      .filter((m) => !m.hidden)
      .map((m) => ({
        id: m.model,
        label: String(record(m).displayName || m.model),
        efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
        speeds: (m.serviceTiers ?? []).map(({ id, name }) => ({ id, name })),
      })),
  };
}
function problem(thread: ThreadEntry, options: ThreadOptions, models: CodexModel[]) {
  const model = models.find((m) => m.model === (options.model || thread.model) && !m.hidden);
  if (!model) return 'The selected model is unavailable. Choose an available model in settings.';
  if (options.speed && options.speed !== 'default' && !model.serviceTiers?.some((t) => t.id === options.speed))
    return 'That speed is unavailable on this model.';
  if (options.effort && !model.supportedReasoningEfforts.some((e) => e.reasoningEffort === options.effort))
    return 'That reasoning effort is unavailable on this model.';
}
const stop = (message: string): WorkspaceReply => ({ status: 'unverifiable', message });
export async function updateControls(
  input: Extract<Input, { action: 'controls' }>,
  thread: ThreadEntry,
  models: CodexModel[],
): Promise<WorkspaceReply> {
  const { state, version } = await read(input),
    change = input.change;
  if (active.has(JSON.stringify(address(input)))) return stop('A message is being sent. Try again after it finishes.');
  if (state.revision !== input.revision) return stop('The queue or settings changed. Review the latest version.');
  if (change.op === 'settings') {
    const error = problem(thread, change.options, models);
    if (error) return stop(error);
    state.options = change.options;
  } else if (change.op === 'remove') {
    if (!state.queue.some((q) => q.id === change.id)) return stop('That message is no longer queued.');
    state.queue = state.queue.filter((q) => q.id !== change.id);
  } else {
    const prev = state.queue.find((q) => q.id === change.id);
    if (prev) prev.text = change.text;
    else if (state.queue.length >= 30) return stop('This thread already has 30 pending messages.');
    else state.queue.push({ id: change.id, text: change.text, createdAt: Date.now() });
  }
  if (!await save(input, version, state)) return stop('The queue or settings changed. Review the latest version.');
  return {
    thread,
    controls: await controls(input, models),
    ...(change.op === 'queue' && { submissionId: change.id }),
    status: change.op === 'queue' ? 'queued' : 'saved',
    message:
      change.op === 'queue'
        ? 'Held for review in PRESENT for “' +
          thread.title +
          '” (' +
          thread.host +
          ', ' +
          thread.id +
          '). Nothing sent.'
        : change.op === 'settings'
          ? 'Saved for future PRESENT follow-ups.'
          : 'Removed from review.',
  };
}
export async function withDelivery(
  input: Extract<Input, { action: 'continue' }>,
  thread: ThreadEntry,
  models: CodexModel[],
  dispatch: (o: ThreadOptions) => Promise<WorkspaceReply>,
) {
  const key = JSON.stringify(address(input));
  if (active.has(key)) return { status: 'busy', message: 'A follow-up is already being sent.' } as WorkspaceReply;
  active.add(key);
  try {
    const d = input.dispatch;
    if (!d) return await dispatch({ access: 'read-only' });
    const { state, version } = await read(input);
    if (
      d.revision !== state.revision ||
      (d.queuedId && !state.queue.some((q) => q.id === d.queuedId && q.text === input.text))
    )
      return stop('The draft or settings changed. Review before sending.');
    // Detached thread/read may omit the model. The revision binds the owner's
    // verified override, never a model supplied only by the caller.
    const nativeModel = thread.model ?? (d.latest === null ? state.initialModel : undefined);
    const options = d.mode === 'send' ? { ...state.options, model: state.options.model ?? nativeModel } : state.options;
    if (d.mode === 'send' && (!input.model || input.model !== options.model))
      return stop('The selected model changed. Check the thread settings and retry.');
    const error = d.mode === 'send' && problem(thread, options, models);
    if (error) return stop(error);
    const result = await dispatch(options);
    if (d.queuedId && ['accepted', 'delivered', 'queued'].includes(result.status)) {
      state.queue = state.queue.filter((q) => q.id !== d.queuedId);
      try {
        if (!await save(input, version, state)) throw Error('Queue changed during delivery.');
      } catch {
        result.message += ' Could not clear the queue. Check Codex before retrying.';
      }
    }
    // Failure to refresh the UI after a write must not erase a verified receipt.
    try { return { ...result, controls: await controls(input, models) }; }
    catch { return result; }
  } finally {
    active.delete(key);
  }
}
// Detached Codex readers mark an unfinished cross-process turn interrupted
// without a completion time, duration or error. Never start over that turn.
export function uncertainTurn(t: Record<string, unknown>) {
  return t.status === 'interrupted' && t.completedAt == null && t.durationMs == null && !t.error;
}
