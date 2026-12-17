import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { launchAgentDebate } from '../server/access/activities';
import { ActivityEngine } from '../server/activities/engine';
import { applyActivityCommand } from '../server/activities/activity-mutations';
import { executeVoiceTool, type VoiceToolDependencies } from '../server/agents/voice-tools';
import { RoomStore } from '../server/room-store';
import { makeActivity } from '../shared/activity';
import { createCapability } from '../src/widgets/packs';
import { makeObject } from '../shared/room';

const roomId = 'a7'.repeat(16);
const initial = { roomId, actor: 'avery', requestId: 'add-menu', kind: 'debate' } as const;
const previousDesk = {
  'claim:from-desk': {
    id: 'from-desk',
    text: 'The path runs for two miles.',
    side: 'Negative',
    status: 'verified',
    quotedEvidence: 'The original survey measured two miles.',
    sourceURLs: ['https://example.com/survey'],
    createdBy: 'avery',
    verifiedBy: 'morgan',
    verifiedAt: 120,
  },
  'contribution:follow-up': {
    id: 'follow-up',
    text: 'The second map agrees.',
    createdBy: 'morgan',
    links: [{ claimId: 'from-desk', relation: 'support', claimText: 'The path runs for two miles.' }],
  },
  'score:affirmative': 81,
  'score:negative': 73,
} as const;
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'present-unified-debate-'));
  const store = new RoomStore({ directory, legacyDirectory: join(directory, 'legacy') });
  const engine = new ActivityEngine(store);
  const desk = () => {
    const object = createCapability('debate', 'avery', { x: 420, y: 520 });
    object.title = 'Debate desk';
    object.data.state = previousDesk;
    store.applyOperation(roomId, { type: 'put', object }, 'avery');
    return object;
  };
  return {
    engine,
    store,
    desk,
    directory,
    close() {
      engine.close();
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test('merges a saved Desk into the existing stage without overwriting a live score or touching unrelated shapes', () => {
  const f = fixture();
  try {
    const stage = f.engine.launch(initial);
    const debate = () => f.engine.read(roomId).activities.find((item) => item.id === stage.activityId)!;
    f.engine.act({
      roomId,
      actor: 'avery',
      requestId: 'confirmed-score',
      activityId: stage.activityId,
      command: { type: 'score', sideId: debate().sides[0].id, value: 92 },
    });
    const note = makeObject('note', 'avery', { x: 14, y: 22 }, { text: 'Keep this' });
    f.store.applyOperation(roomId, { type: 'put', object: note }, 'avery');
    const beforeNote = f.store.getRoom(roomId).objects.find((item) => item.id === note.id);
    const desk = f.desk();
    f.engine.migrateDebateDesks(roomId);
    f.engine.migrateDebateDesks(roomId);
    assert.deepEqual(f.engine.launch({ ...initial, requestId: 'activity-menu' }), stage);
    const a = debate();
    assert.equal(a.sides[0].manualScore, 92);
    assert.equal(a.sides[1].manualScore, 73);
    assert.equal(a.claims.length, 1);
    assert.equal(a.claims[0].sideId, a.sides[1].id);
    assert.equal(a.claims[0].manualSources?.[0].quote, previousDesk['claim:from-desk'].quotedEvidence);
    assert.deepEqual(a.claims[0].evidenceVerification, { actor: 'morgan', at: 120, version: 1 });
    assert.deepEqual(a.debateDeskImports, [
      { objectId: desk.id, title: 'Debate desk', state: previousDesk },
    ]);
    const objects = f.store.getRoom(roomId).objects;
    assert.equal(objects.filter((item) => item.data.capability === 'activity-stage').length, 1);
    assert.ok(!objects.find((item) => item.id === desk.id));
    assert.deepEqual(
      objects.find((item) => item.id === note.id),
      beforeNote,
    );
    f.store.flush();
    const reopened = new RoomStore({ directory: f.directory });
    const restored = new ActivityEngine(reopened);
    try {
      assert.deepEqual(restored.read(roomId), f.engine.read(roomId));
      assert.deepEqual(restored.launch({ ...initial, requestId: 'after-restart' }), stage);
    } finally {
      restored.close();
      reopened.close();
    }
  } finally {
    f.close();
  }
});

test('a Desk alone becomes a stage in place and composer and voice requests reuse its identity', async () => {
  const f = fixture();
  try {
    const desk = f.desk();
    f.engine.migrateDebateDesks(roomId);
    const active = f.engine.read(roomId).activities[0];
    assert.equal(active.id, desk.id);
    assert.equal(active.ambient, false);
    const stored = f.store.getRoom(roomId).objects[0];
    assert.deepEqual([stored.id, stored.x, stored.y], [desk.id, desk.x, desk.y]);
    assert.equal(stored.data.capability, 'activity-stage');
    const fromComposer = {
      ...initial,
      requestId: 'composer',
      position: { x: 0, y: 0 },
      claims: [{ text: 'Check the southern route.', side: 'Affirmative' as const }],
    };
    assert.equal(launchAgentDebate(fromComposer, f.engine).activityId, active.id);
    assert.equal(launchAgentDebate(fromComposer, f.engine).objectId, desk.id);
    const dependencies: VoiceToolDependencies = {
      getRoom: f.store.getRoom.bind(f.store),
      getCanvasRecords: f.store.getCanvasRecords.bind(f.store),
      applyOperation: f.store.applyOperation.bind(f.store),
      launchDebate: (input) => launchAgentDebate(input, f.engine),
      research: async () => {
        throw new Error('unexpected research');
      },
      image: async () => {
        throw new Error('unexpected image');
      },
      work: () => {
        throw new Error('unexpected work');
      },
    };
    const spoken = (await executeVoiceTool(
      {
        roomId,
        actor: 'morgan',
        name: 'add_capability',
        callId: 'open',
        sessionId: 'meeting',
        arguments: { capability: 'debate' },
      },
      undefined,
      dependencies,
    )) as { objectId: string };
    assert.equal(spoken.objectId, desk.id);
    assert.equal(f.engine.read(roomId).activities[0].claims.length, 2);
    assert.equal(f.store.getRoom(roomId).objects.length, 1);
  } finally {
    f.close();
  }
});

test('manual verification and discussion follow exact claim wording and keep withdrawal history', () => {
  const a = makeActivity('debate', 'avery', 'debate');
  applyActivityCommand(
    a,
    { type: 'claim', text: 'A claim', sideId: null, utteranceId: null },
    'avery',
    'new',
  );
  const claim = a.claims[0];
  const verify = { type: 'claim-verify', claimId: claim.id, version: 1, verified: true } as const;
  assert.throws(() => applyActivityCommand(a, verify, 'avery', 'no-evidence'), /exact quote/);
  applyActivityCommand(
    a,
    {
      type: 'claim-source',
      claimId: claim.id,
      url: 'https://example.com/source',
      quote: 'Exact source',
    },
    'avery',
    'source',
  );
  applyActivityCommand(a, verify, 'morgan', 'verify');
  assert.equal(claim.evidenceVerification?.actor, 'morgan');
  assert.equal(claim.review, 'open');
  applyActivityCommand(
    a,
    {
      type: 'claim-contribution',
      claimId: claim.id,
      version: 1,
      relation: 'challenge',
      text: 'The scope changed.',
    },
    'morgan',
    'discuss',
  );
  const linked = a.debateContributions![0];
  applyActivityCommand(
    a,
    { type: 'correct', claimId: claim.id, text: 'Revised claim', sideId: null, reason: 'Narrow scope' },
    'avery',
    'revise',
  );
  assert.throws(() => applyActivityCommand(a, verify, 'avery', 'stale'), /claim changed/);
  assert.equal(linked.claimText, 'A claim');
  const withdraw = {
    type: 'withdraw-contribution',
    claimId: claim.id,
    contributionId: linked.id,
  } as const;
  assert.throws(() => applyActivityCommand(a, withdraw, 'avery', 'wrong-person'), /author/);
  applyActivityCommand(a, withdraw, 'morgan', 'withdraw');
  assert.equal(linked.withdrawn, true);
  assert.equal(linked.text, 'The scope changed.');
});
