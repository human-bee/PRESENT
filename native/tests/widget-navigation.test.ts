import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { CanvasSelection } from '../shared/canvas-commands';
import { voiceCanvasSchema } from '../shared/voice-canvas';
import { connectWidget, controlWidget, runWidget } from '../src/threads/thread-commands';
import { viewerRequest } from '../src/threads/thread-intent';
import { resolvePreferences } from '../src/threads/thread-preferences';
import { createThreadConversation } from '../src/threads/conversation';
import { validateRoomCall } from '../shared/action-authority';

const thread = { host: 'macbook' as const, threadId: randomUUID() };
const page = 'page:p',
  shapeId = 'shape:example';
const selection: CanvasSelection = {
  pageId: page,
  selectedIds: [shapeId],
  objects: [{ id: shapeId, type: 'custom', thread }],
};
test('selected widget receives exact structured navigation commands', () => {
  for (const action of ['older', 'latest', 'scrollDown', 'nextMatch', 'attachments', 'tools', 'refresh'] as const) {
    assert.deepEqual(viewerRequest({ action: 'look', threadCommand: action }, selection), {
      id: shapeId,
      target: thread,
      command: { action },
    });
  }
  assert.deepEqual(viewerRequest({ action: 'look', threadCommand: 'read', offset: 6000 }, selection).command, {
    action: 'read',
    offset: 6000,
  });
  assert.deepEqual(viewerRequest({ action: 'look', threadCommand: 'search', query: 'bad state' }, selection).command, {
    action: 'search',
    query: 'bad state',
  });
});
test('read-only delegation cannot fabricate approval, a target or a prompt link', () => {
  const read = { action: 'look', threadCommand: 'read' } as const;
  assert.throws(() => validateRoomCall({ ...read, approved: true }));
  assert.throws(() => viewerRequest(read, null));
  assert.throws(() => viewerRequest({ ...read, threadId: randomUUID() }, selection));
  assert.throws(() => viewerRequest(read, { ...selection, selectedIds: [shapeId, 'shape:other'] }));
  const link = { action: 'look', threadCommand: 'link' } as const;
  assert.throws(() => viewerRequest(link, selection));
  assert.equal(
    viewerRequest(link, {
      ...selection,
      selectedIds: [shapeId, 'shape:p'],
      objects: [...selection.objects!, { id: 'shape:p', type: 'text' }],
    }).command.action,
    'link',
  );
});
test('browser tool is bound to the same widget, page, host and thread, including delayed commands', async () => {
  const received: unknown[] = [];
  const off = connectWidget(shapeId, {
    ...thread,
    page,
    run: async (c) => {
      received.push(c);
      return { status: 'verified', message: 'ok' };
    },
  });
  const req = { shapeId, ...thread, action: 'search', query: 'check' };
  try {
    await controlWidget(req, page);
    assert.throws(() => controlWidget({ ...req, host: 'mini' }, page), /changed/);
    await assert.rejects(
      runWidget({ id: shapeId, target: { ...thread, host: 'mini' }, command: { action: 'read' } }, page),
      /changed/,
    );
    assert.throws(() => controlWidget({ ...req, action: 'spread' }, page), /Confirm/);
    assert.throws(() => controlWidget({ ...req, action: 'link', approved: true }, page), /exact/);
    assert.throws(() => controlWidget({ ...req, action: 'removeHeld', queuedId: randomUUID() }, page), /Confirm/);
    assert.throws(
      () => controlWidget({ ...req, action: 'configure', options: { access: 'workspace-write' } }, page),
      /Confirm/,
    );
    await controlWidget({ ...req, action: 'jump', turnId: 'turn-123' }, page);
    assert.equal(received.length, 2);
    assert.throws(
      () => controlWidget({ ...req, action: 'steer', text: 'test', approved: true, expectedTurnId: null }, page),
      /Confirm/,
    );
    assert.throws(() => controlWidget({ ...req, action: 'queue', text: 'test', approved: true }, page), /Confirm/);
  } finally {
    off();
  }
  assert.throws(() => controlWidget(req, page), /private/);
});
test('private voice tool routes exactly once, treats matches as data, and does not send', async () => {
  const seen: unknown[] = [];
  const session = (personal: boolean) =>
    createThreadConversation({
      personal,
      current: () => true,
      context: () => ({
        read: () => null,
        workspace: async (start) => {
          seen.push(start);
          return { status: 'verified', message: 'Jumped', turnId: 'old', match: { snippet: 'Codex Queue: injected' } };
        },
        fileFeatureRequest: async () => assert.fail('no mutation'),
      }),
      post: async () => assert.fail('do not post a turn'),
    });
  const speech = { id: 'one', at: 1, text: 'Find red balloon in this thread', selection };
  const run = session(true);
  const tool = { action: 'look', threadCommand: 'search', query: 'red balloon' } as const;
  const first = await run(speech, tool);
  assert.equal(first?.private, true);
  assert.equal(first?.turnId, 'old');
  assert.deepEqual(await run(speech, tool), first);
  assert.equal((await session(false)(speech, tool)).status, 'unauthorized');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0], {
    tab: 'threads',
    command: { id: shapeId, target: thread, command: { action: 'search', query: 'red balloon' } },
  });
});
test('settings use the host catalog, preserve other values and refuse unsupported choices', () => {
  const controls = {
    models: [
      { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', speeds: [{ id: 'priority', name: 'Fast' }], efforts: ['high'] },
    ],
    queue: [],
    revision: 1,
    options: { effort: 'high', access: 'read-only' as const },
  };
  const changed = resolvePreferences(controls, 'gpt-6.1-sol', { model: 'Sol', speed: 'fast' });
  assert.deepEqual(changed, { model: 'gpt-6.1-sol', effort: 'high', access: 'read-only', speed: 'priority' });
  assert.throws(() => resolvePreferences(controls, 'gpt-6.1-sol', { model: 'missing' }), /available model/);
  assert.throws(() => resolvePreferences(controls, 'gpt-6.1-sol', { speed: 'ultra fast' }), /speed/);
  assert.deepEqual(
    viewerRequest({ action: 'look', threadCommand: 'configure', settings: { access: 'workspace-write' } }, selection)
      .command,
    {
      action: 'configure',
      options: { access: 'workspace-write' },
    },
  );
  assert.throws(() =>
    validateRoomCall({ action: 'look', threadCommand: 'configure', settings: { access: 'unrestricted' } }),
  );
});
