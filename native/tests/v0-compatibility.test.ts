import assert from 'node:assert/strict';
import test from 'node:test';
import { roomAction, ROOM_APPS } from '../shared/room-apps';
import { mcpAppSchema } from '../shared/mcp-app';
import { copyClassicWidget } from '../src/tldraw/classic-widget-copy';

test('room app state is validated per view and a check-in only writes the current actor', () => {
  const ref = { capability: 'mcp-app', version: 1, serverProfile: ROOM_APPS, toolName: 'standup',
    resourceUri: 'ui://present/standup.html', toolInput: {} };
  const row = { name: 'Rae', yesterday: 'Connected the board', next: 'Pair review', blocked: '' };
  const action = roomAction('standup', 'submit_check_in');
  assert.ok(action);
  const state = action.patch('participant1', row);
  assert.deepEqual(state, { 'person-participant1': row });
  assert.ok(mcpAppSchema.safeParse({ ...ref, state }).success);
  assert.throws(() => action.patch('participant1', { ...row, actor: 'participant2' }));
  assert.equal(roomAction('linear_board', 'submit_check_in'), undefined);
  assert.equal(roomAction('standup', 'constructor'), undefined);
  assert.equal(mcpAppSchema.safeParse({ ...ref, state, serverProfile: 'elsewhere' }).success, false);
  assert.equal(mcpAppSchema.safeParse({ ...ref, state, toolName: 'linear_board', toolInput: { account: 'Demo', items: [] } }).success, false);
});

test('a Classic task copy keeps human commitments and leaves prior automation in the source', () => {
  const snapshot = { items: [{ id: 'old', title: 'Review design', priority: 'high', assignee: 'Rue',
    status: 'blocked', dueDate: '2026-12-18T14:00:00Z', activeWork: { status: 'running' } }] };
  const before = structuredClone(snapshot);
  const board = copyClassicWidget('ActionItemTracker', snapshot, 'visitor');
  assert.equal(board.data.capability, 'kanban');
  assert.deepEqual(board.data.state, { 'task:legacy-0': { id: 'legacy-0', title: 'Review design',
    status: 'Blocked', priority: 'high', owner: 'Rue', dueDate: '2026-12-18', createdBy: 'visitor', at: board.createdAt } });
  assert.deepEqual(snapshot, before);
});

test('Classic copies keep document text, decisions, questions, video time and valid dice', () => {
  const state = (object: ReturnType<typeof copyClassicWidget>) => object.data.state as Record<string, { text: string; values: number[] }>;
  assert.deepEqual(copyClassicWidget('DocumentEditor', { content: 'Draft' }, 'a').data.state, { markdown: 'Draft' });
  assert.equal(state(copyClassicWidget('MeetingSummaryWidget', { decisions: ['Ship it'] }, 'a'))['decision:legacy-0'].text, 'Ship it');
  assert.equal(state(copyClassicWidget('CrowdPulseWidget', { questions: [{ text: 'Where?' }] }, 'a'))['question:legacy-0'].text, 'Where?');
  assert.deepEqual(state(copyClassicWidget('DiceWidget', { diceSides: 20, values: [4, 12] }, 'a'))['roll:legacy'].values, [4, 12]);
  assert.deepEqual(copyClassicWidget('DiceWidget', { diceSides: 6, values: [12] }, 'a').data.state, { 'option:sides': '6' });
  assert.equal(copyClassicWidget('YoutubeEmbed', { videoId: 'abcdefghijk', startTime: 27 }, 'a').data.startSeconds, 27);
  assert.throws(() => copyClassicWidget('YoutubeEmbed', { videoId: 'unknown' }, 'a'));
});
