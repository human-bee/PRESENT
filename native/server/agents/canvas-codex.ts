import { image, displayText } from './thread-content';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import {
  workspaceCommand,
  workspaceFolder,
  workspacePath,
  type HistoryMessage,
  type ThreadEntry,
  type WorkspaceAsset,
  type WorkspaceCommand,
  type WorkspaceReply,
} from '../../shared/codex-workspace';
import { safeEvidenceUrl } from '../../shared/evidence';
import type { CodexHost } from '../../shared/feature-request';
import { json } from '../http';
import { withWorkspaceCodex, type CodexModel } from './codex';
import { lifecycle, projectName } from './thread-lifecycle';
import { listTurns, forwardedInput, publicAnswer, readTurns, streamThread } from './thread-feed';
import { controls, releaseRejectedSend, reserveVoiceSend, retryWindow, updateControls, uncertainTurn, withDelivery } from './thread-controls';
import { readExactThread } from './feature-threads';
import { record, type CodexWire } from './codex-wire';
import { publicEvidence } from './research';
import { AgentError } from './contract';

type Reader = Pick<CodexWire, 'request'> & Partial<Pick<CodexWire, 'listeners'>>;
type Open = Extract<
  WorkspaceCommand,
  { action: 'open' | 'continue' | 'controls' | 'watch' | 'turns' | 'turn' | 'target' | 'queueList' | 'queueReceipt' }
>;
type Page = { data: unknown[]; nextCursor?: string | null };
type Connect = (
  host: CodexHost,
  use: (wire: Reader, roots: string[], models: CodexModel[]) => Promise<WorkspaceReply>,
) => Promise<WorkspaceReply>;
const fail = (status: WorkspaceReply['status'], message: string): WorkspaceReply => ({ status, message });
const denied = () =>
  fail('unauthorized', 'Codex denied access to this workspace. Check the connected host’s project permissions.');
const invalid = () => fail('unverifiable', 'Codex did not confirm the exact destination. Nothing was sent.');
const disconnected = () => fail('disconnected', 'Cannot connect to this Codex app server. Check the host and sign-in.');
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const deployed: Connect = (host, use) => withWorkspaceCodex(host, use);
function classify(e: unknown) {
  const message = str(record(record(e).cause).message) || str(record(e).message);
  if (/permission denied|unauthorized|forbidden|access denied|not authorized/i.test(message)) return denied();
  if (message.includes('missing source rollout') || message.includes('no rollout found'))
    return fail('unavailable', 'Codex found the thread but could not load its history. Reopen that exact thread in Codex and retry.');
  if (/sign in|connect|closed|not configured|unavailable|subscription/i.test(message)) return disconnected();
  return fail('unverifiable', 'Codex could not complete the check. Try again or open the original conversation.');
}
// Surface conversation content only. Never project execution, reasoning, or tool payloads.
export function projectMessages(items: unknown[], cwd: string) {
  const out: HistoryMessage[] = [];
  let bytes = 0;
  for (const raw of items) {
    const entry = record(raw),
      item = record(entry.item);
    const assets: WorkspaceAsset[] = [],
      text: string[] = [];
    const forwarded = forwardedInput(item);
    const role = forwarded
      ? 'forwarded'
      : item.type === 'userMessage'
        ? 'user'
        : item.type === 'agentMessage'
          ? 'assistant'
          : 'asset';
    const file = (value: unknown) => {
      const path = str(value);
      const rel = path.startsWith(cwd + '/') ? path.slice(cwd.length + 1) : path;
      assets.push(
        workspacePath(rel)
          ? { kind: 'file', title: rel, value: rel }
          : { kind: 'reference', title: 'File · ' + (path.split('/').pop()?.slice(0, 100) || 'open in Codex') },
      );
    };
    if (forwarded) text.push(forwarded);
    else if (role === 'user') {
      for (const part of Array.isArray(item.content) ? item.content.map(record) : []) {
        if (part.type === 'text') text.push(str(part.text));
        else if (part.type === 'image') assets.push(image(str(part.url), 'Shared image'));
        else if (part.type === 'localImage' || part.type === 'file') file(part.path);
      }
    } else if (role === 'assistant' && publicAnswer(item)) text.push(str(item.text));
    else if (item.type === 'imageGeneration') assets.push(image(str(item.result), 'Generated image'));
    else if (item.type === 'fileChange' && Array.isArray(item.changes)) {
      for (const change of item.changes.slice(0, 15)) file(record(change).path);
    } else continue;
    const value = displayText(text.join('\n'), role === 'user');
    for (const link of value.matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
      const url = safeEvidenceUrl(link[0].replace(/[.,]+$/, ''));
      if (url && !assets.some((a) => a.value === url))
        assets.push({ kind: 'link', value: url, title: new URL(url).hostname });
      if (assets.length >= 16) break;
    }
    for (const path of value.matchAll(/\]\(([^)\n]+)\)/g)) {
      if (!/^[a-z]+:/i.test(path[1]) && (path[1].startsWith('/') || workspacePath(path[1]))) file(path[1]);
      if (assets.length >= 20) break;
    }
    if (!value && !assets.length) continue;
    for (const asset of assets) {
      if (asset.kind === 'image' && (bytes += asset.value?.length ?? 0) > 8_000_000) {
        asset.kind = 'reference';
        delete asset.value;
      }
    }
    out.push({ id: str(item.id), turn: str(entry.turnId), role, text: value, assets });
  }
  return out;
}

async function files(
  wire: Reader,
  roots: string[],
  input: Extract<WorkspaceCommand, { action: 'file' }>,
): Promise<WorkspaceReply> {
  const root = roots[input.root],
    relative = input.path;
  const folder = workspaceFolder(relative);
  if (!root || (!folder && !workspacePath(relative))) return denied();
  let path = root;
  for (const segment of relative.split('/').filter(Boolean)) {
    path = join(path, segment);
    const meta = record(await wire.request('fs/getMetadata', { path }));
    if (meta.isSymlink !== false || !(meta.isFile || meta.isDirectory)) return denied();
  }
  if (folder) {
    const listing = await wire.request<{ entries: { fileName: string; isFile: boolean; isDirectory: boolean }[] }>(
      'fs/readDirectory',
      { path },
    );
    const files = listing.entries
      .flatMap((e) => {
        const rel = (relative ? relative + '/' : '') + e.fileName;
        return e.isDirectory && workspaceFolder(rel) ? [rel + '/'] : e.isFile && workspacePath(rel) ? [rel] : [];
      })
      .sort();
    return {
      status: 'connected',
      roots,
      files,
      message: files.length ? 'Read-only project documents and media' : 'No supported documents in this folder.',
    };
  }
  const data = await wire.request<{ dataBase64: string }>('fs/readFile', { path });
  const name = relative.split('/').at(-1)!;
  const file: WorkspaceAsset =
    /\.(txt|md)$/i.test(relative) && data.dataBase64.length <= 350000
      ? { title: name, kind: 'file', value: Buffer.from(data.dataBase64, 'base64').toString('utf8') }
      : image(data.dataBase64, name);
  return {
    status: 'verified',
    roots,
    file,
    message:
      file.kind === 'reference'
        ? 'Unsupported or too large. Open the original file in Codex.'
        : 'Read from ' + relative,
  };
}

async function messages(wire: Reader, threadId: string, cursor?: string) {
  if (!cursor?.startsWith('turn:')) {
    try {
      const r = await wire.request<Page>(
        'thread/items/list',
        { threadId, sortDirection: 'desc', limit: 35, ...(cursor && { cursor }) },
        30000,
      );
      return { data: r.data.reverse(), cursor: r.nextCursor || undefined };
    } catch (err) {
      const rpc = record(record(err).cause);
      if (cursor || (rpc.code !== -32601 && !/not support|unsupported|unknown method/i.test(str(rpc.message))))
        throw err;
    }
  }
  const r = await wire.request<Page>(
    'thread/turns/list',
    { threadId, itemsView: 'full', limit: 3, sortDirection: 'desc', ...(cursor && { cursor: cursor.slice(5) }) },
    30000,
  );
  return {
    data: r.data.reverse().flatMap((raw) => {
      const turn = record(raw);
      return (Array.isArray(turn.items) ? turn.items : []).map((item) => ({ turnId: turn.id, item }));
    }),
    cursor: r.nextCursor ? 'turn:' + r.nextCursor : undefined,
  };
}

function submissionText(raw: unknown) {
  const { input } = record(raw);
  if (
    !Array.isArray(input) ||
    record(input[0]).type !== 'text' ||
    (input.length !== 1 && !(input.length === 2 && record(input[1]).type === 'image'))
  )
    return;
  return str(record(input[0]).text);
}

function matchesInput(input: unknown, text: string, picture?: string) {
  if (!Array.isArray(input) || submissionText({ input }) !== text) return false;
  return picture ? input.length === 2 && record(input[1]).url === picture : input.length === 1;
}

// A queue receipt proves acceptance only. Verify delivery independently using
// the original client ID, text and image in the authorized thread history.
async function queueReceipt(
  wire: Reader,
  thread: ThreadEntry,
  request: Extract<Open, { action: 'queueReceipt' }>,
): Promise<WorkspaceReply> {
  const { requestId, submissionId, text, image: picture } = request;
  const queue = await wire.request<Page>('thread/queue/list', { threadId: thread.id, limit: 100 });
  const pending = queue.data.map(record).find((entry) => entry.id === submissionId);
  if (pending) {
    if (
      pending.clientUserMessageId !== requestId ||
      !matchesInput(pending.input, text, picture) ||
      (pending.threadId != null && pending.threadId !== thread.id)
    )
      return fail('unverifiable', 'The queue entry differs from the saved request. Check the original thread.');
    return {
      status: 'queued',
      thread,
      submissionId,
      screenshotAttached: !!picture,
      message: picture
        ? 'Screenshot verified in Codex Queue. Delivery pending.'
        : 'Message verified in Codex Queue. Delivery pending.',
    };
  }
  const turns = await listTurns(wire, { threadId: thread.id, itemsView: 'full', limit: 8, sortDirection: 'desc' });
  for (const raw of turns.data) {
    const turn = record(raw);
    if (!Array.isArray(turn.items) || !str(turn.id)) continue;
    const item = turn.items
      .map(record)
      .find((i) => i.type === 'userMessage' && (i.clientId === requestId || i.clientUserMessageId === requestId));
    if (!item) continue;
    if (!matchesInput(item.content, text, picture))
      return fail(
        'unverifiable',
        'Found the message but could not verify the saved content and attachments. Inspect it in Codex.',
      );
    return {
      status: 'delivered',
      thread,
      turnId: str(turn.id),
      submissionId,
      screenshotAttached: !!picture,
      message: picture ? 'Delivered with the saved screenshot. Verified in Codex.' : 'Delivery verified in Codex.',
    };
  }
  return fail(
    'unverifiable',
    'No exact receipt in the queue or eight latest turns. Check the original thread before retrying.',
  );
}

async function remoteQueue(wire: Reader, thread: ThreadEntry): Promise<WorkspaceReply> {
  try {
    const page = await wire.request<Page>('thread/queue/list', { threadId: thread.id, limit: 100 });
    if (!Array.isArray(page.data)) return fail('unverifiable', 'Codex returned an unreadable queue.');
    const remoteQueue = page.data.map((entry) => ({
      id: str(record(entry).id),
      text: submissionText(entry) || 'Open this submission in Codex.',
      ...(Array.isArray(record(entry).input) &&
        (record(entry).input as unknown[]).some((i) => record(i).type === 'image') && { screenshotAttached: true }),
    }));
    return {
      status: 'verified',
      thread,
      remoteQueue,
      message:
        'Codex Queue for “' +
        thread.title +
        '” · ' +
        remoteQueue.length +
        (page.nextCursor ? '+ pending.' : ' pending.'),
    };
  } catch (error) {
    return queueFailure(error, false);
  }
}
function queueFailure(error: unknown, submitting: boolean): WorkspaceReply {
  const rpc = record(record(error).cause);
  const why = str(rpc.message) || str(record(error).message);
  if (/permission denied|unauthorized|forbidden|not authorized/i.test(why)) return denied();
  if (
    rpc.code === -32601 ||
    /unknown method|not supported|unsupported|not loaded|not found|unavailable|invalid request|unknown thread/i.test(
      why,
    )
  )
    return fail('unavailable', 'Codex Queue is unavailable on this connection. Nothing was held, started or steered.');
  return fail(
    'unverifiable',
    submitting
      ? 'Could not confirm Codex Queue. Check the thread in Codex before retrying.'
      : 'Could not read Codex Queue.',
  );
}
const confirmations = new Map<string, { digest: string; value: Promise<WorkspaceReply> }>();
async function continueThread(
  wire: Reader,
  thread: ThreadEntry,
  models: CodexModel[],
  input: Extract<Open, { action: 'continue' }>,
): Promise<WorkspaceReply> {
  const { threadId, model, cwd, text, requestId } = input;
  const sending = input.dispatch?.mode === 'send';
  const unsent = (r: WorkspaceReply): WorkspaceReply => sending ? { ...r, notSubmitted: true } : r;
  if (
    // A detached reader can omit the model. Queue does not select or start one.
    (input.dispatch?.mode === 'queue'
      ? !!model && !!thread.model && model !== thread.model
      : !model || (!sending && thread.model !== model)) ||
    thread.cwd !== cwd ||
    (!input.dispatch && !models.some((m) => m.model === model && !m.hidden))
  ) {
    return unsent(fail('unverifiable', 'The original workspace or model changed or is unavailable. Nothing was sent.'));
  }
  const digest = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const prev = confirmations.get(requestId);
  if (prev) return prev.digest === digest ? prev.value : invalid();
  const latest = await listTurns(wire, {
    threadId,
    itemsView: 'summary',
    limit: 1,
    sortDirection: 'desc',
  });
  if (!Array.isArray(latest.data)) return unsent(invalid());
  const current = record(latest.data[0]),
    intent = input.dispatch;
  if (intent && (current.id ?? null) !== intent.latest)
    return unsent(fail('unverifiable', 'The latest turn changed. Review it before continuing.'));
  const steering = intent?.mode === 'steer';
  const queuing = intent?.mode === 'queue';
  const inFlight = thread.busy || current.status === 'inProgress' || uncertainTurn(current);
  if (steering && !inFlight) return fail('unavailable', 'The selected turn has ended. Nothing was sent.');
  if (!steering && !queuing && inFlight)
    return unsent(fail('busy', 'This thread is active. Your message is unsent. Wait for the current turn.'));
  const concurrent = confirmations.get(requestId);
  if (concurrent) return concurrent.digest === digest ? concurrent.value : invalid();
  let possibleWrite = false;
  const dispatch = withDelivery(input, thread, models, async (options): Promise<WorkspaceReply> => {
    const picture = intent?.mode === 'queue' ? intent.image : undefined;
    if (picture) {
      const bytes = Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64');
      const magic = Buffer.from(picture.startsWith('data:image/png') ? '89504e470d0a1a0a' : 'ffd8ff', 'hex');
      if (!bytes.subarray(0, magic.length).equals(magic))
        return fail('unverifiable', 'Invalid screenshot. Reattach a PNG or JPEG. Nothing was submitted.');
    }
    const message = {
      threadId,
      clientUserMessageId: requestId,
      input: [{ type: 'text', text, text_elements: [] }, ...(picture ? [{ type: 'image', url: picture }] : [])],
    };
    if (queuing) {
      // This API records a future submission. Never use turn/start, resume or steer as a fallback.
      try {
        const response = await wire.request<{ queuedSubmission?: unknown }>('thread/queue/add', message);
        const item = record(response.queuedSubmission);
        if (
          !str(item.id) ||
          item.clientUserMessageId !== requestId ||
          !matchesInput(item.input, text, picture) ||
          (item.threadId != null && item.threadId !== threadId)
        )
          return fail('unverifiable', 'Codex Queue returned an unmatched receipt. Check Codex before retrying.');
        return {
          status: 'queued',
          thread,
          submissionId: str(item.id),
          screenshotAttached: !!picture,
          message: picture
            ? 'Codex Queue verified the message and screenshot. Delivery pending.'
            : 'Codex Queue accepted your message. Pending in Codex, with no change to the active turn.',
        };
      } catch (error) {
        return queueFailure(error, true);
      }
    }
    let turnId: string;
    const delivered = (source: 'history' | 'event'): WorkspaceReply => ({
      status: 'delivered',
      thread,
      turnId,
      deliveryReceipt: { host: thread.host, threadId, turnId, requestId, source },
      message: steering
        ? 'Codex Steer delivered and verified in the active turn.'
        : 'Delivered. Verified the user message in Codex.',
    });
    // Newly started threads may stream the committed user item before listTurns sees it.
    // Subscribe before writing, and require matching IDs and complete input.
    const observedTurns = new Set<string>();
    let notify!: () => void;
    const committed = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const hasReceipt = () => observedTurns.has(turnId) && (steering || current.id !== turnId);
    const observed = (m: import('./codex-wire').WireMessage) => {
      if (m.method !== 'item/completed') return;
      const p = record(m.params),
        item = record(p.item);
      if (
        p.threadId === threadId &&
        typeof p.turnId === 'string' &&
        item.type === 'userMessage' &&
        (item.clientId ?? item.clientUserMessageId) === requestId &&
        matchesInput(item.content, text)
      ) {
        observedTurns.add(p.turnId);
        if (hasReceipt()) notify();
      }
    };
    wire.listeners?.add(observed);
    try {
      if (steering) {
        try {
          const receipt = await wire.request<{ turnId: string }>('turn/steer', {
            ...message,
            expectedTurnId: intent.latest,
          });
          if (receipt.turnId !== intent.latest)
            return fail('unverifiable', 'Could not verify the intended turn. Check Codex before retrying.');
          turnId = receipt.turnId;
        } catch (err) {
          const cause = record(record(err).cause);
          if (
            /not loaded|not found|no active|not active|expected turn|does not match|no running|not running|unknown thread|not in progress/i.test(
              str(cause.message),
            )
          )
            return fail(
              'unavailable',
              'This Codex connection cannot steer that turn. Use the active Codex window. No other action was taken.',
            );
          if (/unauthorized|permission denied|access denied/i.test(str(cause.message))) return denied();
          return fail('unverifiable', 'Steer was not confirmed. Check the active Codex window before retrying.');
        }
      } else {
        const selected = options.model || model;
        const resumed = await wire.request<{
          thread: { id: string; status?: { type: string } };
          model: string;
          cwd: string;
        }>('thread/resume', {
          threadId,
          model: selected,
          cwd,
          excludeTurns: true,
          allowProviderModelFallback: false,
          ...(intent ? { sandbox: options.access, approvalPolicy: 'on-request' } : { environments: [] }),
        });
        if (resumed.thread?.id !== threadId || resumed.cwd !== cwd || resumed.model !== selected) return invalid();
        if (resumed.thread.status?.type === 'active') return fail('busy', 'Codex is busy. Nothing was sent.');
        if (
          intent &&
          record(record(resumed).sandbox).type !==
            (options.access === 'workspace-write' ? 'workspaceWrite' : 'readOnly')
        )
          return fail('unverifiable', 'Codex did not confirm the requested access. Nothing was sent.');
        if (intent?.mode === 'send' && intent.voice) {
          try {
            if (!await reserveVoiceSend(input)) {
              possibleWrite = true; // The prior submission may already be in Codex.
              return fail(
                'unverifiable',
                'That exact voice message was recently attempted here. No new turn was started. Check the thread for the earlier result.',
              );
            }
          } catch {
            return fail(
              'unverifiable',
              'Cannot safely track retries for this voice request. Nothing sent. Use the thread widget.',
            );
          }
        }
        try {
          possibleWrite = true;
          const delivery = await wire.request<{ turn: { id: string; status: string } }>('turn/start', {
            ...message,
            ...(intent
              ? {
                  model: selected,
                  effort: options.effort,
                  serviceTierForTurn: options.speed,
                  approvalPolicy: 'on-request',
                  sandboxPolicy:
                    options.access === 'read-only'
                      ? { type: 'readOnly', networkAccess: false }
                      : {
                          type: 'workspaceWrite',
                          writableRoots: [cwd],
                          networkAccess: false,
                          excludeTmpdirEnvVar: true,
                          excludeSlashTmp: true,
                        },
                }
              : { environments: [] }),
          });
          turnId = delivery.turn?.id;
          if (!turnId || ['failed', 'interrupted'].includes(delivery.turn.status)) throw Error();
        } catch (error) {
          const code = record(record(error).cause).code;
          if (sending && (code === -32602 || code === -32601)) {
            possibleWrite = false;
            if (intent?.mode === 'send' && intent.voice) await releaseRejectedSend(input);
            return fail('unavailable', 'Codex rejected the turn request. Check the thread settings and retry. Nothing sent.');
          }
          return fail('unverifiable', 'Delivery could not be confirmed. Check this conversation before retrying.');
        }
      }
      // Wake immediately on an exact event, even during a slow history read
      // or backoff. Only retry the read. Never replay turn/start or turn/steer.
      const deadline = Date.now() + 4100;
      for (const delay of wire.listeners ? [0, 90, 180, 340, 600, 1050, 1600] : [0, 100, 300]) {
        if (delay) await Promise.race([committed, new Promise((done) => setTimeout(done, delay))]);
        if (hasReceipt()) return delivered('event');
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        try {
          const check = await Promise.race([
            committed,
            listTurns(wire, { threadId, itemsView: 'full', sortDirection: 'desc', limit: 4 }, remaining),
          ]);
          if (hasReceipt()) return delivered('event');
          if (!check) break;
          const turn = check.data.map(record).find((item) => item.id === turnId);
          if (!turn || !Array.isArray(turn.items) || (!steering && turnId === current.id)) continue;
          const exact = turn.items.map(record).filter((item) => {
            if (item.type !== 'userMessage' || !matchesInput(item.content, text)) return false;
            const client = item.clientId ?? item.clientUserMessageId;
            // Some hosts omit client IDs. The exact newly issued turn plus its
            // complete user message may identify a send, never an in-turn steer.
            return client === requestId || (!steering && client == null);
          });
          if (exact.length === 1) return delivered('history');
        } catch {
          break;
        }
      }
      if (hasReceipt()) return delivered('event');
      return {
        status: 'accepted',
        thread,
        turnId,
        message: steering
          ? 'Steer accepted. Waiting for message verification.'
          : 'Accepted by Codex. Waiting for message verification.',
      };
    } finally {
      wire.listeners?.delete(observed);
    }
  });
  const value = !sending ? dispatch : dispatch.then(
    (reply) => possibleWrite ? reply : unsent(reply),
    (error) => possibleWrite ? fail('unverifiable', 'Check Codex for the original turn before retrying.') : unsent(classify(error)),
  );
  const entry = { digest, value };
  confirmations.set(requestId, entry);
  // Coalesce in-flight calls, then retain the reply only for the retry window.
  const expire = () => {
    setTimeout(() => {
      if (confirmations.get(requestId) === entry) confirmations.delete(requestId);
    }, retryWindow).unref();
  };
  void value.then(expire, expire);
  return value;
}

async function open(
  wire: Reader,
  roots: string[],
  models: CodexModel[],
  host: CodexHost,
  input: Open,
): Promise<WorkspaceReply> {
  const { check, target } = await readExactThread(wire, input.threadId, host, roots);
  if (!target?.cwd) {
    if (check.status === 'not_found') return fail('no_match', 'No matching thread on this host.');
    if (/outside|unauthorized/i.test(check.message)) return denied();
    if (/couldn’t check/i.test(check.message)) return disconnected();
    return invalid();
  }
  const thread = {
    id: input.threadId,
    title: check.name || input.threadId,
    cwd: target.cwd,
    model: target.model || undefined,
    busy: target.busy,
    effort: target.effort,
    projectId: target.projectId,
    projectName: await projectName(wire, roots, target.projectId),
    host,
  };
  if (input.action === 'target') {
    const head = await listTurns(wire, {
      threadId: thread.id,
      itemsView: 'summary',
      sortDirection: 'desc',
      limit: 1,
    });
    if (!Array.isArray(head.data) || (head.data.length && !str(record(head.data[0]).id))) return invalid();
    const state = await controls({ roomId: input.roomId, host, action: 'watch', threadId: thread.id }, models);
    return {
      status: 'verified',
      thread,
      turnId: str(record(head.data[0]).id) || undefined,
      revision: state.revision,
      sendOptions: { ...state.options,
        model: state.options.model ?? thread.model ?? (!head.data.length ? state.initialModel : undefined) },
      message: 'Verified in Codex.',
    };
  }
  if (input.action === 'queueList') return remoteQueue(wire, thread);
  if (input.action === 'queueReceipt') return queueReceipt(wire, thread, input);
  if (input.action === 'controls') return updateControls(input, thread, models);
  if (input.action === 'turns' || input.action === 'turn' || input.action === 'watch') {
    const result = await readTurns(wire, thread, input);
    if (input.action === 'turn' && result.status === 'verified') result.roots = roots;
    if (input.action === 'watch' && result.status === 'verified') {
      result.controls = await controls(input, models);
      if (result.thread && !result.thread.model && result.page?.turns.length === 0 && !result.page.cursor)
        result.thread = { ...result.thread, model: result.controls.initialModel };
    }
    return result;
  }
  if (input.action === 'continue') {
    const r = await continueThread(wire, thread, models, input);
    return { ...r, thread, message: r.message + ' “' + thread.title + '” (' + host + ', ' + thread.id + ').' };
  }
  try {
    const items = await messages(wire, thread.id, input.cursor);
    const history = projectMessages(items.data, thread.cwd);
    return {
      status: 'verified',
      message: history.length ? 'Verified in Codex' : 'Verified thread. No readable messages on this page.',
      thread,
      roots,
      history,
      cursor: items.cursor,
    };
  } catch {
    return { status: 'unverifiable', thread, roots, message: 'Thread verified. Could not retrieve its history.' };
  }
}

export async function workspaceRequest(
  raw: unknown,
  roomId: string,
  connect: Connect = deployed,
  search = publicEvidence,
  listen?: (wire: Reader) => void,
): Promise<WorkspaceReply> {
  const parsed = workspaceCommand.safeParse(raw);
  if (!parsed.success)
    return fail('unverifiable', 'Use a complete thread ID or a valid workspace request. Nothing was sent.');
  const input = parsed.data;
  if (roomId !== input.roomId) return denied();
  if (input.action === 'research') {
    try {
      const r = await search(input.query, AbortSignal.timeout(50000));
      if (!r.sources.length || !r.modelAssessment.citations.length) throw Error();
      return { status: 'sourced', summary: r.modelAssessment.text, sources: r.sources, message: 'Public web findings' };
    } catch (e) {
      return fail(
        'unavailable',
        e instanceof AgentError ? e.message : 'No citable search result was available. No findings were added.',
      );
    }
  }
  if (input.action === 'start' || input.action === 'projects' || input.action === 'move') {
    try {
      return await lifecycle(input, connect);
    } catch (error) {
      const failure = classify(error);
      return {
        ...failure,
        message:
          (input.action === 'move' ? 'Move blocked. The original thread remains in place. ' : '') + failure.message,
      };
    }
  }
  const hosts: CodexHost[] = input.host
    ? [input.host]
    : process.env.PRESENT_CODEX_MACBOOK_SSH
      ? ['mini', 'macbook']
      : ['mini'];
  let failure: WorkspaceReply | undefined;
  for (const host of hosts) {
    let result: WorkspaceReply;
    try {
      result = await connect(host, async (wire, roots, models) => {
        if (input.action === 'watch') listen?.(wire);
        if (input.action === 'file') return files(wire, roots, input);
        if (input.action !== 'list') return open(wire, roots, models, host, input);
        if (!roots[input.root]) return denied();
        const page = await wire.request<Page>(
          'thread/list',
          {
            cwd: roots[input.root],
            limit: 24,
            sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
            ...(input.query && { searchTerm: input.query }),
            ...(input.cursor && { cursor: input.cursor }),
          },
          35000,
        );
        const rows: ThreadEntry[] = page.data
          .map(record)
          .filter(
            (t) =>
              t.cwd === roots[input.root] &&
              !t.ephemeral &&
              !t.archived &&
              typeof t.id === 'string' &&
              /^[a-f0-9-]{36}$/.test(t.id),
          )
          .map((t) => ({
            id: str(t.id),
            title: (str(t.name) || str(t.preview) || str(t.id)).slice(0, 160),
            host,
            cwd: str(t.cwd),
            busy: record(t.status).type === 'active',
          }));
        return {
          status: rows.length ? 'connected' : 'no_match',
          message: rows.length ? 'Connected to Codex' : 'No matching threads in this workspace.',
          rows,
          roots,
          cursor: page.nextCursor || undefined,
        };
      });
    } catch (err) {
      result = classify(err);
    }
    if (result.status === 'no_match' && hosts.length > 1) continue;
    if (result.status === 'disconnected' && hosts.length > 1) {
      failure = result;
      continue;
    }
    return result;
  }
  return failure ?? fail('no_match', 'No matching Codex thread in the connected workspace.');
}

export async function handleCanvasCodex(req: IncomingMessage, res: ServerResponse, roomId: string) {
  if (req.method !== 'POST' || !req.headers['content-type']?.startsWith('application/json'))
    return json(res, 403, denied());
  let data = '';
  req.setEncoding('utf8');
  for await (const c of req) {
    data += c;
    if (data.length > 1_560_000) return json(res, 413, invalid());
  }
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return json(res, 400, invalid());
  }
  const cmd = workspaceCommand.safeParse(raw);
  if (cmd.success && cmd.data.action === 'watch' && cmd.data.roomId === roomId) {
    return streamThread(res, cmd.data.threadId, (listen) =>
      workspaceRequest(raw, roomId, deployed, publicEvidence, listen),
    );
  }
  const result = await workspaceRequest(raw, roomId);
  return json(res, result.status === 'unauthorized' ? 403 : 200, result);
}
