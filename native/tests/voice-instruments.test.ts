import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomStore } from '../server/room-store';
import { VoiceOwnership } from '../server/agents/voice-ownership';
import { executeVoiceTool, type VoiceToolDependencies } from '../server/agents/voice-tools';
import { launchAgentDebate } from '../server/access/activities';
import { ActivityEngine } from '../server/activities/engine';
import { resolveVoiceCanvas } from '../src/voice/canvas-tool';
import {voiceCanvasTool} from '../shared/voice-canvas';
import { CROSSING_POLL } from '../shared/poll';
import type { CanvasViewContext } from '../shared/canvas-commands';
import type { TimerStatus } from '../shared/timer';

const roomId = 'f'.repeat(32);
const view: CanvasViewContext = {
  pageId: 'page:page',
  capturedAt: 1,
  selectedIds: [],
  shapes: [],
  viewport: { x: 0, y: 0, w: 1500, h: 950 },
};
function fixture(t: TestContext, shared = false) {
  const directory = mkdtempSync(join(tmpdir(), 'present-control-'));
  const store = new RoomStore({ directory, legacyDirectory: join(directory, 'legacy') });
  const activity = new ActivityEngine(store);
  const leases = new VoiceOwnership();
  const unavailable = () => {
    throw Error('Unexpected external model call');
  };
  const dependencies: VoiceToolDependencies = {
    getRoom: store.getRoom.bind(store),
    getCanvasRecords: store.getCanvasRecords.bind(store),
    transactCanvas: store.transactCanvas.bind(store),
    applyOperation: store.applyOperation.bind(store),
    launchDebate: (input) => launchAgentDebate(input, activity),
    debateAct: (input) => activity.act(input),
    provenance: (room, session) => leases.provenance(room, session),
    work: unavailable,
    image: unavailable,
    research: unavailable,
  };
  t.after(() => {
    activity.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const participant = (actor: string) => {
    const sessionId = 'session-present-' + actor;
    leases.begin(roomId, actor, sessionId, shared ? 'shared' : 'personal', actor);
    leases.activate(roomId, sessionId);
    return async (args: unknown, selection: string[] = [], callId: string = crypto.randomUUID()) => {
      const resolved = resolveVoiceCanvas(args, { ...view, selectedIds: selection });
      const request = {
        actor,
        sessionId,
        roomId,
        callId,
        selection,
        pageId: view.pageId,
        name: resolved.name,
        arguments: resolved.args,
        position: resolved.position,
      };
      return leases.runTool(request, (signal) => executeVoiceTool(request, signal, dependencies));
    };
  };
  return {
    run: participant('Morgan'),
    participant,
    room: () => store.getRoom(roomId),
    debate: () => activity.read(roomId).activities[0],
  };
}

test('room_canvas controls an agenda directly and retains its ID through handoff and retry', async (t) => {
  const { run, room } = fixture(t);
  assert.equal(voiceCanvasTool.name, 'room_canvas');
  const agenda = [
    { label: 'Intro', seconds: 55 },
    { label: 'QA', seconds: 40, speaker: 'Riley' },
  ];
  await run({ action: 'timer', agenda });
  const command = async (timerCommand: string, seconds?: number, callId?: string) => {
    const result = (await run({ action: 'timer', timerCommand, seconds }, [], callId)) as {
      timer: TimerStatus;
    };
    return result.timer;
  };
  const before = await command('pause');
  assert.equal(before.running, false);
  assert.equal(before.phase?.seconds, 55);
  const moved = await command('transfer', 12, 'borrow');
  assert.equal(moved.durationMs, 95000);
  assert.equal(moved.phase?.seconds, 67);
  assert.equal(moved.next?.seconds, 28);
  assert.deepEqual(await command('transfer', 12, 'borrow'), moved);
  assert.equal((await command('shorten', 15)).phase?.seconds, 52);
  assert.equal((await command('extend', 30)).phase?.seconds, 82);
  assert.equal((await command('set', 60)).phase?.seconds, 60);
  assert.equal((await command('start')).running, true);
  assert.equal((await command('next')).phase?.speaker, 'Riley');
  assert.equal((await command('reset')).remainingMs, 88000);
  assert.equal(room().objects.length, 1);
  assert.throws(
    () => resolveVoiceCanvas({ action: 'timer', target: room().objects[0].id, seconds: 240 }, view),
    /existing timer/,
  );
});

test('poll commands preserve the other voter, use the real listener and resolve only a selected or unique widget', async (t) => {
  const { room, participant, run } = fixture(t);
  const peer = participant('Riley');
  const poll = (pollCommand: string, text?: string) => ({ action: 'poll', pollCommand, text });
  await run({ action: 'widget', widget: 'poll', text: CROSSING_POLL.question, options: CROSSING_POLL.options });
  const first = room().objects[0].id;
  await peer(poll('vote', '3'));
  await run(poll('vote', 'electric ferry'));
  await run(poll('vote', 'Pedestrian bridge'));
  await run(poll('edit', 'Which crossing should we fund?'));
  await run(poll('close'));
  await assert.rejects(run(poll('vote', '3')), /closed/);
  await run(poll('reopen'));
  await run(poll('retract'));
  const status = (await run(poll('status'))) as { poll: { counts: number[]; question: string } };
  assert.deepEqual(status.poll.counts, [0, 0, 1]);
  assert.equal(status.poll.question, 'Which crossing should we fund?');
  assert.doesNotMatch(JSON.stringify(status), /Morgan|Riley/);
  await assert.rejects(run(poll('vote', 'bridge')), /one poll choice/);
  await run({ action: 'widget', widget: 'poll' });
  await assert.rejects(run(poll('close')), /Which poll/);
  await assert.rejects(run({ ...poll('close'), target: 'stale' }), /No matching/);
  await run(poll('close'), [first]);
  const state = room().objects.find((x) => x.id === first)?.data.state as Record<string, unknown>;
  assert.equal(state.closed, true);
  assert.equal(state['vote:Riley'], 2);
  assert.equal('vote:Morgan' in state, false);
});

test('mixed microphones cannot cast or remove personal votes', async (t) => {
  const { run, room } = fixture(t, true);
  await run({ action: 'widget', widget: 'poll' });
  const before = room().revision;
  await assert.rejects(run({ action: 'poll', pollCommand: 'vote', text: '2' }), /own microphone/);
  await assert.rejects(run({ action: 'poll', pollCommand: 'retract' }), /own microphone/);
  assert.equal(room().revision, before);
});

test('voice edits the current native debate and retains claim identity, versions, scores and evidence', async (t) => {
  const { run, debate, room } = fixture(t);
  const act = (debateCommand: string, args = {}) => run({ action: 'debate', debateCommand, ...args });
  await run({ action: 'widget', widget: 'debate', title: 'Should we take the ferry?' });
  await act('claim', { side: 'For', text: 'The ride takes two minutes.' });
  await act('claim', { side: 'Against', text: 'Riders may wait up to ten minutes.' });
  const old = debate().claims[0];
  await assert.rejects(act('correct', { text: 'Wrong target' }), /one current claim/);
  await assert.rejects(act('dispute', { claim: 'minutes' }), /one current claim/);
  await act('correct', { claim: 1, text: 'Two minutes on board, excluding the wait.' });
  await act('side_score', { side: 'supporting', score: 6 });
  await act('side_score', { side: 'opposing', score: 5 });
  await act('claim_score', { claim: 'ten minutes', score: 60 });
  await act('dispute', { claim: 'ten minutes' });
  await act('source', { claim: 2, url: 'https://example.org/ferry', text: 'Quarter-hour departures' });
  await act('crossing', { crossing: { wait: 8 } });
  await act('side_score', { side: 'Against', score: 7 });
  const current = debate();
  assert.deepEqual(
    current.sides.map((s) => s.manualScore),
    [6, 7],
  );
  assert.equal(current.claims[0].id, old.id);
  assert.equal(current.claims[0].version, old.version + 1);
  assert.equal(current.claims[0].corrections[0].text, old.text);
  assert.equal(current.claims[1].score?.value, 60);
  assert.equal(current.claims[1].review, 'disputed');
  assert.equal(current.claims[1].manualSources?.[0]?.quote, 'Quarter-hour departures');
  assert.equal(current.claims[1].evidenceVerification, undefined);
  assert.equal(current.crossing?.wait, 8);
  const revision = room().revision;
  const status = (await act('status')) as { debate: { claimCount: number } };
  assert.equal(status.debate.claimCount, 2);
  assert.equal(room().revision, revision);
  await act('topic', { text: 'Should we walk?' });
  assert.equal(debate().claims.length, 2);
  await assert.rejects(act('accept', { claim: old.id }), /one current claim/);
  assert.equal(room().objects.length, 1);
});
