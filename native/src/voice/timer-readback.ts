import type { CanvasContextProvider } from '../../shared/canvas-commands';

type Readback = {
  roomId: string;
  context?: CanvasContextProvider;
  checkExpiry?: boolean;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  now?: number;
};

// This is a reply to a status question, never a scheduled alarm. A tool call
// without a matching question can supply a reading but cannot announce expiry.
export function timerReadback(
  result: unknown,
  { roomId, context, checkExpiry = false, storage, now = Date.now() }: Readback,
) {
  if (!result || typeof result !== 'object' || !('timer' in result)) throw new Error('No timer reading was returned.');
  const { elapsedDeadline, ...reading } = result as Record<string, unknown>;
  const { timer } = reading;
  const timeOnly = { ...reading, completion: 'reading_only' };
  if (!timer || typeof timer !== 'object' || !('id' in timer) || typeof timer.id !== 'string' ||
      !('running' in timer) || timer.running !== false || !('remainingMs' in timer) || timer.remainingMs !== 0 ||
      typeof elapsedDeadline !== 'number' || reading.success === false) return timeOnly;

  // Recheck the same run against the native page after the server round trip.
  // Restarting, extending, pausing or deleting the timer invalidates the reply.
  const live = context?.timers?.().find(item => item.id === timer.id);
  if (!live || live.endsAt !== elapsedDeadline || !(elapsedDeadline > 0 && elapsedDeadline <= now)) {
    throw new Error('The timer changed or its deadline could not be verified. Check its current time again.');
  }
  // A time-left question can always get a numeric reading. Reserve the
  // one completion answer for a question about the end of this countdown.
  if (!checkExpiry) return timeOnly;

  // The native deadline stays fixed across pans, remounts and reconnects.
  // Restart creates a new deadline. Undo can restore an older one.
  const key = 'present:timer-readback:' + roomId + ':' + timer.id + ':' + elapsedDeadline;
  try {
    if (storage.getItem(key)) return timeOnly;
    storage.setItem(key, '1');
  } catch {
    return timeOnly;
  }
  return { ...reading, completion: 'verified_once' };
}
