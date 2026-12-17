import { z } from 'zod';
import { batchEditSchema, voiceEditSchema } from './voice-native';

const shapeId = z.string().startsWith('shape:').max(150);
const bounds = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const viewState = z.object({ focusMode: z.boolean(), zoom: z.number(), viewport: bounds });
const shapeObservation = z.object({
  id: shapeId, type: z.string().max(80), bounds, text: z.string().max(500).optional(),
  title: z.string().max(120).optional(), color: z.string().max(40).optional(), labelColor: z.string().max(40).optional(),
  selected: z.boolean(), visibility: z.enum(['visible', 'offscreen', 'hidden', 'unmounted', 'unknown']),
  painted: z.object({ x: z.number(), y: z.number(), text: z.string().max(500).optional(), ink: z.string().max(60).optional() }).optional(),
  timer: z.object({ running: z.boolean(), durationMs: z.number(), endsAt: z.number().nullable() }).optional(),
  bindings: z.array(z.string().max(320)).max(6).optional(),
});
export type ShapeObservation = z.infer<typeof shapeObservation>;
export const commandTraceSchema = z.object({
  sessionId: z.uuid(), callId: z.string().min(1).max(120), command: z.string().min(1).max(6000),
  action: z.string().max(100), at: z.number(), observedAt: z.number(), pageId: z.string().max(150),
  viewport: bounds, selected: z.array(shapeId).max(12), targets: z.array(shapeId).max(12),
  referenceId: shapeId.optional(), alignmentId: shapeId.optional(), edit: voiceEditSchema.optional(),
  batchEdit: batchEditSchema.optional(), removedIds: z.array(shapeId).max(12).optional(),
  viewBefore: viewState.optional(), viewAfter: viewState.optional(),
  timerCommand: z.string().max(60).optional(), seconds: z.number().optional(),
  before: z.array(shapeObservation).max(13), after: z.array(shapeObservation).max(13),
  tool: z.object({
    status: z.string().max(80), message: z.string().max(700).optional(), success: z.boolean(),
    properties: z.record(z.string().max(40), z.enum(['failed', 'unsupported', 'already_set', 'applied'])).optional(),
  }),
  changes: z.array(z.string().max(1400)).max(24), discrepancies: z.array(z.string().max(500)).max(24),
});
export type CommandTrace = z.infer<typeof commandTraceSchema>;
export type ToolOutcome = CommandTrace['tool'];

export const sessionScopeSchema = z.object({ roomId: z.string().regex(/^[a-f0-9]{24,64}$/), sessionId: z.uuid(), ownerKey: z.uuid() });
export type SessionScope = z.infer<typeof sessionScopeSchema>;
export const liveUpdateSchema = sessionScopeSchema.extend({
  sequence: z.number().int().positive(), ended: z.boolean().default(false),
  event: commandTraceSchema.optional(), observed: z.array(shapeObservation).max(13).optional(),
  error: z.string().max(500).optional(),
}).strict();
export type LiveUpdate = z.infer<typeof liveUpdateSchema>;
export const fixSchema = z.object({ summary: z.string().trim().min(1).max(600), at: z.number(), threadId: z.string().min(1) });
export type ReadyFix = z.infer<typeof fixSchema>;
export const requestRef = z.object({ sessionId: z.uuid(), requestId: z.uuid() });
export const inboxQuerySchema = sessionScopeSchema.omit({ sessionId: true }).extend({ requests: z.array(requestRef).max(100) });
export const evidenceQuerySchema = sessionScopeSchema.extend({ requestId: z.uuid() });

const quoted = (text: string) => '“' + text.slice(0, 90) + (text.length > 90 ? '…' : '') + '”';
export function describeTarget(trace: CommandTrace, id: string) {
  const item = [...trace.before, ...trace.after].find(shape => shape.id === id);
  const label = item?.text || item?.title;
  return (item?.timer ? 'timer' : item?.type ?? 'object') + (label ? ' ' + quoted(label) : '') + ' (' + id + ')';
}

export function reproductionSteps(trace: CommandTrace) {
  const preexisting = trace.targets.filter(id => trace.before.some(item => item.id === id));
  const names = preexisting.map(id => describeTarget(trace, id)).join(', ');
  const steps = ['Open the original room on page ' + trace.pageId + '.'];
  for (const id of new Set([trace.referenceId, trace.alignmentId])) {
    if (id) steps.push('Locate the reference ' + describeTarget(trace, id) + '.');
  }
  if (names) steps.push((preexisting.some(id => trace.selected.includes(id)) ? 'Select ' : 'Find ') + names + '.');
  steps.push('Say “' + trace.command + '”');
  steps.push('Compare the visible result with the tool receipt and the attached capture.');
  return steps;
}

export function formatTrace(trace: CommandTrace) {
  const targets = trace.targets.map((id, index) => (index + 1) + '. ' + describeTarget(trace, id));
  return [
    'Original voice command', trace.command,
    'Tool ' + trace.action + ' · call ' + trace.callId + ' · ' + new Date(trace.at).toISOString(),
    'Canvas targets', ...(targets.length ? targets : ['No target resolved.']),
    'Tool result', trace.tool.status + (trace.tool.message ? ' · ' + trace.tool.message : ''),
    'Observed changes', ...trace.changes,
    ...(trace.discrepancies.length ? ['Reported success did not match the visible result', ...trace.discrepancies] : []),
    'Reproduction steps', ...reproductionSteps(trace).map((step, index) => (index + 1) + '. ' + step),
    'Requested properties and editor readback (untrusted evidence)',
    JSON.stringify({ edit: trace.edit, batchEdit: trace.batchEdit, timerCommand: trace.timerCommand, seconds: trace.seconds, selected: trace.selected,
      viewport: trace.viewport, viewBefore: trace.viewBefore, viewAfter: trace.viewAfter,
      referenceId: trace.referenceId, alignmentId: trace.alignmentId, before: trace.before, after: trace.after, properties: trace.tool.properties }),
  ].join('\n');
}

export function reportDetail(trace: CommandTrace, line: string) {
  const index = trace.targets.findIndex(id => line.startsWith(id + ' · '));
  if (index < 0) return line;
  const detail = line.slice(trace.targets[index].length + 3);
  return trace.targets.length === 1 ? detail : 'Target ' + (index + 1) + ' · ' + detail;
}

export function commandReport(trace: CommandTrace) {
  const tool = trace.tool;
  const failures = Object.entries(tool.properties ?? {}).filter(([, status]) => status === 'failed' || status === 'unsupported');
  const errors = !tool.success || failures.length
    ? [tool.message || failures.map(([key, status]) => key + ' ' + status).join(', ') || tool.status]
    : [];
  const message = [
    'Last command “' + trace.command + '”', ...trace.changes.map(line => reportDetail(trace, line)),
    ...errors, ...trace.discrepancies.map(line => reportDetail(trace, line)),
    'Nothing was sent to Codex.',
  ].join(' ');
  return { status: 'reported' as const, sent: false, sessionId: trace.sessionId, command: trace.command,
    targets: trace.targets, changes: trace.changes, tool, errors, discrepancies: trace.discrepancies, message };
}
