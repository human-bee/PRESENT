import { combineDraft, initialDraft } from '../src/requests/combine-draft';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedObjectInfo, parseRoomIntent, roomIntentOutputSchema } from '../server/agents/room-intent';
import { voiceRequestSchema } from '../server/agents/voice-tools';
import { requiresPersonalMic, validateRoomCall } from '../shared/action-authority';
import { voiceFeaturePlan } from '../src/voice/canvas-tool';

test('typed widget advertises a private read with no messages, names or IDs from the thread', () => {
  const info = selectedObjectInfo('shape:a', 'custom', 'CodexThread');
  assert.deepEqual(info.readLatestTurn, { kind: 'client', tool: { action: 'look', threadCommand: 'read' } });
  assert.deepEqual(parseRoomIntent(JSON.stringify({ result: info.readLatestTurn })), info.readLatestTurn);
  assert.equal(selectedObjectInfo('shape:other', 'custom', 'FeatureRequests').readLatestTurn, undefined);
  const clients = roomIntentOutputSchema as {
    properties: {
      result: { anyOf: { properties: { kind: { const: string }; tool?: { anyOf: { properties: object }[] } } }[] };
    };
  };
  const schemas = clients.properties.result.anyOf.find((s) => s.properties.kind.const === 'client')!.properties.tool!
    .anyOf;
  assert.ok(schemas.length > 1);
  for (const schema of schemas) assert.equal(Object.keys(schema.properties)[0], 'action');
});
test('manual draft combines prose unchanged, only exact template headings identify fields', () => {
  const prose = 'Please do not send this.\n\nShould it be blue?\nFix is already live.';
  const notes = [prose, 'Expected behavior\nKeep this text.\nRequested changes\nMás detalles.'];
  const result = combineDraft(initialDraft, notes);
  assert.equal(
    result,
    'Observations\n' + prose + '\n\nExpected behavior\nKeep this text.\n\nRequested changes\nMás detalles.\n\nSources',
  );
  assert.equal(combineDraft(result, notes), result);
});

test('incompatible or missing operations cannot trigger dispatch', () => {
  assert.throws(() => validateRoomCall({ action: 'look', delivery: 'queue' }), /Conflicting/);
  assert.throws(() => validateRoomCall({ action: 'followup' }), /operation/);
  assert.throws(
    () => validateRoomCall({ action: 'feature_request', featureMode: 'send', requests: ['A', 'B'] }),
    /batch/,
  );
  assert.throws(() => validateRoomCall({ action: 'feature_request', featureMode: 'queue' }));
  assert.throws(() => validateRoomCall({ action: 'new_page', unexpected: true }));
});
test('agent actions use device identity without requesting another model decision', () => {
  for (const delivery of ['hold', 'prepare', 'send', 'queue', 'steer']) {
    const action = validateRoomCall({ action: 'followup', delivery, bodySource: 'saved' });
    assert.equal(action.delivery, delivery);
    assert.equal(requiresPersonalMic(action), true);
  }
  assert.equal(requiresPersonalMic({ action: 'read_room' }), false);
  assert.equal(requiresPersonalMic({ action: 'remove' }), true);
  assert.equal(
    voiceRequestSchema.safeParse({ roomId: 'a'.repeat(32), actor: 'fixture', name: 'check_permission', arguments: {} })
      .success,
    false,
  );
});
test('below uses the original selection even if an agent supplies a stale target', () => {
  const result = voiceFeaturePlan(
    { mode: 'show', placement: 'below', scope: 'selection', target: 'shape:stale', text: 'Hello' },
    'anything',
    { pageId: 'page:a', selectedIds: ['shape:now'] },
  );
  assert.equal(result.target, undefined); // Only the captured selection can supply the anchor.
  assert.equal(result.mode, 'show');
});
