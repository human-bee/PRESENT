import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID as uid } from 'node:crypto';
import { workspaceRequest } from '../server/agents/canvas-codex';
import { createThreadConversation } from '../src/threads/conversation';
import type { SavedRequest } from '../src/requests/saved-command';
import type { RoomCall } from '../shared/voice-canvas';
const queue: RoomCall = { action: 'followup', delivery: 'queue', bodySource: 'saved' };
const confirmHold: RoomCall = { action: 'followup', delivery: 'confirm_hold' };
const direct = (text: string): RoomCall => ({ ...queue, bodySource: 'text', text });
import type { CanvasSelection } from '../shared/canvas-commands';

const threadId = uid(),
  roomId = uid().replaceAll('-', ''),
  cwd = '/workspace',
  model = 'gpt-6.1-sol';
const thread = {
  id: threadId,
  cwd,
  title: 'PRESENT Dogfooding Feature Requests',
  host: 'macbook' as const,
  busy: true,
  model,
};
const body = 'Blocker report\n\nReproduction: select the card.\nExpected: keep the original.';
const draft: SavedRequest = { id: uid(), boardId: 'shape:board', text: body };
const widget: CanvasSelection = {
  pageId: 'page:1',
  selectedIds: ['shape:thread'],
  objects: [{ type: 'custom', id: 'shape:thread', thread: { host: thread.host, threadId } }],
};
const card: CanvasSelection = { pageId: 'page:1', selectedIds: ['shape:card'], request: draft };

function session(available = true, hasThread = true) {
  const posts: any[] = [],
    changes: any[] = [];
  const process = createThreadConversation({
    personal: true,
    current: () => true,
    context: () => ({
      read: () => null,
      workspace: async () => assert.fail('unexpected command'),
      fileFeatureRequest: async () => assert.fail('unexpected send'),
      savedRequests: {
        resolve: () => ({
          draft: available ? draft : undefined,
          remembered: available,
          thread: hasThread ? { threadId, host: thread.host } : undefined,
        }),
        current: () => available,
        edit: (entry, text) => {
          changes.push({ id: entry.id, text });
          return true;
        },
        record: (entry, destination, receipt) => {
          changes.push({ id: entry.id, destination, receipt });
          return true;
        },
      },
    }),
    post: async (input: any) => {
      posts.push(input);
      if (input.action === 'target')
        return { status: 'verified', thread, revision: 0, turnId: 'running', message: 'Verified' };
      assert.equal(input.action, 'continue');
      assert.equal(input.dispatch.mode, 'queue');
      assert.equal(input.dispatch.latest, 'running');
      return { status: 'queued', thread, submissionId: 'remote', message: 'OK' };
    },
  });
  return {
    posts,
    changes,
    process,
    say: (text: string, selection: CanvasSelection = widget, args: RoomCall = queue, id: string = uid()) =>
      process({ text, selection, at: 1, id }, args),
  };
}
test('saved card and verified thread survive a selection change, retry shares one full native submission', async () => {
  const s = session();
  const id = uid();
  const command = 'Queue the saved blocker report as the next message in the existing Codex thread.';
  const [a, b] = await Promise.all([s.say(command, card, queue, id), s.say(command, widget, queue, id)]);
  assert.equal(a?.status, 'queued');
  assert.equal(b?.submissionId, 'remote');
  assert.deepEqual(
    s.posts.map((p) => p.action),
    ['target', 'continue'],
  );
  assert.equal(s.posts[1].text, body);
  assert.equal(s.posts[1].threadId, threadId);
  assert.equal(s.posts[1].requestId, draft.id);
  assert.equal(s.changes[0].id, draft.id);
  assert.equal(s.changes[0].receipt, 'remote');
});
test('Codex Queue after the agent selected the destination uses the remembered draft, never Hold', async () => {
  const s = session();
  assert.equal((await s.say('Codex Queue.', widget, queue)).status, 'queued');
  assert.equal(s.posts[1].text, body);
  await s.say('I confirm', widget, confirmHold);
  assert.equal(s.posts.length, 2);
});
test('a delegated full report supplies the missing body on the same utterance', async () => {
  const s = session(false);
  const id = uid(),
    command = 'Codex Queue the saved blocker report.';
  assert.equal((await s.say(command, widget, queue, id)).status, 'clarification');
  const result = await s.say(command, widget, direct(body), id);
  assert.equal(result?.status, 'queued');
  assert.equal(s.posts.at(-1).text, body);
  assert.equal(s.posts.filter((p) => p.action === 'continue').length, 1);
});
test('a single delegated request is the full message and cannot become a batch send', async () => {
  const s = session(false);
  const cmd = 'Codex Queue the saved blocker report.';
  const result = await s.say(cmd, widget, direct(body));
  assert.equal(result?.status, 'queued');
  assert.equal(s.posts.at(-1).text, body);
  const blocked = await s.say(cmd, widget, { ...direct(body), requests: [body, 'second'] });
  assert.equal(blocked?.sent, false);
  assert.equal(s.posts.filter((c) => c.action === 'continue').length, 1);
});

test('one draft and separate destination can be provided in successive turns', async () => {
  const s = session(true, false);
  assert.equal((await s.say('Codex Queue the selected feature request.', card))?.status, 'clarification');
  assert.equal(s.posts.length, 0);
  assert.equal((await s.say('Codex Queue', widget, { ...queue, bodySource: 'pending' })).status, 'queued');
  assert.equal(s.posts[1].text, body);
});
test('only a ready local review proposal offers confirmation, retries never send', async () => {
  const s = session();
  const p = await s.say('Queue this saved feature request.', widget, { ...queue, delivery: 'choose' });
  assert.equal(p?.draft, body);
  assert.equal((await s.say('I confirm.', widget, confirmHold)).status, 'held');
  assert.equal((await s.say('I confirm.', widget, confirmHold)).repeat, true);
  assert.deepEqual(
    s.posts.map((p) => p.action),
    ['target'],
  );
  assert.equal(s.changes.length, 1);
  assert.equal(s.changes[0].id, draft.id);
  assert.equal(s.changes[0].receipt, undefined);
  const missing = session(false);
  const question = await missing.say('Codex Queue');
  assert.doesNotMatch(question!.message, /I confirm/i);
  await missing.say('I confirm.', widget, confirmHold);
  assert.equal(missing.changes.length, 0);
  assert.equal(missing.posts.length, 0);
});
test('an explicit body is used verbatim, conflicts never create or reroute', async () => {
  const s = session();
  const report = 'Steps to reproduce\n\n1. Select a prompt.\n2. Retry.\nSee codex://threads/' + uid();
  assert.equal((await s.say('Codex Queue: ' + report, widget, direct(report))).status, 'queued');
  assert.equal(s.posts[1].text, report);
  assert.equal(s.changes.length, 0);
  const wrong = session();
  const blocked = await wrong.say('Codex Queue the saved blocker report to codex://threads/' + uid());
  assert.equal(blocked?.status, 'unavailable');
  assert.equal(wrong.posts.length, 0);
});
test('edit and append keep the original ID and have no Codex side effects', async () => {
  const s = session();
  for (const command of [
    'Add a new reproduction detail to the selected card: Reload twice.',
    'Edit the selected feature request to add Reload twice.',
  ]) {
    assert.equal(
      (await s.say(command, card, { action: 'saved_request', draftCommand: 'append', text: 'Reload twice.' })).status,
      'saved',
    );
    assert.deepEqual(s.changes.at(-1), { id: draft.id, text: body + '\n\nReload twice.' });
  }
  assert.equal(
    (await s.say('Overwrite', card, { action: 'saved_request', draftCommand: 'replace', text: 'Keep me.' })).status,
    'saved',
  );
  assert.deepEqual(s.changes.at(-1), { id: draft.id, text: 'Keep me.' });
  assert.equal(s.posts.length, 0);
});

function servers(scenario = 'same') {
  const calls: string[] = [];
  const connect = async (host: string, run: any) =>
    run(
      {
        request: async (method: string, params: any) => {
          calls.push(host + ' ' + method);
          const data = {
            id: threadId,
            cwd,
            projectId: null,
            model,
            name: 'Test',
            status: { type: 'idle' },
            turns: [
              {
                id: 'turn',
                status: 'completed',
                items: [{ type: 'userMessage', text: scenario === 'different' ? host : 'same' }],
              },
            ],
          };
          if (method === 'project/list')
            return {
              data: [
                { id: 'present', name: 'PRESENT', roots: [{ path: cwd }] },
                { id: 'private', name: 'private', roots: [{ path: cwd }, { path: '/private' }] },
              ],
            };
          if (method === 'thread/start') {
            data.projectId = params.projectId;
            return { thread: data };
          }
          if (method === 'thread/name/set') return {};
          if (method === 'thread/queue/list') return { data: scenario === 'queued' ? [{}] : [] };
          if (method === 'thread/read') {
            if (host === 'mini' && scenario === 'absent')
              throw Error('missing', { cause: { message: 'thread not loaded' } });
            if (scenario === 'busy') data.status.type = 'active';
            return { thread: { ...data, projectId: scenario === 'project' ? 'present' : null } };
          }
          throw Error('unexpected ' + method);
        },
      },
      [cwd],
      [{ model, supportedReasoningEfforts: [] }],
    );
  return { calls, send: (raw: object) => workspaceRequest({ roomId, ...raw }, roomId, connect) };
}
test('authorized project list, explicit host with no project and idempotent creation', async () => {
  const s = servers();
  const choices = await s.send({ action: 'projects', host: 'mini' });
  assert.deepEqual(choices.projects, [{ id: 'present', name: 'PRESENT' }]);
  const input = { action: 'start', host: 'mini', projectId: null, requestId: uid() };
  const [a, b] = await Promise.all([s.send(input), s.send(input)]);
  assert.equal(a.thread?.host, 'mini');
  assert.equal(b.thread?.projectId, null);
  assert.equal(s.calls.filter((c) => c.endsWith('thread/start')).length, 1);
  assert.equal((await s.send({ ...input, requestId: uid(), projectId: 'private' })).status, 'no_match');
  assert.equal(s.calls.filter((c) => c.endsWith('thread/start')).length, 1);
  assert.ok(!s.calls.some((c) => c.includes('turn/start')));
});
test('default host and explicit project are independent, move requires explicit source', async () => {
  const s = servers('project');
  const host = (await s.send({ action: 'projects' })).defaultHost;
  const result = await s.send({ action: 'start', requestId: uid(), projectId: 'present' });
  assert.equal(result.thread?.host, host);
  assert.equal(result.thread?.projectName, 'PRESENT');
  const run = session();
  const move = await run.say('Move', card, { action: 'workspace', workspaceCommand: 'move', host: 'mini' });
  assert.match(move.message, /Select the source thread/);
});
test('handoff checks complete history and pending work, never forks, creates, resumes or sends', async () => {
  for (const scenario of ['same', 'absent', 'different', 'busy', 'queued']) {
    const s = servers(scenario);
    const r = await s.send({ action: 'move', threadId, host: 'macbook', to: 'mini' });
    if (scenario === 'same') {
      assert.equal(r.thread?.id, threadId);
      assert.equal(r.thread?.host, 'mini');
    } else {
      assert.notEqual(r.status, 'verified');
      assert.match(r.message, /blocked/i);
    }
    assert.ok(s.calls.every((c) => /(thread\/read|thread\/queue\/list|project\/list)$/.test(c)));
  }
});
