import { type Editor, type TLShapeId } from 'tldraw';
import { type CommandTrace, type LiveUpdate, type SessionScope } from '../../shared/dogfood';
import { checkDraftLayout, savedDraftCards } from '../requests/draft-layout';
import { assistantTargets } from '../tldraw/assistant-history';
import { timerCornerPoint } from '../tldraw/voice-edit';
import { batchEditSchema, voiceEditSchema } from '../../shared/voice-native';
import { asShapeId, captureIncident, findObject, observeObjects, rect } from '../tldraw/incident';
import { describeChanges, toolOutcome } from './observed-changes';
import { lastCommandStore } from './last-command';

function ownerKey(roomId: string) {
  const key = 'present:feedback-owner:' + roomId;
  const generated = crypto.randomUUID();
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    localStorage.setItem(key, generated);
  } catch { /* A private browser can use the owner key for this visit. */ }
  return generated;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const object = (value: unknown) => value && typeof value === 'object' ? value as Record<string, unknown> : {};
const ids = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((id): id is string => typeof id === 'string').map(asShapeId);
type Invocation = { selectedIds?: string[]; sessionId: string; command: string; callId: string; action: string; args: Record<string, unknown> };
type Incident = { trace: CommandTrace; image: Promise<string | undefined> };

function readView(editor: Editor) {
  return { focusMode: editor.getInstanceState().isFocusMode, zoom: editor.getZoomLevel(), viewport: rect(editor.getViewportPageBounds()) };
}

function startTrace(editor: Editor, input: Invocation) {
  const { args, action } = input;
  const snapshot = input.selectedIds ? ids(input.selectedIds) : [...editor.getSelectedShapeIds()];
  const selected = snapshot.slice(0, 12);
  const batchEdit = action === 'batch_edit' ? batchEditSchema.safeParse(args.batchEdit).data : undefined;
  const explicit = typeof args.target === 'string' ? args.target : undefined;
  const directed = explicit && findObject(editor, explicit);
  const timerControl = action === 'timer' || args.targetType === 'timer';
  let targets: TLShapeId[] = [];
  if (action === 'undo_edit') targets = assistantTargets(editor).slice(0, 12);
  else if ((action === 'pin' || action === 'resize_pin' || action === 'unpin') && args.ids) targets = ids(args.ids);
  else if (action === 'batch_edit') {
    targets = selected;
    if (batchEdit?.order) {
      // The board may be selected while the edit affects only its cards.
      try { targets = savedDraftCards(editor, snapshot, batchEdit).cards.slice(0, 12).map(c => c.shape.id); }
      catch { /* Let the editor return the precise error in the receipt. */ }
    }
  }
  else if (action === 'view') targets = args.viewCommand === 'zoom_selection' ? selected : [];
  else if (explicit) targets = directed ? [directed] : explicit.startsWith('shape:') ? [asShapeId(explicit)] : [];
  else if (timerControl) {
    const timers = editor.getCurrentPageShapes().filter(shape => shape.type === 'present-widget' && shape.props.kind === 'timer');
    const picked = timers.filter(shape => selected.includes(shape.id));
    if (picked.length === 1) targets = [picked[0].id];
    else if (timers.length === 1 && (args.timerCommand || action === 'edit' || action === 'pin' || action === 'resize_pin' || action === 'unpin')) targets = [timers[0].id];
  } else if (!['text', 'shape', 'arrow', 'note', 'flow', 'ink', 'widget', 'generate_image', 'applet'].includes(action)) {
    targets = selected;
  }
  if (Array.isArray(args.callouts)) {
    targets = args.callouts.flatMap(item => {
      const target = object(item).target;
      const id = findObject(editor, typeof target === 'string' ? target : undefined);
      return id ? [id] : [];
    });
  }
  const { target, targetType, objectPlacement, alignment, scale, color, labelColor, text } = args;
  const edit = action === 'edit' ? voiceEditSchema.safeParse({ target, targetType, objectPlacement, alignment, scale, color, labelColor, text }).data : undefined;
  const reference = object(objectPlacement).reference;
  const referenceId = typeof reference === 'string' ? findObject(editor, reference, targets[0]) : undefined;
  const alignmentId = edit?.alignment && findObject(editor, edit.alignment.reference, targets[0]);
  const tracked = [...targets, ...[referenceId, alignmentId].filter((id): id is TLShapeId => !!id)];
  const trace: CommandTrace = {
    command: input.command.slice(0, 6000), callId: input.callId, action, at: Date.now(), observedAt: 0,
    pageId: editor.getCurrentPageId(), sessionId: input.sessionId, viewport: rect(editor.getViewportPageBounds()),
    targets, selected, referenceId, alignmentId, edit,
    batchEdit,
    viewBefore: action === 'view' ? readView(editor) : undefined,
    timerCommand: action === 'timer' ? String(args.timerCommand ?? 'start') : undefined,
    seconds: typeof args.seconds === 'number' ? args.seconds : undefined,
    before: observeObjects(editor, tracked), after: [], changes: [], discrepancies: [],
    tool: { status: 'pending', success: false },
  };
  return trace;
}

async function finishTrace(editor: Editor, trace: CommandTrace, result: unknown, error?: string): Promise<Incident> {
  const value = object(result);
  trace.tool = toolOutcome(result, error);
  if (trace.action === 'undo_edit') trace.removedIds = ids(value.removedIds).slice(0, 12);
  const reported = ids(value.shapeId ?? value.shapeIds ?? value.objectId ?? value.objectIds ??
    value.updated ?? value.removed ?? object(value.timer).id ?? value.targetIds).slice(0, 12);
  trace.targets = [...new Set([...trace.targets, ...reported])].slice(0, 12);
  const tracked = [...trace.targets, ...[trace.referenceId, trace.alignmentId].filter((id): id is string => !!id)];
  const until = Date.now() + 750;
  // Server receipts may precede the shared document update. Check paint after sync.
  do {
    await wait(50);
    if (editor.getCurrentPageId() !== trace.pageId) break;
    trace.after = observeObjects(editor, tracked);
    if (!reported.length || reported.every(id => {
      const after = trace.after.find(item => item.id === id);
      if (trace.action === 'remove' || trace.removedIds?.includes(id)) return !after;
      return after && after.visibility !== 'unmounted' &&
        (trace.action !== 'timer' || !trace.timerCommand || !['pause','start','restart'].includes(trace.timerCommand) ||
          after.timer?.running === (trace.timerCommand !== 'pause'));
    })) break;
  } while (Date.now() < until);
  trace.observedAt = Date.now();
  if (trace.action === 'pin' || trace.action === 'resize_pin' || trace.action === 'unpin') {
    if (trace.tool.success && typeof value.message === 'string') trace.changes.push(value.message);
  } else if (trace.viewBefore) {
    const before = trace.viewBefore, after = trace.viewAfter = readView(editor);
    const describe = (state: typeof before) => 'Focus Mode ' + (state.focusMode ? 'on' : 'off') +
      ', zoom ' + Math.round(state.zoom * 100) + '%, origin ' + Math.round(state.viewport.x) + ', ' + Math.round(state.viewport.y);
    trace.changes.push(describe(before) + ' → ' + describe(after));
    if (trace.tool.success && (after.focusMode !== value.focusMode || after.zoom !== value.zoom)) {
      trace.discrepancies.push('The current focus or zoom differs from the view the tool reported.');
    }
  } else {
    const viewport = editor.getViewportPageBounds();
    if ((trace.action === 'edit' || trace.action === 'batch_edit') && (viewport.x !== trace.viewport.x || viewport.y !== trace.viewport.y || viewport.w !== trace.viewport.w)) {
      trace.viewAfter = readView(editor);
    }
    const placement = trace.edit?.objectPlacement;
    const target = trace.after.find(item => item.id === trace.targets[0]);
    const corner = target?.timer && placement && 'corner' in placement && placement.corner !== 'center'
      ? timerCornerPoint(editor, placement.corner, target.bounds) : undefined;
    Object.assign(trace, describeChanges(trace, corner));
    if (trace.tool.success && trace.batchEdit?.order) {
      const issue = Array.isArray(value.objects) ? checkDraftLayout(editor, value.objects, Number(value.columns))
        : 'Missing the final draft card positions.';
      if (issue) trace.discrepancies.push(issue);
    } else if (trace.tool.success && trace.batchEdit && Array.isArray(value.objects)) {
      for (const item of value.objects) {
        const before = trace.before.find(shape => shape.id === item.id);
        const after = trace.after.find(shape => shape.id === item.id);
        if (!before || !after) continue;
        const stale = Math.abs(after.bounds.x - before.bounds.x - item.dx) > .75 ||
          Math.abs(after.bounds.y - before.bounds.y - item.dy) > .75 ||
          Math.abs(after.bounds.w - item.w) > .75 || Math.abs(after.bounds.h - item.h) > .75 ||
          after.color !== item.color;
        if (stale && trace.discrepancies.length < 24) trace.discrepancies.push(item.id + ' · The batch change did not persist.');
      }
    }
  }
  return { trace, image: captureIncident(editor, trace).catch(() => undefined) };
}

export function createDogfoodSession(roomId: string, editor: Editor | null) {
  const tabId = crypto.randomUUID();
  const key = ownerKey(roomId);
  const history = lastCommandStore(roomId, key);
  let voiceId: string | undefined;
  let last: Promise<Incident | undefined> | undefined;
  let live: SessionScope | undefined;
  let sequence = 1, lastUpdate = 0;
  let previous = '';
  let watched: string[] = [];
  let interval: ReturnType<typeof setInterval> | undefined;
  const scope = (): SessionScope => ({ roomId, ownerKey: key, sessionId: voiceId ?? tabId });

  const push = (event?: CommandTrace, ended?: boolean, error?: string) => {
    if (!live || !editor || (event && event.sessionId !== live.sessionId)) return;
    if (event) watched = [...new Set([...event.targets, ...watched])].slice(0, 12);
    const observed = ended ? undefined : observeObjects(editor, watched);
    const snapshot = JSON.stringify(observed);
    if (!event && !ended && !error && snapshot === previous && Date.now() - lastUpdate < 10_000) return;
    previous = snapshot;
    lastUpdate = Date.now();
    const body: LiveUpdate = { ...live, sequence: ++sequence, ended: !!ended, event, observed, error };
    void fetch('/api/feature-requests/live', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), keepalive: !!ended }).catch(() => {});
  };
  const onError = (event: ErrorEvent) => push(undefined, false, event.message.slice(0, 500));
  const stop = () => {
    clearInterval(interval);
    window.removeEventListener('pagehide', stop);
    window.removeEventListener('error', onError);
    if (live) push(undefined, true);
    live = undefined;
    watched = [];
    previous = '';
  };
  return {
    scope,
    startVoice(id: string) {
      if (id === voiceId) return;
      stop();
      voiceId = id;
    },
    endVoice(id: string) {
      if (voiceId !== id) return;
      stop();
      voiceId = undefined;
    },
    stop,
    beginDebug(sessionId: string, trace?: CommandTrace) {
      if (scope().sessionId !== sessionId || live?.sessionId === sessionId || !editor) return;
      live = scope();
      watched = trace?.targets ?? editor.getSelectedShapeIds().slice(0, 12);
      window.addEventListener('pagehide', stop);
      window.addEventListener('error', onError);
      interval = setInterval(() => push(), 1000);
    },
    async recent() {
      if (!last) return history.read();
      const incident = await last;
      if (!incident) return;
      return { trace: incident.trace, image: await incident.image };
    },
    async track(input: Invocation, run: () => Promise<unknown>) {
      if (!editor || input.sessionId !== voiceId || !input.command ||
          ['feature_request', 'read_selection', 'look', 'read_room', 'recall_room', 'read_canvas', 'apps'].includes(input.action)) return run();
      let trace: CommandTrace;
      try { trace = startTrace(editor, input); } catch { last = undefined; return run(); }
      const operation = run();
      const evidence = operation.then(
        result => finishTrace(editor, trace, result),
        cause => finishTrace(editor, trace, undefined, cause instanceof Error ? cause.message : 'Tool failed.'),
      ).catch(() => undefined);
      last = evidence;
      const incident = await evidence;
      if (incident && last === evidence) history.save(incident.trace, incident.image);
      if (incident && voiceId === input.sessionId) push(incident.trace);
      const receipt = await operation;
      if (incident?.trace.discrepancies.length) {
        return { ...object(receipt), status: 'mismatch', success: false,
          message: 'The tool reported success, but the canvas check found a mismatch. ' + incident.trace.discrepancies.join(' '),
          discrepancies: incident.trace.discrepancies };
      }
      return receipt;
    },
  };
}
export type DogfoodSession = ReturnType<typeof createDogfoodSession>;
