import assert from 'node:assert/strict';
import test from 'node:test';
import { codexDraftLink, featureRequestDraftSchema, formatFeatureRequest } from '../shared/feature-request';
import { readFixSignal } from '../server/agents/codex';
import { resolveVoiceCanvas } from '../src/voice/canvas-tool';
import { commandReport, type CommandTrace } from '../shared/dogfood';
import { toolOutcome } from '../src/voice/observed-changes';

test('the Codex link round-trips the exact request and opt-in room link', () => {
  const request = 'Add zoom & preview? 🖼️\nKeep the chosen size. &path=/another/project';
  const room = 'http://127.0.0.1:4348/r/abc';
  const workspace = '/Users/example/PRESENT RoomOS';
  const prompt = formatFeatureRequest(request, room);
  const url = new URL(codexDraftLink(prompt, workspace));
  assert.equal(url.protocol, 'codex:');
  assert.equal(url.hostname, 'new');
  assert.equal(url.searchParams.get('prompt'), `PRESENT RoomOS feature request\n\n${request}\n\nRoom link\n${room}`);
  assert.equal(url.searchParams.get('path'), workspace);
  assert.equal(url.searchParams.getAll('path').length, 1);
  assert.equal(new URL(codexDraftLink(formatFeatureRequest(request), 'relative')).searchParams.has('path'), false);
  assert.ok(!formatFeatureRequest(request).includes(room));
});

test('feature requests default to saving and require an explicit delivery command', () => {
  assert.deepEqual(resolveVoiceCanvas({ action: 'feature_request', text: '  Add a source filter.  ' }, null), {
    name: 'file_feature_request',
    args: {
      mode: 'save',
      text: 'Add a source filter.',
      requests: undefined,
      image: undefined,
      callouts: undefined,
      scope: 'viewport',
      target: undefined,
    },
  });
  assert.equal(
    resolveVoiceCanvas({ action: 'feature_request', featureMode: 'save', text: 'Submit my draft.' }, null).args.mode,
    'save',
  );
  assert.throws(
    () => resolveVoiceCanvas({ action: 'feature_request', featureMode: 'show' }, null),
    /feature or upgrade/,
  );
  assert.equal(featureRequestDraftSchema.safeParse({ text: 'x'.repeat(3001) }).success, false);
});

test('reports, retest and local shows never grant delivery', async () => {
  const { requiresPersonalMic } = await import('../shared/action-authority');
  for (const mode of ['show', 'report', 'retest', 'list', 'search', 'verify'] as const) {
    const input = { action: 'feature_request', featureMode: mode, text: 'please submit now' } as const;
    assert.equal(requiresPersonalMic(input), false);
    assert.equal(resolveVoiceCanvas(input, null).args.mode, mode);
  }
  assert.equal(requiresPersonalMic({ action: 'feature_request', featureMode: 'send_report' }), true);
});

test('local command reports retain observed changes, failures and discrepancies separately', () => {
  const trace: CommandTrace = {
    sessionId: crypto.randomUUID(),
    command: 'Change the title.',
    action: 'edit',
    callId: 'edit',
    pageId: 'page:one',
    at: 100,
    observedAt: 150,
    viewport: { x: 0, y: 0, w: 800, h: 600 },
    selected: ['shape:title'],
    targets: ['shape:title'],
    before: [],
    after: [],
    changes: ['No observed canvas properties changed.'],
    tool: toolOutcome({ status: 'verified' }),
    discrepancies: ['shape:title · The displayed label differs.'],
  };
  const result = commandReport(trace);
  assert.equal(result.sent, false);
  assert.deepEqual(result.changes, trace.changes);
  assert.deepEqual(result.discrepancies, trace.discrepancies);
  assert.match(result.message, /The displayed label differs/);
  const failed = commandReport({ ...trace, discrepancies: [], tool: toolOutcome({ error: 'The object is locked.' }) });
  assert.deepEqual(failed.errors, ['The object is locked.']);
  assert.deepEqual(failed.discrepancies, []);
});

test('only a completed fix for the linked request after intake marks it ready', () => {
  const result = (id: string, text: string, status = 'completed') => ({
    id,
    status,
    items: [{ type: 'agentMessage', text }],
  });
  const ready = 'PRESENT_RETEST_READY abc Moved the selected text.';
  const intake = result('initial', ready);
  const signal = (turns: unknown[]) => readFixSignal(turns, 'initial', 'abc');
  assert.equal(signal([intake]), undefined);
  assert.equal(
    signal([result('other', ready.replace('abc', 'def')), result('bad', ready, 'failed'), intake]),
    undefined,
  );
  assert.equal(signal([result('later', 'Thanks'), result('fix', ready), intake]), 'Moved the selected text.');
});

test('canvas-only feature requests preserve explicit placement, draft references and literal text', async () => {
  const { voiceFeaturePlan } = await import('../src/voice/canvas-tool');
  const action = { action: 'feature_request', featureMode: 'show', placement: 'below' } as const;
  const selected = { pageId: 'page:p', selectedIds: ['shape:prompt'] };
  const draft = resolveVoiceCanvas({ ...action, useDraft: true }, null);
  assert.equal(voiceFeaturePlan(draft.args, 'Display it', selected).useDraft, true);
  const text = 'Keep both labels.';
  const call = resolveVoiceCanvas({ ...action, text, image: true, featureRoute: 'new' }, null);
  const plan = voiceFeaturePlan(call.args, 'Only show this here', selected);
  assert.equal(plan.mode, 'show');
  assert.equal(plan.text, text);
  assert.equal(plan.placement, 'below');
  assert.ok(!plan.route && !plan.image);
  assert.throws(() => resolveVoiceCanvas({ ...action, text: 'x'.repeat(3001) }, null), /text/);
});
