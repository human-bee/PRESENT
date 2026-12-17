import { edgePosition } from '../../shared/voice-native';
import type { CommandTrace, ShapeObservation, ToolOutcome } from '../../shared/dogfood';

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const point = ({ x, y }: ShapeObservation['bounds']) => Math.round(x) + ', ' + Math.round(y);
const dimensions = ({ w, h }: ShapeObservation['bounds']) => Math.round(w) + ' × ' + Math.round(h);
const short = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);
const near = (a: number, b: number) => Math.abs(a - b) < 1;
const matches = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

function positionMatches(trace: CommandTrace, bounds: ShapeObservation['bounds'], timerCorner?: { x: number; y: number }) {
  const placement = trace.edit?.objectPlacement;
  if (!placement) return true;
  if ('deltaX' in placement) {
    const from = trace.before.find(s => s.id === trace.targets[0])?.bounds;
    return from && near(bounds.x, from.x + placement.deltaX) && near(bounds.y, from.y + placement.deltaY);
  }
  if ('x' in placement) return near(bounds.x, placement.x) && near(bounds.y, placement.y);
  if ('corner' in placement) {
    if (timerCorner) return near(bounds.x, timerCorner.x) && near(bounds.y, timerCorner.y);
    const view = trace.viewport, corner = placement.corner;
    if (corner === 'center') return near(bounds.x + bounds.w / 2, view.x + view.w / 2) && near(bounds.y + bounds.h / 2, view.y + view.h / 2);
    return near(bounds.x, corner.endsWith('left') ? view.x + 16 : view.x + view.w - bounds.w - 16) &&
      near(bounds.y, corner.startsWith('top') ? view.y + 16 : view.y + view.h - bounds.h - 16);
  }
  const anchor = trace.after.find(item => item.id === trace.referenceId)?.bounds;
  if (!anchor) return;
  const edge = trace.edit?.alignment?.edge;
  const alignX = edge === 'left' || edge === 'right';
  const alignY = edge === 'top' || edge === 'bottom';
  switch (placement.side) {
    case 'above': return (alignX || near(bounds.x, anchor.x)) && near(bounds.y + bounds.h, anchor.y - 16);
    case 'below': return (alignX || near(bounds.x, anchor.x)) && near(bounds.y, anchor.y + anchor.h + 16);
    case 'left': return (alignY || near(bounds.y, anchor.y)) && near(bounds.x + bounds.w, anchor.x - 16);
    case 'right': return (alignY || near(bounds.y, anchor.y)) && near(bounds.x, anchor.x + anchor.w + 16);
  }
}

export function toolOutcome(result: unknown, failed?: string): ToolOutcome {
  if (failed) return { status: 'failed', message: failed.slice(0, 700), success: false };
  const value = (result ?? {}) as Record<string, unknown>;
  const status = value.error ? 'failed' : typeof value.status === 'string' ? value.status : value.committed ? 'committed' : 'returned';
  const properties: NonNullable<ToolOutcome['properties']> = {};
  for (const [key, change] of Object.entries(value.changes ?? {})) {
    const flag = (change as { status?: string })?.status;
    if (flag === 'applied' || flag === 'failed' || flag === 'already_set' || flag === 'unsupported') properties[key] = flag;
  }
  return {
    status, message: typeof value.error === 'string' ? value.error.slice(0, 700) :
      typeof value.message === 'string' ? value.message.slice(0, 700) : undefined, properties,
    success: !value.error && (['verified', 'success', 'applied', 'completed', 'committed'].includes(status.toLowerCase()) ||
      !!(value.committed || value.updated || value.removed || value.objectId || value.shapeIds || value.timer || value.success)),
  };
}

export function describeChanges(trace: CommandTrace, timerCorner?: { x: number; y: number }) {
  const changes: string[] = [], discrepancies: string[] = [];
  const { edit, tool } = trace;
  const claimed = (property: string) => {
    const result = tool.properties?.[property];
    return result ? result === 'applied' || result === 'already_set' : tool.success;
  };
  for (const id of trace.targets) {
    const before = trace.before.find(item => item.id === id), after = trace.after.find(item => item.id === id);
    const changed = (detail: string) => changes.push(id + ' · ' + detail);
    const mismatch = (detail: string) => discrepancies.push(id + ' · ' + detail);
    const removal = ['remove', 'remove_object'].includes(trace.action) || trace.removedIds?.includes(id);
    if (!after) {
      changed(before ? 'Removed from this page.' : 'Object missing on this page.');
      if (tool.success && !removal) mismatch('The target is missing after the command.');
      continue;
    }
    if (removal && tool.success) mismatch('The object is still on the page.');
    if (!before && after.timer) {
      const seconds = Math.round(after.timer.durationMs / 1000);
      const duration = seconds % 60 ? seconds + ' seconds' : seconds / 60 + (seconds === 60 ? ' minute' : ' minutes');
      changed('Created a timer for ' + duration + ' at ' + point(after.bounds) + '. It was ' + (after.timer.running ? 'running.' : 'paused.'));
    } else if (!before) changed('Created ' + after.type + ' at ' + point(after.bounds) + '.');
    else {
      if (point(before.bounds) !== point(after.bounds)) changed('Position ' + point(before.bounds) + ' → ' + point(after.bounds));
      if (dimensions(before.bounds) !== dimensions(after.bounds)) changed('Size ' + dimensions(before.bounds) + ' → ' + dimensions(after.bounds));
      for (const key of ['text', 'title', 'color', 'labelColor', 'bindings', 'timer', 'selected', 'visibility'] as const) {
        if (!equal(before[key], after[key])) changed(key + ' ' + short(before[key] ?? 'empty') + ' → ' + short(after[key] ?? 'empty'));
      }
    }
    // Status and playback operate on the shared clock, even outside this viewport.
    // Keep checking visibility for creation and visual edits.
    const offscreenClock = after.visibility === 'offscreen' && trace.action === 'timer' &&
      trace.timerCommand && before?.timer && after.timer;
    if (tool.success && !removal && !offscreenClock && ['hidden', 'unmounted', 'offscreen'].includes(after.visibility)) {
      mismatch('The target was ' + after.visibility + ' in the listener’s view.');
    }
    if (trace.batchEdit && tool.success && before?.painted && after.painted) {
      if (!trace.viewAfter && point(before.bounds) !== point(after.bounds) && near(before.painted.x, after.painted.x) &&
        near(before.painted.y, after.painted.y)) mismatch('The rendered position did not change.');
      if (after.type === 'text' && trace.batchEdit.color && before.color !== after.color &&
          before.painted.ink && before.painted.ink === after.painted.ink) mismatch('The rendered color did not change.');
    }
    if (edit && id === trace.targets[0]) {
      if (edit.objectPlacement && claimed('move') && positionMatches(trace, after.bounds, timerCorner) === false) mismatch('The requested position did not appear.');
      if (edit.alignment && claimed('align')) {
        const anchor = trace.after.find(item => item.id === trace.alignmentId);
        const edge = edit.alignment.edge;
        if (!anchor || !near(edgePosition(after.bounds, edge), edgePosition(anchor.bounds, edge))) {
          mismatch('The ' + edge + ' edge did not align with the reference.');
        }
      }
      if (before && edit.scale && claimed('resize')) {
        const w = Math.max(before.timer ? 220 : 0, before.bounds.w * edit.scale);
        const h = Math.max(before.timer ? 160 : 0, before.bounds.h * edit.scale);
        if (!near(after.bounds.w, w) || !near(after.bounds.h, h)) mismatch('The size did not match the requested scale.');
      }
      for (const property of ['color', 'labelColor', 'text'] as const) {
        if (edit[property] !== undefined && claimed(property) && (after[property] ?? '') !== edit[property]!.slice(0, 500)) {
          mismatch('The requested ' + property + ' did not appear.');
        }
      }
      if (before?.painted && after.painted) {
        if (!trace.viewAfter && ((edit.objectPlacement && claimed('move')) || (edit.alignment && claimed('align'))) && point(before.bounds) !== point(after.bounds) &&
          near(before.painted.x, after.painted.x) && near(before.painted.y, after.painted.y)) {
          mismatch('The editor moved the object but its rendered position stayed the same.');
        }
        if (after.type === 'text' && edit.color && claimed('color') && before.color !== edit.color && after.color === edit.color &&
          before.painted.ink && before.painted.ink === after.painted.ink) mismatch('The rendered text color did not change.');
        if (edit.text && claimed('text') && after.painted.text !== undefined && !matches(after.painted.text, edit.text.slice(0, 500))) {
          mismatch('The displayed label differs from the requested text.');
        }
      }
    }
    if (after.timer && tool.success && trace.timerCommand) {
      if (['start', 'restart'].includes(trace.timerCommand) && !after.timer.running) mismatch('The timer is stopped.');
      if (trace.timerCommand === 'pause' && after.timer.running) mismatch('The timer is still running.');
      if (trace.seconds && ['start', 'set'].includes(trace.timerCommand) && after.timer.durationMs !== trace.seconds * 1000) mismatch('The timer has the wrong duration.');
    }
  }
  if (!changes.length) changes.push(trace.targets.length ? 'No observed canvas properties changed.' : 'No canvas target could be identified.');
  return { changes: changes.slice(0, 24).map(line => line.slice(0, 1400)), discrepancies: [...new Set(discrepancies)].slice(0, 24) };
}
