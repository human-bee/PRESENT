import { test } from 'node:test';
import { createRealtimeEvents } from '../src/voice/realtime-events';
import { createVoiceTiming } from '../src/voice/timing';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createThreadConversation } from '../src/threads/conversation';
import { createSpokenRequest } from '../src/voice/spoken-request';
import type { RoomCall } from '../shared/voice-canvas';
import type { CanvasSelection } from '../shared/canvas-commands';
import type { WorkspaceReply } from '../shared/codex-workspace';

const id = randomUUID();
const thread = { id, host: 'mini' as const, title: 'Test', model: 'sol', cwd: '/workspace', busy: false };
const body = 'Inspect tldraw on Chromium.';
const select = (threadId: string, host: 'mini' | 'macbook' = 'mini'): CanvasSelection => ({
  pageId: 'page:test',
  selectedIds: ['shape:widget'],
  objects: [{ id: 'shape:widget', type: 'custom', thread: { host, threadId } }],
});
const widget = select(id);
const prepare = { action: 'followup', delivery: 'prepare', bodySource: 'text', text: body } as const;
const direct = { ...prepare, delivery: 'send' } as const;
const confirm = { action: 'followup', delivery: 'send', bodySource: 'pending' } as const;
const speech = (text: string, selection = widget) => ({ text, id: randomUUID(), selection, at: Date.now() });
function session(status: WorkspaceReply['status'] = 'delivered', wrong = false) {
  let selected: CanvasSelection = widget;
  const posts: Record<string, any>[] = [];
  const conversation = createThreadConversation({
    personal: true,
    current: () => true,
    context: () => ({
      read: () => null,
      selection: () => selected,
      workspace: async () => ({ status: 'verified', threadId: id, host: 'mini', shapeId: 'shape:widget' }),
    }),
    post: async (raw: Record<string, any>) => {
      if (raw.action === 'target') {
        assert.equal(raw.threadId, id);
        assert.equal(raw.host, 'mini');
        return { thread, revision: 3, status: 'verified', message: 'read' };
      }
      assert.equal(raw.action, 'continue');
      posts.push(raw);
      const turnId = randomUUID();
      return {
        thread,
        turnId,
        status,
        message: 'result',
        deliveryReceipt: { threadId: id, turnId, host: 'mini', requestId: wrong ? randomUUID() : raw.requestId },
      };
    },
  });
  return {
    posts,
    conversation,
    select: (s: CanvasSelection) => {
      selected = s;
    },
    call: (args: RoomCall) => conversation(speech('Owner speech', selected), args),
  };
}
test('verified start and direct instruction use the new Mini destination with no repeat required', async () => {
  const f = session();
  f.select({ pageId: widget.pageId, selectedIds: [] });
  await f.call({ action: 'workspace', workspaceCommand: 'start', host: 'mini', projectName: 'PRESENT' });
  const result = await f.call(direct);
  assert.equal(result.status, 'delivered');
  assert.equal(result.sent, true);
  assert.equal(f.posts[0].threadId, id);
  assert.equal(f.posts[0].text, body);
  assert.equal(f.posts[0].host, 'mini');
  assert.equal(f.posts[0].dispatch.latest, null);
  await f.call(direct);
  assert.equal(f.posts.length, 1);
});
test('preview binds body, selected widget, host and request ID once across distinct confirmations', async () => {
  const f = session();
  const draft = await f.call(prepare);
  assert.equal(draft.status, 'pending');
  assert.equal(f.posts.length, 0);
  const result = await f.call(confirm);
  assert.equal(result.status, 'delivered');
  assert.equal(result.requestId, draft.pendingId);
  assert.equal(f.posts[0].text, body);
  assert.equal(f.posts[0].requestId, draft.pendingId);
  assert.equal((await f.call(confirm)).repeat, true);
  f.select(select(randomUUID()));
  assert.equal((await f.call(confirm)).status, 'clarification');
  assert.equal(f.posts.length, 1);
});
test('missing, changed, refused, ambiguous or unauthorized messages cannot submit', async () => {
  const f = session();
  await f.call(confirm);
  await f.call(prepare);
  await f.call({ ...confirm, text: 'different' });
  await f.call({ action: 'followup', delivery: 'cancel' });
  await f.call(confirm);
  for (const s of [select(randomUUID()), select(id, 'macbook'), { pageId: widget.pageId, selectedIds: [] }]) {
    f.select(widget);
    await f.call(prepare);
    f.select(s);
    await f.call(confirm);
  }
  f.select(widget);
  await f.conversation(speech('Yes'), direct, () => false);
  assert.equal(f.posts.length, 0);
});
test('a different canvas object invalidates the original proposal', async () => {
  const f = session();
  await f.call(prepare);
  f.select({
    pageId: widget.pageId,
    selectedIds: ['shape:other'],
    objects: [{ id: 'shape:other', type: 'geo' }],
  });
  const changed = await f.call(confirm);
  assert.equal(changed.status, 'changed');
  assert.ok(changed?.message.includes('does not identify a single Codex'));
  f.select(widget);
  assert.equal((await f.call(confirm)).status, 'clarification');
  assert.equal(f.posts.length, 0);
});
test('a receipt for another request and an accepted turn never count as verified', async () => {
  for (const mode of ['accepted', 'delivered'] as const) {
    const f = session(mode, true);
    const result = await f.call(direct);
    assert.notEqual(result.status, 'delivered');
    assert.equal(result.verified, false);
    await f.call(direct);
    assert.equal(f.posts.length, 1);
  }
});
test('segmented speech stays together and a resolved instruction cannot authorize a later command', () => {
  const input = createSpokenRequest();
  const a = speech('First part');
  const b = { ...speech('second part'), at: a.at + 20037 };
  input.observe(a);
  input.observe({ ...b, text: 'second' });
  input.reply();
  input.observe(b); // Last caption delta arrived after the agent's preamble.
  assert.equal(input.complete(b).text, 'First part second part');
  input.consume(b);
  const next = speech('A new request');
  input.observe(next);
  assert.equal(input.complete(next).text, 'A new request');
  assert.throws(() => input.complete(b));
});

test('agent chooses the action once. Current owner, preview and target checks still run', async () => {
  const f = session();
  assert.equal((await f.conversation(speech('Please investigate the canvas'), direct, () => true)).status, 'delivered');
  assert.equal(f.posts.length, 1);
  const room = createThreadConversation({
    personal: false,
    current: () => true,
    context: () => ({ read: () => null }),
    post: async () => assert.fail('no shared mic posts'),
  });
  assert.equal((await room(speech('Send now'), direct)).status, 'unauthorized');
  const held = session();
  await held.call({ ...prepare, delivery: 'choose' });
  assert.equal((await held.call(confirm)).status, 'clarification');
  assert.equal(held.posts.length, 0);
});

const reference = 'codex://threads/' + randomUUID();
const prompt = 'Compare tldraw.\n\nUse ' + reference + ' for context.';
const settings = { access: 'workspace-write', model: 'gpt-6.3-astra', speed: 'default', effort: 'max' } as const;
const multi: CanvasSelection = { ...widget, selectedIds: [...widget.selectedIds, 'shape:prompt'],
  objects: [...widget.objects!, { id: 'shape:prompt', type: 'text', text: prompt }] };
const selectedBody = { action: 'followup', delivery: 'send', bodySource: 'selection' } as const;

test('a selected widget routes the send and an embedded deep link stays in the exact body', async () => {
  const f = session();
  f.select(multi);
  assert.equal((await f.call(selectedBody)).status, 'delivered');
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].text, prompt);
  assert.equal(f.posts[0].threadId, id);
  const g = session();
  const sent = await g.conversation(speech('Include ' + reference + ' in the investigation'), { ...direct, text: prompt });
  assert.equal(sent.status, 'delivered');
  assert.equal(g.posts[0].text, prompt);
  assert.equal(g.posts[0].threadId, id);
  assert.equal((await g.call({ ...direct, threadId: randomUUID() })).sent, false);
  assert.equal(g.posts.length, 1);
  const h = session();
  h.select({ pageId: multi.pageId, selectedIds: ['shape:prompt'], objects: multi.objects!.slice(1) });
  assert.equal((await h.call(selectedBody)).sent, false);
  assert.equal(h.posts.length, 0);
});

function detached() {
  let time = 0, revision = 0, selected = multi, reject = false;
  const posts: any[] = [];
  const conversation = createThreadConversation({
    context: () => ({ read: () => null, workspace: async () => ({}), selection: () => selected }),
    personal: true, current: () => true, now: () => time,
    post: async (x: any) => {
      posts.push(x);
      assert.equal(x.threadId, id);
      assert.equal(x.host, 'mini');
      const target = { ...thread, model: undefined };
      if (x.action === 'target') return { status: 'verified', message: '', revision, thread: target,
        sendOptions: revision ? settings : { access: 'read-only' } };
      assert.equal(x.action, 'continue');
      assert.equal(x.text, prompt);
      assert.equal(x.model, settings.model);
      assert.equal(x.dispatch.revision, revision);
      if (reject) return { status: 'unverifiable', notSubmitted: true, message: 'Settings changed.' };
      return { status: 'delivered', thread: target, turnId: 'result', message: '',
        deliveryReceipt: { host: 'mini', threadId: id, turnId: 'result', requestId: x.requestId } };
    },
  });
  return { posts, conversation, select(s: CanvasSelection) { selected = s; },
    configure(failure = false) { reject = failure; revision++; },
    advance(ms: number) { time += ms; },
    send: (args: RoomCall) => conversation(speech('An explicit instruction', selected), args, () => true) };
}

test('a confirmed failure retains one exact body across settings changes, new attempts and repeated confirmation', async () => {
  const f = detached();
  const missing = await f.send(selectedBody);
  assert.equal(missing.retryable, true);
  assert.equal(missing.sent, false);
  assert.equal(f.posts.length, 1);
  f.advance(145000);
  f.configure(true);
  const changed = await f.send(confirm);
  assert.equal(changed.notSubmitted, true);
  assert.equal(changed.retryOf, missing.requestId);
  assert.notEqual(changed.requestId, missing.requestId);
  f.configure();
  const [sent, simultaneous] = await Promise.all([f.send(confirm), f.send(confirm)]);
  assert.equal(sent.status, 'delivered');
  assert.equal(sent.retryOf, changed.requestId);
  assert.notEqual(sent.requestId, changed.requestId);
  assert.deepEqual(sent.settings, settings);
  assert.equal(sent.revision, 2);
  assert.ok(!simultaneous.sent || simultaneous.requestId === sent.requestId);
  assert.equal((await f.send(confirm)).repeat, true);
  assert.deepEqual(f.posts.filter(p => p.action === 'continue').map(p => p.requestId), [changed.requestId, sent.requestId]);
});

test('a retained send never follows a changed selection, survives neither cancellation nor expiry', async () => {
  for (const mode of ['selection','cancel','expiry']) {
    const f = detached();
    await f.send(selectedBody);
    f.configure();
    if (mode === 'selection') f.select(select(randomUUID()));
    if (mode === 'cancel') await f.send({ action: 'followup', delivery: 'cancel' });
    if (mode === 'expiry') f.advance(301000);
    assert.equal((await f.send(confirm)).sent, false);
    assert.equal(f.posts.length, 1);
  }
});

test('slow voice delegation binds the actual caption and traces verified IDs without copying text', async () => {
  const f = detached();
  f.configure();
  const spoken = createSpokenRequest();
  let now = 0;
  const timing = createVoiceTiming(() => now);
  const events = createRealtimeEvents({ timing, selection: () => multi, mode: () => 'conversation',
    current: () => true, send() {}, record() {}, status() {}, error(e) { throw e; },
    onInput: spoken.observe,
    execute: async (_tool, _args, _call, s, placement) => f.conversation(spoken.complete((s ?? placement)!), selectedBody, () => true),
  });
  const captionId = 'inputA';
  await events({ type: 'session.input_transcript.delta', event_id: captionId, delta: 'Send the prompt' });
  now = 7200;
  const response = { id: 'responseA' };
  const call = { type: 'response.event', event: { type: 'response.output_item.done', response,
    item: { type: 'function_call', name: 'room_canvas', call_id: 'callA', arguments: JSON.stringify(selectedBody) } } };
  await events({ type: 'response.event', event: { type: 'response.created', response } });
  await events(call);
  await events(call);
  await events({ type: 'response.event', event: { type: 'response.completed', response } });
  events.close();
  assert.equal(f.posts.length, 2);
  const trace = timing.snapshot().at(-1)?.send;
  assert.equal(trace?.captionId, captionId);
  assert.equal(trace?.requestId, f.posts[1].requestId);
  assert.equal(trace?.verified, true);
  assert.equal(trace?.model, settings.model);
  assert.ok(!JSON.stringify(trace).includes(reference));
});

