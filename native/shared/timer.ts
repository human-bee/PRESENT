import {
  activeTurn,
  agendaDuration,
  agendaSchema,
  type AgendaItem,
  type timerAgendaActions,
} from './timer-agenda';

export type TimerState = {
  durationMs: number;
  endsAt: number | null;
  remainingMs: number;
  agenda?: AgendaItem[];
};
export const timerActions = ['start', 'pause', 'reset', 'restart'] as const;
export type TimerAction = (typeof timerActions)[number];
export type TimerStatus = {
  durationMs: number;
  remainingMs: number;
  running: boolean;
  phase?: ReturnType<typeof activeTurn>;
  next?: AgendaItem;
};

export function readTimer(data: Record<string, unknown>): TimerState {
  const durationMs =
    typeof data.durationMs === 'number' && Number.isFinite(data.durationMs)
      ? Math.max(1000, Math.min(data.durationMs, 86_400_000))
      : 300_000;
  const endsAt = typeof data.endsAt === 'number' && Number.isFinite(data.endsAt) ? data.endsAt : null;
  const remainingMs =
    typeof data.remainingMs === 'number' && Number.isFinite(data.remainingMs)
      ? Math.max(0, Math.min(data.remainingMs, durationMs))
      : durationMs;
  const agenda = Array.isArray(data.agenda) ? agendaSchema.safeParse(data.agenda) : null;
  return {
    durationMs,
    endsAt,
    remainingMs,
    ...(agenda?.success && agendaDuration(agenda.data) === durationMs ? { agenda: agenda.data } : {}),
  };
}

export function remainingTime(timer: TimerState, now: number): number {
  return timer.endsAt === null ? timer.remainingMs : Math.max(0, Math.min(timer.durationMs, timer.endsAt - now));
}

export function timerStatus(timer: TimerState, now: number): TimerStatus {
  const remainingMs = remainingTime(timer, now);
  const phase = activeTurn(timer.agenda, remainingMs);
  const next = phase && timer.agenda?.[phase.index + 1];
  return {
    durationMs: timer.durationMs,
    remainingMs,
    running: timer.endsAt !== null && remainingMs > 0,
    ...(phase ? { phase } : {}),
    ...(next ? { next } : {}),
  };
}

export function changeTimer(timer: TimerState, action: TimerAction, now: number): TimerState {
  if (action === 'reset') return { ...timer, endsAt: null, remainingMs: timer.durationMs };
  if (action === 'restart') return { ...timer, endsAt: now + timer.durationMs, remainingMs: timer.durationMs };
  const remainingMs = remainingTime(timer, now);
  if (action === 'pause') return { ...timer, endsAt: null, remainingMs };
  const restartMs = remainingMs || timer.durationMs;
  return { ...timer, endsAt: now + restartMs, remainingMs: restartMs };
}

export function formatRemaining(milliseconds: number): string {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

type TimerEdit = {
  command: TimerAction | (typeof timerAgendaActions)[number];
  seconds?: number;
  agenda?: AgendaItem[];
};

export function editTimer(timer: TimerState, edit: TimerEdit, now: number): TimerState {
  const { command, seconds } = edit;
  const status = timerStatus(timer, now);
  const { running, remainingMs, phase } = status;
  if (command === 'agenda') {
    const parsed = agendaSchema.safeParse(edit.agenda);
    if (!parsed.success)
      throw new Error('Use 1–8 named items with positive whole seconds, up to 24 hours in total.');
    const durationMs = agendaDuration(parsed.data);
    return {
      durationMs,
      agenda: parsed.data,
      remainingMs: durationMs,
      endsAt: running ? now + durationMs : null,
    };
  }
  if (command === 'next') {
    if (!phase || !status.next) throw new Error('There is no next agenda item.');
    const remaining = remainingMs - phase.remainingMs;
    return { ...timer, remainingMs: remaining, endsAt: running ? now + remaining : null };
  }
  if (command === 'set' || command === 'extend' || command === 'shorten' || command === 'transfer') {
    if (!seconds || !Number.isSafeInteger(seconds) || seconds < 1 || seconds > 86400) {
      throw new Error('Specify a positive number of whole seconds.');
    }
    const agenda = timer.agenda?.map((item) => ({ ...item }));
    if (command === 'set') {
      const durationMs = timer.durationMs + seconds * 1000 - (phase ? phase.seconds * 1000 : timer.durationMs);
      if (durationMs > 86_400_000) throw new Error('The timer cannot run longer than 24 hours.');
      if (agenda && !phase) throw new Error('Reset this completed agenda to choose the first item.');
      if (agenda && phase) agenda[phase.index].seconds = seconds;
      const remaining = remainingMs + seconds * 1000 - (phase?.remainingMs ?? remainingMs);
      return {
        durationMs,
        remainingMs: remaining,
        endsAt: running ? now + remaining : null,
        ...(agenda ? { agenda } : {}),
      };
    }
    const delta = command === 'shorten' ? -seconds : seconds;
    if (command === 'transfer') {
      if (!agenda || !phase || !status.next)
        throw new Error('A transfer needs a current and a next agenda item.');
      if (status.next.seconds <= seconds) throw new Error('Leave at least one second for the next item.');
      agenda[phase.index].seconds += delta;
      agenda[phase.index + 1].seconds -= delta;
      return { ...timer, agenda };
    }
    const durationMs = timer.durationMs + delta * 1000;
    if (durationMs > 86_400_000) throw new Error('The timer cannot run longer than 24 hours.');
    if (durationMs < 1000 || (delta < 0 && (phase?.remainingMs ?? remainingMs) <= seconds * 1000)) {
      throw new Error('Leave some time in the current turn.');
    }
    if (agenda) agenda[phase?.index ?? agenda.length - 1].seconds += delta;
    const remaining = remainingMs + delta * 1000;
    return {
      durationMs,
      remainingMs: remaining,
      endsAt: running ? now + remaining : null,
      ...(agenda ? { agenda } : {}),
    };
  }
  return changeTimer(timer, command, now);
}
