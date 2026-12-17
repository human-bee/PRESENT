import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { CanvasSelection } from '../shared/canvas-commands';
import { createThreadConversation } from '../src/threads/conversation';
import { threadSelectionIssue, viewerRequest } from '../src/threads/thread-intent';
import { validateRoomCall } from '../shared/action-authority';
import { selectionResult } from '../src/voice/request-context';
import { createCanvasContextSender } from '../src/voice/canvas-context';
import { voiceReceipt } from '../src/voice/context-append';
import { createRealtimeEvents } from '../src/voice/realtime-events';

const id = 'shape:dogfood',
  ref = { host: 'macbook' as const, threadId: randomUUID() };
const object = { id, type: 'custom', thread: ref };
const selected: CanvasSelection = { pageId: 'page:two', selectedIds: [id], objects: [object] };
const question = "Okay, we'll try to go to that widget again. Can you see the thread";
const read = { action: 'look', threadCommand: 'read' } as const;
const speak = (text: string, selection: CanvasSelection = selected) => ({
  id: randomUUID(),
  at: Date.now(),
  selection,
  text,
});
function setup(personal = true, access = true) {
  const seen: unknown[] = [];
  let now = 0;
  const run = createThreadConversation({
    current: () => true,
    personal,
    now: () => now,
    context: () => ({
      read: () => null,
      workspace: access
        ? async (start) => {
            seen.push(start);
            return {
              status: 'verified',
              message: 'Connected',
              ...ref,
              shapeId: id,
              title: 'Dogfooding',
              turnId: 'latest',
              turn: { count: 2, text: 'user · Question\n\nreply · Visible answer' },
            };
          }
        : undefined,
    }),
    post: async () => assert.fail('No second read, posting, or feedback lookup'),
  });
  return {
    run,
    seen,
    expire: () => {
      now += 60000;
    },
  };
}
test('speech question, retries and corrections all read the selected widget without a new selection', async () => {
  const { run, seen } = setup();
  const first = speak(question);
  for (const [speech, args] of [
    [first, read],
    [first, read],
    [speak('I only have one selected'), read],
    [speak('It’s already open'), read],
  ] as const) {
    const result = await run(speech, args);
    assert.equal(result?.status, 'verified');
    assert.equal(result?.turnId, 'latest');
    assert.equal(result?.private, true);
    assert.match(voiceReceipt(result!), /Dogfooding.*Visible answer/s);
  }
  assert.deepEqual(seen, Array(3).fill({ tab: 'threads', command: { id, target: ref, command: { action: 'read' } } }));
});
test('the viewer binds exact IDs and refuses stale or fabricated commands', async () => {
  const { run, seen } = setup();
  assert.deepEqual(viewerRequest(read, selected), { id, target: ref, command: { action: 'read' } });
  assert.throws(() => viewerRequest({ ...read, host: 'mini' }, selected));
  assert.throws(() => viewerRequest({ ...read, target: 'shape:other' }, selected));
  assert.throws(() => validateRoomCall({ ...read, delivery: 'send' }));
  await run(speak(question), read);
  const reset = { ...selected, selectedIds: [], objects: [] };
  assert.equal((await run(speak('Already open', reset), read)).status, 'unavailable');
  assert.equal((await run(speak('Do it again'), { ...read, threadId: randomUUID() })).status, 'unavailable');
  assert.equal(seen.length, 1);
});
test('selection and permission problems are distinct and do not read messages', async () => {
  const { run, seen } = setup();
  const other = { ...object, id: 'shape:other' };
  const empty = { ...selected, selectedIds: [] };
  const card = { ...selected, objects: [{ id, type: 'custom', text: 'Feature Requests' }] };
  const many = { ...selected, selectedIds: [id, other.id], objects: [object, other] };
  for (const [snapshot, reason] of [
    [empty, /Nothing was selected/],
    [card, /does not contain/],
    [many, /Multiple Codex/],
  ] as const) {
    const result = await run(speak(question, snapshot), read);
    assert.equal(result?.status, 'unavailable');
    assert.match(result!.message, reason);
  }
  const incomplete = { ...selected, selectedIds: [id, 'shape:unresolved'] };
  assert.throws(() => viewerRequest(read, incomplete));
  assert.match(threadSelectionIssue(incomplete)!, /unavailable/);
  assert.equal(threadSelectionIssue(selected), undefined);
  assert.equal(seen.length, 0);
  for (const [s, reason] of [
    [setup(false), /personal microphone/],
    [setup(true, false), /owner/],
  ] as const) {
    const reply = await s.run(speak(question), read);
    assert.equal(reply?.status, 'unauthorized');
    assert.match(reply!.message, reason);
    assert.equal(s.seen.length, 0);
  }
});
test('selection metadata names a Codex widget without a passive read or receipt in the voice context', () => {
  let current = selected;
  const sent: string[] = [];
  const context = createCanvasContextSender({
    current: () => true,
    send: (event) => sent.push((event as { content: string }).content),
    provider: () => ({
      selection: () => current,
      read: () => assert.fail('no viewport lookup'),
      recentRequests: () => [{ requestId: randomUUID(), title: 'Blocker report' }],
    }),
  });
  context.publish(true);
  assert.match(selectionResult(selected).message, /Codex thread widget/);
  assert.match(sent[0], /Codex thread widget on MacBook.*threadCommand read/);
  assert.doesNotMatch(sent[0], /Blocker report|Visible answer|Dogfooding/);
  assert.ok(Buffer.byteLength(sent[0]) <= 480);
  current = { ...selected, objects: [{ ...object, thread: { ...ref, host: 'mini' } }] };
  context.publish(true);
  assert.match(sent[1], /Mac Mini/);
  current = { ...selected, selectedIds: [], objects: [] };
  context.publish(true);
  assert.doesNotMatch(sent[2], /Codex thread widget/);
});
test('a delegated read can precede a complete caption and stays bound to the original selection', async () => {
  const { run, seen } = setup();
  let selection = selected;
  const events = createRealtimeEvents({
    current: () => true,
    mode: () => 'conversation',
    send: () => {},
    status: () => {},
    record: () => {},
    error: (e) => {
      throw e;
    },
    selection: () => selection,
    execute: async (_, args, id, speech) => speech && run(speech, validateRoomCall(args)),
  });
  await events({ type: 'input_audio_buffer.speech_started' });
  await events({ type: 'session.input_transcript.delta', event_id: 'part1', delta: "Okay, we'll try to go to that " });
  const envelope = { type: 'response.event', delegation_id: 'd' };
  await events({ ...envelope, event: { type: 'response.created', response: { id: 'r' } } });
  await events({
    ...envelope,
    event: {
      type: 'response.output_item.done',
      response: { id: 'r' },
      item: { type: 'function_call', name: 'room_canvas', call_id: 'read', arguments: JSON.stringify(read) },
    },
  });
  selection = { ...selected, selectedIds: [], objects: [] };
  await new Promise((res) => setTimeout(res, 80));
  await events({
    type: 'session.input_transcript.delta',
    event_id: 'part2',
    delta: 'widget again. Can you see the thread?',
  });
  await events({ ...envelope, event: { type: 'response.completed', response: { id: 'r' } } });
  events.close();
  assert.deepEqual(seen, [{ tab: 'threads', command: { id, target: ref, command: { action: 'read' } } }]);
});
