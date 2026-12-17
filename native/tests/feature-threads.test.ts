import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {matchesRequest} from '../shared/feature-request';
import { resolveVoiceCanvas, voiceFeaturePlan } from '../src/voice/canvas-tool';
import { getFeatureHistory, submitFeatureRequest, verifyFeatureRequests } from '../server/agents/feature-requests';
import { readFeatureThread } from '../server/agents/feature-threads';
import type { CodexWire } from '../server/agents/codex-wire';
import type { sendFeatureRequestToCodex } from '../server/agents/codex';

test('voice chooses a route from search, while lookup cannot become delivery', () => {
  const id = randomUUID();
  const speech = 'Send a follow-up to that Codex thread.';
  const plan = (args: object, words: string) => voiceFeaturePlan(
    resolveVoiceCanvas({action:'feature_request',...args},null).args,words);
  const search = plan({ featureMode: 'search', query: 'compact' }, speech);
  assert.equal(search.mode, 'search');
  assert.equal(search.background, true);
  const send = { featureMode: 'send', text: 'Same problem on mobile.', featureRoute: id };
  assert.equal(plan(send, speech).route, id);
  assert.equal(plan({ ...send, featureRoute: 'new' }, 'File a new feature request.').route, 'new');
  assert.equal(plan({ featureMode: 'verify', query: id }, 'Send this draft.').mode, 'verify');
  assert.equal(plan({ featureMode: 'list' }, speech).mode, 'list');
  assert.deepEqual(plan({ featureMode: 'batch', featureRoutes: ['new', id] }, 'Send the saved drafts together.').routes, ['new', id]);
  assert.equal(plan({ ...send, featureRoute: 'new' }, 'File a feature request about follow-up messages.').route, 'new');
  for (const q of ['button', 'iPad', id]) assert.ok(matchesRequest(q, 'Button spacing', 'On the iPad', id));
});

test('Codex must independently confirm the thread, turn and original user message', async () => {
  const entry = { requestId: randomUUID(), sessionId: randomUUID(), digest: 'example', text: 'Spacing', submittedAt: 1,
    receipt: { status: 'submitted' as const, threadId: randomUUID(), turnId: randomUUID(), screenshotAttached: false } };
  const read = (userId: string, threadId = entry.receipt.threadId, role = 'userMessage') => readFeatureThread({
    request: async (method: string, args: { cursor?: string }) => {
      if (method === 'thread/read') return { thread: { id: threadId, status: { type: 'idle' } } };
      assert.equal(method, 'thread/turns/list');
      if (!args.cursor) return { data: [], nextCursor: 'older' };
      return { data: [{ id: entry.receipt.turnId, status: 'completed',
        items: [{ type: role, content: [{ type: 'text', text: 'Request ID ' + userId }] }] }] };
    },
  } as unknown as Pick<CodexWire, 'request'>, entry);
  assert.equal((await read(entry.requestId)).check.status, 'verified');
  assert.equal((await read(randomUUID())).check.status, 'mismatch');
  assert.equal((await read(entry.requestId, randomUUID())).check.status, 'mismatch');
  assert.equal((await read(entry.requestId, undefined, 'agentMessage')).check.status, 'mismatch');
  const unavailable = await readFeatureThread({ request: async () => { throw new Error('Offline'); } }, entry);
  assert.equal(unavailable.check.status, 'unavailable');
});

test('follow-ups stay in the same owned thread, queue once and retain failed messages', async t => {
  const root = mkdtempSync(join(tmpdir(), 'present-requests-'));
  const original = process.env.PRESENT_DATA_DIRECTORY;
  process.env.PRESENT_DATA_DIRECTORY = root;
  t.after(() => {
    if (original === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = original;
    rmSync(root, { recursive: true, force: true });
  });
  const scope = { roomId: 'a'.repeat(32), ownerKey: randomUUID() };
  const parent = { requestId: randomUUID(), sessionId: randomUUID() };
  const threadId = randomUUID();
  const calls: (string | undefined)[] = [];
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const send: typeof sendFeatureRequestToCodex = async (prompt, _image, _sessionId, _id, follow) => {
    calls.push(follow?.entry?.receipt.threadId ?? follow?.direct?.threadId);
    if (follow) { await wait; follow.beforeDispatch(); }
    if (prompt.includes('Failure fixture')) throw new Error('Disconnected');
    return { status: 'submitted', threadId, turnId: randomUUID(), screenshotAttached: false };
  };
  const file = (args: object) => submitFeatureRequest({ ...scope, ...args }, 'http://localhost', send);
  await file({ ...parent, text: 'Compact controls', title: 'Toolbars' });
  const job = { requestId: randomUUID(), sessionId: randomUUID(), text: 'Also on phone', followUpTo: parent };
  const queued = await file(job);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.destination?.threadId, threadId);
  assert.equal((await file(job)).status, 'queued');
  await assert.rejects(file({ ...job, text: 'Edited' }), /different/);
  await assert.rejects(file({ ...job, requestId: randomUUID(), sessionId: randomUUID(), ownerKey: randomUUID() }), /unavailable/);
  const failed = { ...job, requestId: randomUUID(), text: 'Failure fixture' };
  await file(failed);
  assert.deepEqual(calls, [undefined, threadId]);
  assert.deepEqual(getFeatureHistory({ ...scope, ownerKey: randomUUID() }), []);
  await assert.rejects(verifyFeatureRequests({ ...scope, ownerKey: randomUUID(), requests: [parent] }), /unavailable/);
  release();
  const history = () => getFeatureHistory(scope);
  for (let i = 0; i < 40 && history().some(row => row.status === 'queued'); i++) await delay(10);
  const delivered = history().find(row => row.requestId === job.requestId);
  assert.equal(delivered?.receipt?.threadId, threadId);
  assert.equal(delivered?.destination?.title, 'Toolbars');
  assert.equal(history().find(row => row.requestId === failed.requestId)?.status, 'failed');
  assert.equal((await file(job)).status, 'submitted');
  assert.equal((await file(failed)).status, 'failed');
  assert.deepEqual(calls, [undefined, threadId, threadId]);
});

test('exact link conflicts block routing and lookup cannot send',()=>{
  const link = 'codex://threads/' + randomUUID();
  const selected = { pageId: 'page:p', selectedIds: ['shape:x'], objects: [{ id: 'shape:x', type: 'text', text: link }] };
  const args = { mode: 'send', route: 'new', text: 'Smaller icons' };
  const words = 'Queue a follow-up to the selected Codex thread.';
  assert.throws(()=>voiceFeaturePlan(args,words,selected),/differs/);
  assert.equal(voiceFeaturePlan({mode:'verify'},words,selected).query,link);
  assert.equal(voiceFeaturePlan({mode:'send',text:'Smaller icons'},words,selected).route,link);
  assert.throws(()=>voiceFeaturePlan({...args,route:'codex://threads/'+randomUUID()},words,selected));
  assert.throws(()=>voiceFeaturePlan(args,'Queue a follow-up to codex://threads/incomplete.'),/invalid/);
  assert.throws(()=>voiceFeaturePlan(args,'Send to '+link+' and codex://threads/'+randomUUID()),/different/);
});

test('direct follow-ups need approval and a matching host and thread, without a prior receipt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'present-direct-'));
  const original = process.env.PRESENT_DATA_DIRECTORY;
  process.env.PRESENT_DATA_DIRECTORY = root;
  t.after(() => {
    if (original === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = original;
    rmSync(root, { recursive: true, force: true });
  });
  const threadId = randomUUID(), host = 'macbook' as const;
  const scope = { roomId: 'b'.repeat(32), ownerKey: randomUUID() };
  const payload = { ...scope, sessionId: randomUUID(), requestId: randomUUID(), text: 'Smaller icons',
    directThread: { threadId, host, authorized: true } };
  const check = { threadId, host, status: 'verified' as const, name: 'Example', message: 'Verified', checkedAt: 1 };
  const direct = { threadId, host, cwd: '/fixture/PRESENT', model: 'fixture' };
  const resolve = async () => ({ check, direct });
  const calls: string[] = [];
  const send: typeof sendFeatureRequestToCodex = async (prompt, _image, _session, _request, follow) => {
    calls.push(follow?.direct?.threadId ?? 'wrong route');
    assert.deepEqual(follow?.direct, direct);
    assert.match(prompt, /Smaller icons/);
    follow!.beforeDispatch();
    return { status: 'submitted', threadId, turnId: randomUUID(), screenshotAttached: false };
  };
  const origin = 'http://localhost';
  assert.deepEqual(getFeatureHistory(scope), []);
  await assert.rejects(submitFeatureRequest({ ...payload, directThread: { ...payload.directThread, authorized: false } }, origin, send, resolve));
  await assert.rejects(submitFeatureRequest(payload, origin, send, async () => ({
    check: { ...check, status: 'unavailable', message: 'Offline' },
  })), /Offline/);
  await assert.rejects(submitFeatureRequest(payload, origin, send, async () => ({
    check, direct: { ...direct, threadId: randomUUID() },
  })), /did not match/);
  assert.deepEqual(calls, []);
  const submit = () => submitFeatureRequest(payload, origin, send, resolve);
  const [job] = await Promise.all([submit(), submit()]);
  assert.equal(job.status, 'queued');
  assert.equal(job.destination?.threadId, threadId);
  assert.equal(job.destination?.host, host);
  for (let i = 0; i < 40 && !getFeatureHistory(scope)[0]?.receipt; i++) await delay(10);
  const [row] = getFeatureHistory(scope);
  assert.equal(row.receipt?.threadId, threadId);
  assert.equal(row.receipt?.destination?.host, host);
  assert.equal((await submit()).status, 'submitted');
  await assert.rejects(submitFeatureRequest({ ...payload, directThread: { ...payload.directThread, host: 'mini' } }, origin, send, resolve), /different/);
  assert.deepEqual(calls, [threadId]);
});
