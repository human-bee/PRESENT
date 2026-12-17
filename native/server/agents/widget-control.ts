import { z } from 'zod';
import { pageIdSchema } from '../../shared/room';
import { taskStatuses } from '../../shared/task-details';
import { shapeIdForObject } from '../../shared/tldraw-adapter';
import type { PresentWidgetShape } from '../../shared/tldraw-schema';
import type { TLRecord } from '@tldraw/tlschema';
import type { JsonObject } from '@tldraw/utils';
import type { getCanvasRecords, transactCanvas } from '../room-store';
import { requireCanvasPage } from '../tldraw-operations';
import { isShapeOnPage } from './canvas-tools';
import { AgentError } from './contract';

export const controlWidgetSchema = z
  .object({
    pageId: pageIdSchema,
    id: z
      .string()
      .regex(/^(?:shape:)?[\w-]{1,100}$/)
      .optional(),
    command: z.enum(['task_status', 'add_task', 'decision']),
    text: z.string().trim().min(1).max(300),
    status: z.enum(taskStatuses).optional(),
    owner: z.string().trim().max(80).optional(),
  })
  .strict();

const key = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function candidates(records: TLRecord[], pageId: string, capability: string) {
  requireCanvasPage(records, pageId);
  const map = new Map<string, TLRecord>(records.map((item) => [item.id, item]));
  return records.filter(
    (r): r is PresentWidgetShape =>
      r.typeName === 'shape' &&
      r.type === 'present-widget' &&
      r.props.data.capability === capability &&
      isShapeOnPage(r, pageId, map),
  );
}
const object = (v: unknown): JsonObject =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {};
function matches(shape: PresentWidgetShape, prefix: string, text: string) {
  return Object.entries(object(shape.props.data.state)).filter(([id, row]) => {
    const item = object(row);
    return (
      id.startsWith(prefix + ':') &&
      id === prefix + ':' + item.id &&
      key(String(prefix === 'task' ? item.title : item.text)) === key(text)
    );
  });
}
type Change = z.infer<typeof controlWidgetSchema> & {
  roomId: string;
  actor: string;
  selection: string[];
  requestId: string;
};
export function controlWidget(
  input: Change,
  store: { getCanvasRecords: typeof getCanvasRecords; transactCanvas?: typeof transactCanvas },
) {
  if (!store.transactCanvas) throw new AgentError('Widget updates are unavailable.', 503);
  const { pageId, roomId, actor, requestId, command, text, status, owner } = input;
  const decision = command === 'decision';
  if (!key(text) || (command === 'task_status' && !status))
    throw new AgentError('Specify the task title and requested status.', 400);
  function resolve(records: TLRecord[]) {
    const all = candidates(records, pageId, decision ? 'brief' : 'kanban');
    const selected = new Set(input.selection.map(shapeIdForObject));
    const selection = all.filter((item) => selected.has(item.id));
    const eligible = input.id
      ? all.filter((item) => item.id === shapeIdForObject(input.id!))
      : selection.length
        ? selection
        : all;
    const options =
      command === 'task_status' ? eligible.filter((item) => matches(item, 'task', text).length) : eligible;
    if (options.length !== 1)
      throw new AgentError(
        options.length
          ? 'Select one matching widget first.'
          : 'No matching widget or named task on this page.',
        409,
      );
    const shape = options[0];
    if (shape.isLocked) throw new AgentError('Unlock the widget before editing it.', 409);
    const found = matches(shape, decision ? 'decision' : 'task', text);
    if (found.length > 1) throw new AgentError('More than one entry matches. Use distinct names.', 409);
    return { shape, entry: found[0] };
  }
  const first = resolve(store.getCanvasRecords(roomId));
  const previous = first.entry ? object(first.entry[1]) : null;
  if (previous && (command !== 'task_status' || previous.status === status))
    return { id: first.shape.id, alreadyApplied: true };
  const result = store.transactCanvas(
    roomId,
    { command, shapeId: first.shape.id, pageId, text, ...(status && { status }), ...(owner && { owner }) },
    actor,
    (records) => {
      const { shape, entry } = resolve(records);
      if (shape.id !== first.shape.id || entry?.[0] !== first.entry?.[0])
        throw new AgentError('The target changed. Check the board again.', 409);
      const state = object(shape.props.data.state);
      const prefix = decision ? 'decision' : 'task';
      const id = 'voice-' + requestId.slice(-28);
      if (
        !entry &&
        Object.keys(state).filter((k) => k.startsWith(prefix + ':') && state[k]).length >=
          (decision ? 30 : 40)
      )
        throw new AgentError('The widget is full.', 409);
      const row = entry
        ? { ...object(entry[1]), status: status! }
        : {
            id,
            at: Date.now(),
            createdBy: actor,
            ...(decision
              ? { text }
              : { title: text, owner: owner ?? '', priority: 'medium', status: status ?? 'To do' }),
          };
      const next = { ...state, [entry?.[0] ?? prefix + ':' + id]: row };
      if (Buffer.byteLength(JSON.stringify(next)) > 16000)
        throw new AgentError('This edit would exceed the widget limit.', 409);
      return {
        updates: [{ id: shape.id, type: shape.type, props: { data: { ...shape.props.data, state: next } } }],
      };
    },
    { requestId },
  );
  return {
    updated: first.shape.id,
    revision: result.revision,
    committed: true,
    command,
    text,
    ...(status && { status }),
  };
}
