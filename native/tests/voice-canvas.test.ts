import assert from 'node:assert/strict';
import test from 'node:test';
import { isColorOnlyEdit } from '../shared/voice-native';
import { validateRoomCall } from '../shared/action-authority';
import type { CanvasViewContext } from '../shared/canvas-commands';
import { resolveVoiceCanvas } from '../src/voice/canvas-tool';
import { describeChanges } from '../src/voice/observed-changes';
import { timerReadback } from '../src/voice/timer-readback';

const view: CanvasViewContext = {
  pageId: 'page:second',
  capturedAt: 1,
  selectedIds: [],
  viewport: { x: 0, y: 0, w: 700, h: 600 },
  shapes: [
    { id: 'shape:hand', type: 'draw', x: 250, y: 200, bounds: { x: 250, y: 200, w: 120, h: 180 } },
    { id: 'shape:star', type: 'draw', x: 380, y: 200, bounds: { x: 380, y: 200, w: 70, h: 65 } },
  ],
};

test('voice notes avoid occupied drawing bounds and arrows use the real sketch width', () => {
  const snapshot = structuredClone(view);
  const note = resolveVoiceCanvas({ action: 'note', text: 'Hand off' }, view);
  assert.equal(note.name, 'apply_canvas');
  assert.equal(note.args.pageId, 'page:second');
  const [command] = note.args.commands as { x: number; y: number }[];
  for (const { bounds } of view.shapes) {
    assert.ok(
      bounds &&
        (command.x + 230 <= bounds.x ||
          command.x >= bounds.x + bounds.w ||
          command.y + 230 <= bounds.y ||
          command.y >= bounds.y + bounds.h),
    );
  }
  const arrow = resolveVoiceCanvas({ action: 'arrow', direction: 'right', placement: 'sketch' }, view);
  const [arrowCommand] = arrow.args.commands as { x: number; start: { x: number }; end: { x: number } }[];
  assert.ok(arrowCommand.x > 450);
  assert.ok(arrowCommand.end.x > arrowCommand.start.x);
  assert.deepEqual(view, snapshot);
  assert.throws(
    () => resolveVoiceCanvas({ action: 'arrow', target: 'shape:missing' }, view),
    /select the canvas object/,
  );
});

test('the voice gateway maps exact selection, targeted stills and existing timer commands', () => {
  const selectedView = { ...view, selectedIds: ['shape:hand'] };
  assert.deepEqual(resolveVoiceCanvas({ action: 'select', target: 'star' }, selectedView), {
    name: 'native_controls',
    args: { command: 'select', ids: ['shape:star'] },
  });
  assert.deepEqual(resolveVoiceCanvas({ action: 'look', target: 'shape:star', image: true }, selectedView), {
    name: 'read_canvas',
    args: { scope: 'selection', targetId: 'shape:star', includeImage: true },
  });
  assert.deepEqual(resolveVoiceCanvas({ action: 'look', scope: 'viewport', image: true }, selectedView), {
    name: 'read_canvas',
    args: { scope: 'viewport', includeImage: true },
  });
  assert.deepEqual(resolveVoiceCanvas({ action: 'timer', timerCommand: 'restart' }, selectedView), {
    name: 'control_timer',
    args: { pageId: selectedView.pageId, id: undefined, command: 'restart' },
  });
  assert.throws(
    () => resolveVoiceCanvas({ action: 'timer', timerCommand: 'restart', seconds: 60 }, selectedView),
    /saved duration/,
  );
  assert.equal(resolveVoiceCanvas({ action: 'timer', seconds: 60 }, selectedView).name, 'set_timer');
});

test('the voice gateway reads the saved room and recalls history without needing a mounted canvas', () => {
  assert.deepEqual(resolveVoiceCanvas({ action: 'read_room' }, null), {
    name: 'read_room',
    args: { ids: [], includeData: false },
  });
  assert.deepEqual(resolveVoiceCanvas({ action: 'read_room', ids: ['shape:hand', 'star'], includeData: true }, null), {
    name: 'read_room',
    args: { ids: ['hand', 'star'], includeData: true },
  });
  assert.deepEqual(
    resolveVoiceCanvas({ action: 'recall_room', source: 'transcript', query: 'codeword', offset: 10, limit: 3 }, null),
    {
      name: 'recall_room',
      args: { source: 'transcript', query: 'codeword', id: undefined, offset: 10, limit: 3, contentOffset: undefined },
    },
  );
  assert.throws(() => resolveVoiceCanvas({ action: 'read_room', target: 'shape:' }, null), /exact object ID/);
});

test('image actions use the existing image lane and require exact, explicit references', () => {
  const selectedView = { ...view, selectedIds: ['shape:hand'] };
  const fresh = resolveVoiceCanvas({ action: 'generate_image', text: 'A blue kite', referenceIds: [] }, selectedView);
  assert.equal(fresh.name, 'generate_image');
  assert.deepEqual(fresh.args, { prompt: 'A blue kite', referenceIds: [] });
  assert.ok(fresh.position);
  const edit = resolveVoiceCanvas(
    { action: 'generate_image', text: 'Use a cream background', referenceIds: ['shape:picture'] },
    view,
  );
  assert.deepEqual(edit.args, { prompt: 'Use a cream background', referenceIds: ['picture'] });
  assert.throws(
    () => resolveVoiceCanvas({ action: 'generate_image', text: 'A blue kite' }, selectedView),
    /referenceIds/,
  );
  assert.throws(
    () =>
      resolveVoiceCanvas(
        { action: 'generate_image', text: 'An edit', referenceIds: ['picture', 'shape:picture'] },
        view,
      ),
    /only once/,
  );
});

test('the model owns literal words and placement independently', () => {
  for (const text of ['Mobile test', 'Mobile test beside the sketch', 'Present, send that to Codex.']) {
    const call = resolveVoiceCanvas({ action: 'text', text, placement: 'sketch' }, view);
    assert.equal((call.args.commands as { text: string }[])[0].text, text);
  }
});

test('voice actions use native writing, draw, and a single flow transaction', () => {
  const text = resolveVoiceCanvas({ action: 'note', text: 'Review the import' }, view);
  assert.equal((text.args.commands as { type: string }[])[0].type, 'create_text');
  const ink = resolveVoiceCanvas({ action: 'ink', stroke: 'check', color: 'green' }, view);
  assert.equal((ink.args.commands as { type: string }[])[0].type, 'create_draw');
  const flow = resolveVoiceCanvas({ action: 'flow', stages: ['Save', 'Import', 'Verify'] }, view);
  const commands = flow.args.commands as {
    type: string;
    ref?: string;
    startBinding?: { toRef: string };
    endBinding?: { toRef: string };
  }[];
  assert.deepEqual(
    commands.map((command) => command.type),
    ['create_geo', 'create_geo', 'create_arrow', 'create_geo', 'create_arrow'],
  );
  assert.equal(commands[2].startBinding?.toRef, commands[0].ref);
  assert.equal(commands[2].endBinding?.toRef, commands[1].ref);
  assert.equal(commands[4].startBinding?.toRef, commands[1].ref);
  assert.equal(commands[4].endBinding?.toRef, commands[3].ref);
  const task = resolveVoiceCanvas({ action: 'task_status', text: 'Pair on the zoom jump', taskStatus: 'Doing' }, view);
  assert.equal(task.name, 'control_widget');
  assert.equal(task.args.pageId, 'page:second');
});

test('an explicitly selected sketch takes precedence over other visible ink', () => {
  const selected = structuredClone(view);
  selected.selectedIds = ['shape:hand'];
  selected.shapes[1].x = 1900;
  selected.shapes[1].bounds!.x = 1900;
  selected.viewport.w = 2700;
  const result = resolveVoiceCanvas({ action: 'text', text: 'Mark', placement: 'sketch' }, selected);
  assert.ok((result.args.commands as { x: number }[])[0].x < 900);
});

test('structured view commands never dispatch a canvas mutation', () => {
  for (const viewCommand of ['focus_on', 'focus_off', 'fit_canvas', 'zoom_selection']) {
    assert.deepEqual(resolveVoiceCanvas({ action: 'view', viewCommand }, view), {
      name: 'set_canvas_view',
      args: { command: viewCommand },
    });
  }
  assert.throws(() => resolveVoiceCanvas({ action: 'view' }, view));
});
test('recolor selected text without forwarding replacement text', () => {
  const color = 'yellow';
  assert.ok(isColorOnlyEdit({ color }));
  const call = resolveVoiceCanvas(
    { action: 'edit', color },
    {
      ...view,
      selectedIds: ['shape:status'],
      shapes: [{ id: 'shape:status', type: 'text', x: 1, y: 1, text: 'unchanged' }],
    },
  );
  assert.deepEqual(call, { name: 'edit_native_object', args: { target: 'shape:status', color } });
});
test('a structured edit retains movement, alignment and color', () => {
  const expected = {
    objectPlacement: { side: 'above', reference: 'prompt' },
    alignment: { edge: 'left', reference: 'prompt' },
    color: 'green',
  };
  const { name, args } = resolveVoiceCanvas({ action: 'edit', ...expected }, view);
  assert.equal(name, 'edit_native_object');
  assert.deepEqual({ objectPlacement: args.objectPlacement, alignment: args.alignment, color: args.color }, expected);
  assert.equal(args.text, undefined);
});
test('only one requested completion per timer and deadline, even across listener reconnects', () => {
  const saved = new Map<string, string>();
  const storage = {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => {
      saved.set(key, value);
    },
  };
  let id = 'shape:clock';
  let endsAt: number | null = 1000;
  const read = (deadline: number, now: number, checkExpiry = true) =>
    timerReadback(
      {
        timer: { id, running: false, remainingMs: 0 },
        elapsedDeadline: deadline,
      },
      {
        roomId: 'test',
        storage,
        now,
        checkExpiry,
        context: {
          read: () => null,
          timers: () => [{ id, title: 'Clock', durationMs: 1000, endsAt, selected: false }],
        },
      },
    ).completion;
  assert.throws(() => read(1000, 999), /could not be verified/);
  assert.equal(read(1000, 1000, false), 'reading_only');
  assert.equal(read(1000, 1000), 'verified_once');
  assert.equal(read(1000, 1001), 'reading_only');
  endsAt = null;
  assert.throws(() => read(1000, 1002), /could not be verified/);
  endsAt = 2500;
  assert.throws(() => read(1000, 1010), /could not be verified/);
  assert.equal(read(2500, 2500), 'verified_once');
  assert.equal(read(2500, 2600), 'reading_only');
  endsAt = 1000;
  assert.equal(read(1000, 2600), 'reading_only');
  endsAt = 2500;
  id = 'shape:another';
  assert.equal(read(2500, 2600), 'verified_once');
});

test('a timer follow-up is one native layout edit and verifies the corner clear of room controls', () => {
  const command = 'Make it smaller and put it in the top-right corner.';
  const edit = { scale: 0.75, objectPlacement: { corner: 'top-right' } } as const;
  const id = 'shape:timer';
  const input = resolveVoiceCanvas({ action: 'edit', target: id, targetType: 'timer', ...edit }, view);
  assert.equal(input.name, 'edit_native_object');
  assert.equal(input.args.target, id);
  const timer = {
    id,
    type: 'present-widget',
    visibility: 'visible' as const,
    selected: true,
    timer: { running: true, durationMs: 300000, endsAt: 300100 },
  };
  const corner = { x: 240, y: 70 };
  const trace = {
    sessionId: 'session',
    callId: 'call',
    action: 'edit',
    command,
    edit,
    at: 1,
    observedAt: 2,
    pageId: view.pageId,
    viewport: view.viewport,
    selected: [id],
    targets: [id],
    changes: [],
    discrepancies: [],
    tool: { status: 'verified', success: true },
    before: [{ ...timer, bounds: { x: 50, y: 140, w: 400, h: 300 } }],
    after: [{ ...timer, bounds: { ...corner, w: 300, h: 225 } }],
  };
  assert.deepEqual(describeChanges(trace, corner).discrepancies, []);
  const offscreen = { ...trace, after: [{ ...trace.after[0], visibility: 'offscreen' as const }] };
  assert.match(describeChanges(offscreen, corner).discrepancies.join(' '), /offscreen/);
  for (const timerCommand of ['status', 'restart']) {
    assert.deepEqual(
      describeChanges({ ...offscreen, action: 'timer', edit: undefined, timerCommand }).discrepancies,
      [],
    );
  }
  trace.after[0].bounds.y = 16;
  assert.match(describeChanges(trace, corner).discrepancies.join(' '), /position did not appear/);
});

test('selection commands keep the count, edge and gaps together in one edit', () => {
  const batchEdit = { expectedCount: 3, alignEdge: 'left', spacing: 'vertical' };
  assert.deepEqual(resolveVoiceCanvas({ action: 'batch_edit', batchEdit }, view), {
    name: 'edit_canvas_selection',
    args: batchEdit,
  });
  assert.throws(() => resolveVoiceCanvas({ action: 'batch_edit', batchEdit: { expectedCount: 0 } }, view));
});
test('assistant undo is distinct from general history', () => {
  assert.deepEqual(resolveVoiceCanvas({ action: 'undo_edit' }, view), { name: 'undo_assistant_edit', args: {} });
  assert.throws(() => validateRoomCall({ action: 'undo' }));
});
test('viewport pins never become coordinate edits or clock controls', () => {
  for (const corner of ['top-right', 'top-left', 'bottom-right', 'bottom-left']) {
    const plan = { action: 'pin', corner, targetType: 'timer' };
    assert.deepEqual(resolveVoiceCanvas(plan, null), {
      name: 'viewport_pin',
      args: { command: 'pin', corner, targetType: 'timer' },
    });
  }
  assert.equal(resolveVoiceCanvas({ action: 'unpin' }, null).name, 'viewport_pin');
  assert.throws(() => resolveVoiceCanvas({ action: 'pin' }, null), /Choose top left/);
  const resize = resolveVoiceCanvas({ action: 'resize_pin', scale: 0.75, target: 'shape:clock' }, null);
  assert.deepEqual(resize.args.ids, ['shape:clock']);
  assert.equal(resize.name, 'viewport_pin');
  assert.throws(() => resolveVoiceCanvas({ action: 'resize_pin', scale: 0 }, null));
});
test('card moves and chronology are native edits with no text or delivery', () => {
  for (const objectPlacement of [
    { deltaX: 80, deltaY: 0 },
    { side: 'below', reference: 'Feature Requests' },
  ]) {
    const r = resolveVoiceCanvas(
      { action: 'edit', target: 'Device handoff', targetType: 'custom', objectPlacement },
      null,
    );
    assert.equal(r.name, 'edit_native_object');
    assert.deepEqual(r.args.objectPlacement, objectPlacement);
    assert.equal(r.args.text, undefined);
  }
  for (const draftScope of ['selected', 'board']) {
    const batchEdit = { order: 'oldest-first', draftScope };
    assert.deepEqual(resolveVoiceCanvas({ action: 'batch_edit', batchEdit }, null), {
      name: 'edit_canvas_selection',
      args: batchEdit,
    });
  }
});
