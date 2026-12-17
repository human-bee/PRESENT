import type { TLShape } from '@tldraw/tlschema';
import { isPollState, pollCommand, pollCommandSchema } from '../shared/poll';
import type { Operation } from '../shared/room';
import { RoomError } from './tldraw-errors';

// This path only accepts a semantic poll change. The seat belongs to the
// authenticated operation actor, never an ID supplied by the UI patch.
export function pollOperation(
  shape: TLShape,
  op: Operation,
  actor: string,
  now: number,
): TLShape | undefined {
  if (shape.type !== 'present-widget' || shape.props.kind !== 'widget') return;
  const state = shape.props.data.state;
  if (!isPollState(state)) return;
  if (op.type === 'increment') throw new RoomError('Vote with the poll controls.');
  if (op.type !== 'patch' || op.patch.data?.state === undefined) return;
  if (shape.isLocked) throw new RoomError('Unlock the poll before editing it.', 409);
  const intent = op.patch.data.state as { pollIntent?: unknown; version?: unknown; name?: unknown } | null;
  const command = pollCommandSchema.safeParse(intent?.pollIntent);
  if (!command.success) throw new RoomError('Use a poll action to update the ballot.');
  if (intent?.version !== (state.version ?? 0))
    throw new RoomError('This poll changed. Review it and try again.', 409);
  try {
    const next = pollCommand(
      state,
      command.data,
      actor,
      typeof intent.name === 'string' ? intent.name : undefined,
      now,
    );
    return { ...shape, props: { ...shape.props, data: { ...shape.props.data, state: next } } };
  } catch (cause) {
    throw new RoomError(cause instanceof Error ? cause.message : 'Poll update failed.', 409);
  }
}
