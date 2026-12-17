import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { CanvasSelection } from '../shared/canvas-commands';
import type { WorkspaceReply } from '../shared/codex-workspace';
import { createThreadConversation } from '../src/threads/conversation';
import type { RoomCall } from '../shared/voice-canvas';
const follow = (delivery: RoomCall['delivery'], text?: string): RoomCall => ({ action: 'followup', delivery, text });
const confirmHold = follow('confirm_hold');

const threadId = randomUUID(),
  host = 'macbook' as const,
  turnId = 'active-turn';
const thread = {
  id: threadId,
  host,
  title: 'PRESENT Dogfooding Feature Requests',
  busy: true,
  cwd: '/workspace',
  model: 'example',
};
const link = 'codex://threads/' + threadId;
const selection = (object: NonNullable<CanvasSelection['objects']>[number]): CanvasSelection => ({
  pageId: 'page:test',
  selectedIds: [object.id],
  objects: [object],
});
const pasted = selection({ id: 'shape:link', type: 'text', text: link });
const widget = selection({ id: 'shape:widget', type: 'custom', thread: { threadId, host } });
const verified = { status: 'verified', revision: 4, thread, turnId, message: 'Verified' } as const;

function session(read: WorkspaceReply = verified, personal = true) {
  let time = 1;
  const requests: any[] = [],
    holds: any[] = [];
  const process = createThreadConversation({
    personal,
    current: () => true,
    now: () => time,
    context: () => ({
      read: () => null,
      workspace: async () => ({ status: 'unavailable', state: 'connecting', message: 'Connecting' }),
      fileFeatureRequest: async (input, _ids, selection, reviewed) => {
        assert.equal(input.mode, 'queue');
        holds.push({ input, selection, reviewed });
        return {
          status: 'queued',
          sent: false,
          requestId: reviewed?.holdId,
          copyableText: input.text,
          message: 'Held. Nothing sent.',
          approvalRequired: true,
          destination: { threadId, host },
        };
      },
    }),
    post: async (input: any) => {
      requests.push(input);
      if (input.action === 'turns') return read;
      if (input.action === 'target') return verified;
      assert.equal(input.action, 'continue');
      assert.equal(input.approved, true);
      return { ...verified, status: input.dispatch.mode === 'queue' ? 'queued' : 'accepted', submissionId: 'receipt' };
    },
  });
  return {
    requests,
    holds,
    expire: () => {
      time += 121000;
    },
    say: (
      text: string,
      selection: CanvasSelection | null = null,
      args: RoomCall = { action: 'look', threadCommand: 'read' },
      id: string = randomUUID(),
    ) => process({ text, selection, id, at: time }, args),
  };
}

test('one exact pending item on repeated voice confirmation, even after deselection, concurrent calls or a suggested send', async () => {
  const s = session();
  const question = await s.say(
    ', queue a follow-up to the selected thread saying, keep the voice badge small',
    pasted,
    follow('choose', 'keep the voice badge small'),
  );
  assert.equal(question?.status, 'clarification');
  assert.match(question!.message, /Codex Queue.*Hold for review/);
  assert.equal(question?.draft, 'keep the voice badge small');
  assert.equal(s.holds.length, 0);
  const other = selection({ id: 'shape:b', type: 'text', text: 'codex://threads/' + randomUUID() });
  const [first, retry, copy] = await Promise.all([
    s.say('I confirm.', null, confirmHold, 'first'),
    s.say('I confirm', other, confirmHold),
    s.say('I confirm', null, confirmHold, 'first'),
  ]);
  assert.equal(first?.status, 'held');
  assert.equal(first?.requestId, question?.pendingId);
  assert.equal(first?.sent, false);
  assert.equal(retry?.repeat, true);
  assert.equal(first?.requestId, retry?.requestId);
  assert.deepEqual(copy, first);
  assert.equal(s.holds.length, 1);
  const { input, selection: old, reviewed } = s.holds[0];
  assert.deepEqual(old, pasted);
  assert.equal(input.route, link);
  assert.equal(input.text, question?.draft);
  assert.deepEqual(reviewed, { host, holdId: question?.pendingId });
  assert.deepEqual(s.requests, [{ action: 'target', threadId }]);
});

test('explicit choices use different App Server operations pinned to the selected widget and inspected turn', async () => {
  for (const mode of ['queue', 'steer', 'send'] as const) {
    const s = session();
    const r = await s.say('Codex App Server ' + mode, widget, follow(mode, 'Keep the existing ID.'));
    assert.equal(r?.status, mode === 'queue' ? 'queued' : 'accepted');
    assert.equal(s.holds.length, 0);
    assert.deepEqual(
      s.requests.map((a) => a.action),
      ['target', 'continue'],
    );
    const cmd = s.requests[1];
    assert.deepEqual(cmd.dispatch, { mode, latest: turnId, revision: 4 });
    assert.equal(cmd.host, host);
    assert.equal(cmd.threadId, threadId);
    assert.equal(cmd.text, 'Keep the existing ID.');
    await s.say('I confirm', null, confirmHold);
    assert.equal(s.requests.length, 2);
  }
  const s = session();
  const pending = await s.say('Queue in this Codex thread: Fix the menu.', widget, follow('choose', 'Fix the menu.'));
  assert.equal(pending?.status, 'clarification');
  await s.say('Codex Queue.', null, follow('queue'));
  assert.equal(s.requests[1].dispatch.mode, 'queue');
  assert.equal(s.requests[1].text, pending?.draft);
  assert.equal(s.holds.length, 0);
});

test('no send on expired, cancelled, conflicting, missing-body or shared microphone commands', async () => {
  for (const stop of ['cancel', 'expire']) {
    const s = session();
    await s.say('Queue a follow-up: Fix the menu.', pasted, follow('choose', 'Fix the menu.'));
    if (stop === 'cancel') await s.say('Cancel', null, follow('cancel'));
    else s.expire();
    await s.say('I confirm', null, confirmHold);
    assert.equal(s.requests.length, 1);
    assert.equal(s.holds.length, 0);
  }
  const s = session();
  assert.equal((await s.say('Codex Queue', widget, follow('queue'))).status, 'clarification');
  await s.say('I confirm', null, confirmHold);
  assert.equal(s.requests.length, 1);
  assert.equal(s.holds.length, 0);
  const invalid = await s.say('Steer', widget, { ...follow('steer', 'Do this.'), threadId: randomUUID() });
  assert.equal(invalid?.status, 'unavailable');
  assert.equal(s.requests.length, 1);
  const shared = session(verified, false);
  assert.equal((await shared.say('Codex Queue: hello', widget, follow('queue', 'hello'))).status, 'unauthorized');
  assert.equal(shared.requests.length, 0);
});

test('summaries read the selected widget through the private viewer, omit tools and never consult receipts or write the canvas', async () => {
  const s = session({
    ...verified,
    page: {
      turns: [
        {
          id: turnId,
          items: [
            { id: 'a', kind: 'user', text: 'latest question' },
            { id: 'tool', kind: 'tool', text: 'private tool output' },
            { id: 'b', kind: 'reply', text: 'reply' },
          ],
        },
        { id: 'old', items: [{ id: 'old', kind: 'user', text: 'unrelated' }] },
      ],
    },
  });
  const question = 'Present, summarize the latest turn in the selected Codex thread widget.';
  const result = await s.say(question, widget);
  assert.equal(result?.turnId, turnId);
  assert.match(result!.message, /latest question.+reply/);
  assert.doesNotMatch(result!.message, /private tool output|unrelated/);
  assert.deepEqual(result?.messages, [
    { role: 'user', text: 'latest question', truncated: false },
    { role: 'reply', text: 'reply', truncated: false },
  ]);
  assert.deepEqual(s.requests, [{ action: 'turns', host, threadId }]);
  for (const other of [pasted, null, selection({ id: 'shape:requests', type: 'custom', text: 'Feature Requests' })]) {
    assert.equal((await s.say(question, other))?.status, 'unavailable');
  }
  assert.equal(s.requests.length, 1);
  assert.equal(s.holds.length, 0);
  for (const status of ['unauthorized', 'unavailable', 'disconnected', 'no_match'] as const) {
    const r = await session({ status, message: 'Viewer denied.' }).say(question, widget);
    assert.equal(r?.status, status);
    assert.equal(r?.messages, undefined);
    assert.match(r!.message, /unavailable/);
  }
  assert.equal(
    (await session({ ...verified, thread: { ...thread, host: 'mini' } }).say(question, widget))?.status,
    'unverifiable',
  );
  assert.equal((await session({ ...verified, page: { turns: [] } }).say(question, widget))?.status, 'unavailable');
});
