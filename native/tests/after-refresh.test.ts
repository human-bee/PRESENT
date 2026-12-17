import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createRealtimeEvents } from '../src/voice/realtime-events';
import { safeVoiceSend, voiceReceipt, fitHint } from '../src/voice/context-append';
import { createThreadConversation } from '../src/threads/conversation';
import type { CanvasSelection } from '../shared/canvas-commands';
import type { WorkspaceReply } from '../shared/codex-workspace';
import { workspaceRequest } from '../server/agents/canvas-codex';
const threadId = randomUUID(),
  host = 'macbook' as const;
const thread = { id: threadId, host, cwd: '/test', title: 'PRESENT Dogfooding Feature Requests', busy: true };
const widget: CanvasSelection = {
  pageId: 'page:p',
  selectedIds: ['shape:w'],
  objects: [{ type: 'custom', id: 'shape:w', thread: { threadId, host } }],
};
const image =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const draft = {
  boardId: 'shape:b',
  id: randomUUID(),
  text: 'The actual saved report\n\nOriginal reproduction steps.',
  attachmentId: 'capture',
};

test('voice hints fit the service cap for long multilingual replies and recover from a rejected update', async () => {
  const sent: any[] = [],
    notices: string[] = [];
  const send = safeVoiceSend(
    (value) => sent.push(value),
    (message) => notices.push(message),
  );
  for (const text of ['a', '🔎', '漢字', '\n\\"', 'é']) {
    send({ type: 'session.thinking.append', content: text.repeat(4000) });
    const hint = sent.at(-1).content;
    assert.ok(Buffer.byteLength(hint) <= 480);
    assert.ok(!hint.includes('\uFFFD'));
  }
  const long = 'x'.repeat(11000);
  assert.match(voiceReceipt({ message: 'ok', turn: { text: long, latest: { text: 'final reply' } } }), /final reply/);
  send({ type: 'response.item.create', item: { output: long } });
  assert.equal(sent.at(-1).item.output, long);
  assert.equal(fitHint('a'), 'a');
  const events = createRealtimeEvents({
    current: () => true,
    mode: () => 'conversation',
    execute: async () => ({}),
    send,
    record: () => {},
    status: () => {},
    error: (e) => {
      throw e;
    },
    warning: (message) => notices.push(message),
  });
  await events({ type: 'error', error: { message: 'Context append text must not exceed 500 tokens.' } });
  assert.equal(events.snapshot().dispatching, true);
  assert.equal(notices.length, 1);
  events.close();
});

test('after refresh a connecting widget uses exact authorized history, with independent speaker and permission failures', async () => {
  const posts: object[] = [];
  const run = (
    personal: boolean,
    view: WorkspaceReply | { status: 'unavailable'; state: string; message: string },
    access = true,
  ) => {
    const conversation = createThreadConversation({
      personal,
      current: () => true,
      context: () => ({ read: () => null, workspace: access ? async () => view : undefined }),
      post: async (cmd) => {
        posts.push(cmd);
        return {
          status: 'verified',
          thread,
          message: 'OK',
          page: { turns: [{ id: 'turn-8', items: [{ id: 'p', kind: 'reply', text: 'Verified latest.' }] }] },
        };
      },
    });
    return conversation({text:'Summarize this turn.',at:0,id:randomUUID(),selection:widget},{action:'look',threadCommand:'read'});
  };
  const cold = { status: 'unavailable' as const, state: 'connecting', message: 'Connecting' };
  const reply = await run(true, cold);
  assert.equal(reply?.turnId, 'turn-8');
  assert.match(reply!.message, /Verified latest/);
  assert.match((await run(false, cold))!.message, /personal microphone/i);
  assert.match((await run(true, cold, false))!.message, /owner/);
  assert.equal((await run(true, { status: 'unauthorized', message: 'Access denied.' }))!.status, 'unauthorized');
  assert.deepEqual(posts, [{ action: 'turns', host, threadId }]);
});

test('queue that as next message retains the saved attachment, not the guessed tool wording, and handles a missing model', async () => {
  let submit = 0,
    record = 0;
  const conversation = createThreadConversation({
    personal: true,
    current: () => true,
    context: () => ({
      read: () => null,
      workspace: async () => assert.fail('should not navigate'),
      savedRequests: {
        resolve: () => ({ draft, remembered: true }),
        current: () => true,
        edit: () => assert.fail('no edit'),
        screenshot: () => image,
        record: (d, to, receipt) => {
          record++;
          assert.equal(receipt, 'receipt');
          assert.equal(d.id, draft.id);
          assert.equal(to.threadId, threadId);
          return true;
        },
      },
    }),
    post: async (cmd: any) => {
      assert.equal(cmd.host, host);
      assert.equal(cmd.threadId, thread.id);
      if (cmd.action === 'target')
        return { thread, revision: 0, turnId: 'busy', message: 'Verified', status: 'verified' };
      submit++;
      assert.equal(cmd.action, 'continue');
      assert.equal(cmd.requestId, draft.id);
      assert.equal(cmd.text, draft.text);
      assert.deepEqual(cmd.dispatch, { mode: 'queue', image, latest: 'busy', revision: 0 });
      return { status: 'queued', thread, submissionId: 'receipt', screenshotAttached: true, message: 'OK' };
    },
  });
  const speech = {
    id: randomUUID(),
    at: 0,
    text: 'Okay, queue that as the next message in the Codex thread widget for dog food.',
    selection: widget,
  };
  const [a, b] = await Promise.all([
    conversation(speech,{action:'followup',delivery:'queue',bodySource:'saved'}),
    conversation(speech,{action:'followup',delivery:'queue',bodySource:'saved'}),
  ]);
  assert.equal(a?.status, 'queued');
  assert.equal(a?.screenshotAttached, true);
  assert.equal(b, a);
  assert.equal(submit, 1);
  assert.equal(record, 1);
});

test('queue and delivery receipts require the same screenshot, message and client ID', async () => {
  const roomId = 'c'.repeat(32),
    text = draft.text,
    requestId = randomUUID();
  let phase = 'queue',
    content: any[] = [],
    adds = 0;
  const ask = (command: object) =>
    workspaceRequest({ roomId, host, threadId, ...command }, roomId, async (_, use) =>
      use(
        {
          request: async <T>(method: string, args: any) => {
            let value: object;
            if (method === 'thread/read') value = { thread: { ...thread, name: thread.title, model: null } };
            else if (method === 'thread/turns/list')
              value = {
                data: [
                  {
                    id: 'active',
                    status: 'inProgress',
                    items: [{ type: 'userMessage', clientId: requestId, content }],
                  },
                ],
              };
            else if (method === 'thread/queue/add') {
              adds++;
              content = args.input;
              assert.equal(content[1].url, image);
              value = { queuedSubmission: { id: 'pending', ...args } };
            } else if (method === 'thread/queue/list')
              value = {
                data: phase === 'queue' ? [{ id: 'pending', clientUserMessageId: requestId, input: content }] : [],
              };
            else return assert.fail('Unexpected ' + method);
            return value as T;
          },
        },
        [thread.cwd],
        [],
      ),
    );
  const cmd = {
    action: 'continue',
    approved: true,
    requestId,
    text,
    cwd: thread.cwd,
    dispatch: { mode: 'queue', image, revision: 0, latest: 'active' },
  };
  assert.equal((await ask(cmd)).screenshotAttached, true);
  const check = { action: 'queueReceipt', requestId, submissionId: 'pending', text, image };
  assert.equal((await ask(check)).status, 'queued');
  phase = 'delivered';
  const delivered = await ask(check);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.screenshotAttached, true);
  content = content.slice(0, 1);
  assert.equal((await ask(check)).status, 'unverifiable');
  assert.equal((await ask({ ...check, requestId: randomUUID() })).status, 'unverifiable');
  assert.equal(adds, 1);
});
