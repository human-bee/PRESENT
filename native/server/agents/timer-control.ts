import type { TLRecord } from '@tldraw/tlschema';
import { z } from 'zod';
import { pageIdSchema } from '../../shared/room';
import { shapeIdForObject } from '../../shared/tldraw-adapter';
import type { PresentWidgetShape } from '../../shared/tldraw-schema';
import { agendaSchema, timerAgendaActions } from '../../shared/timer-agenda';
import { editTimer, readTimer, timerActions, timerStatus } from '../../shared/timer';
import type { getCanvasRecords, transactCanvas } from '../room-store';
import { requireCanvasPage } from '../tldraw-operations';
import { isShapeOnPage } from './canvas-tools';
import { AgentError } from './contract';

export const timerControlSchema = z
  .object({
    pageId: pageIdSchema,
    id: z
      .string()
      .regex(/^(?:shape:)?[\w-]{1,100}$/)
      .optional(),
    command: z.enum(['status', ...timerActions, ...timerAgendaActions]),
    seconds: z.number().int().min(1).max(86_400).optional(),
    agenda: agendaSchema.optional(),
    title: z.string().trim().min(1).max(100).optional(),
  })
  .strict();
type Target = z.infer<typeof timerControlSchema> & { selection: string[] };

function chooseTimer(records: TLRecord[], target: Target) {
  const pageId = requireCanvasPage(records, target.pageId);
  const byId = new Map<string, TLRecord>(records.map((record) => [record.id, record]));
  const pageTimers = records.filter(
    (record): record is PresentWidgetShape =>
      record.typeName === 'shape' &&
      record.type === 'present-widget' &&
      record.props.kind === 'timer' &&
      isShapeOnPage(record, pageId, byId),
  );
  const normalized = (title: string) =>
    title
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\bstand[\s‐‑–-]+up\b/gu, 'standup')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const title = normalized(target.title ?? '');
  const exactTitle = pageTimers.filter((item) => normalized(item.props.title) === title);
  const timers = !title
    ? pageTimers
    : exactTitle.length
      ? exactTitle
      : pageTimers.filter((item) => (' ' + normalized(item.props.title) + ' ').includes(' ' + title + ' '));
  if (target.id) {
    const id = shapeIdForObject(target.id);
    const exact = timers.find((shape) => shape.id === id);
    if (!exact)
      throw new AgentError('That exact timer is missing from the current page. Look at the canvas again.', 404);
    return exact;
  }
  const selection = new Set(target.selection.map(shapeIdForObject));
  const selected = timers.filter((shape) => selection.has(shape.id));
  const candidates = selected.length ? selected : timers;
  if (!candidates.length)
    throw new AgentError(
      title ? 'There is no matching timer on this page.' : 'There is no timer on this page.',
      404,
    );
  if (candidates.length !== 1)
    throw new AgentError('Which timer? Select one or supply its exact ID from a canvas read.', 409);
  return candidates[0];
}

export function controlRoomTimer(
  input: Target & { roomId: string; actor: string; requestId: string },
  store: {
    getCanvasRecords: typeof getCanvasRecords;
    transactCanvas?: typeof transactCanvas;
  },
) {
  const { roomId, actor, requestId, pageId, command } = input;
  if (['set', 'extend', 'shorten', 'transfer'].includes(command) !== (input.seconds !== undefined))
    throw new AgentError('Specify seconds only for set, extend, shorten, or transfer.', 400);
  if ((command === 'agenda') !== (input.agenda !== undefined))
    throw new AgentError('Specify agenda items only when setting the agenda.', 400);
  const shape = chooseTimer(store.getCanvasRecords(roomId), input);
  if (command === 'status') {
    const timer = readTimer(shape.props.data);
    const now = Date.now();
    const status = timerStatus(timer, now);
    return {
      timer: { id: shape.id, title: shape.props.title, ...status },
      // A paused clock or an agenda boundary is not a completed countdown.
      ...(timer.endsAt !== null && timer.endsAt > 0 && timer.endsAt <= now && status.remainingMs === 0
        ? { elapsedDeadline: timer.endsAt } : {}),
    };
  }
  if (!store.transactCanvas) throw new AgentError('Timer controls are unavailable in this room.', 503);

  const state = store.transactCanvas(
    roomId,
    {
      id: shape.id,
      pageId,
      command,
      ...(input.seconds ? { seconds: input.seconds } : {}),
      ...(input.agenda ? { agenda: input.agenda } : {}),
    },
    actor,
    (records) => {
      const live = chooseTimer(records, { ...input, id: shape.id });
      if (live.isLocked) throw new AgentError('Unlock this timer before changing it.', 409);
      let next: ReturnType<typeof editTimer>;
      try {
        next = editTimer(
          readTimer(live.props.data),
          { command, seconds: input.seconds, agenda: input.agenda },
          Date.now(),
        );
      } catch (error) {
        throw new AgentError(error instanceof Error ? error.message : 'Check the timer settings.', 409);
      }
      return { updates: [{ id: live.id, type: live.type, props: { data: { ...live.props.data, ...next } } }] };
    },
    { requestId },
  );
  const saved = state.objects.find(
    (object) => shapeIdForObject(object.id) === shape.id && object.kind === 'timer',
  );
  if (!saved) throw new AgentError('The timer is no longer available.', 404);
  return {
    updated: shape.id,
    revision: state.revision,
    committed: true,
    timer: { id: shape.id, title: saved.title, ...timerStatus(readTimer(saved.data), Date.now()) },
  };
}
