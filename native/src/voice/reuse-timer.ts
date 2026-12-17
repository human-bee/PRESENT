import type { CanvasContextProvider } from '../../shared/canvas-commands';
import { VOICE_CANVAS_TOOL } from '../../shared/voice-canvas';

// A live presentation mirrors the page clock even when its native shape is
// outside the viewport. A bare duration should not make a duplicate clock.
export function reuseTimer(
  tool: string,
  input: Record<string, unknown>,
  context: CanvasContextProvider | undefined,
) {
  if (
    tool !== VOICE_CANVAS_TOOL ||
    input.action !== 'timer' ||
    input.agenda ||
    input.target ||
    typeof input.seconds !== 'number' ||
    (input.timerCommand && input.timerCommand !== 'start')
  )
    return input;
  if (input.newTimer === true) return input;
  const matches =
    context
      ?.timers?.()
      .filter(
        (t) =>
          t.durationMs === Number(input.seconds) * 1000 &&
          (!input.title || t.title.toLowerCase() === String(input.title).trim().toLowerCase()),
      ) ?? [];
  if (!matches.length) {
    if (!input.timerCommand) return input;
    const { timerCommand: _, ...creation } = input;
    return creation;
  }
  const selected = matches.filter((t) => t.selected);
  const candidates = selected.length ? selected : matches;
  if (candidates.length !== 1) throw Error('More than one timer matches. Ask which timer to start.');
  const { seconds: _, ...rest } = input;
  return { ...rest, timerCommand: 'start', target: candidates[0].id };
}
