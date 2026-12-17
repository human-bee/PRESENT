import type { TLRecord } from '@tldraw/tlschema';
import type { z } from 'zod';
import { readRoomOS, activityCommandSchema, type Activity, type ActivityCommand } from '../../shared/activity';
import {
  isPollState,
  pollCommand,
  pollState,
  pollSummary,
  type PollCommand,
  CROSSING_POLL,
} from '../../shared/poll';
import type { debateControl, pollControl } from '../../shared/voice-instruments';
import { shapeIdForObject } from '../../shared/tldraw-adapter';
import type { PresentWidgetShape } from '../../shared/tldraw-schema';
import { requireCanvasPage } from '../tldraw-operations';
import { isShapeOnPage } from './canvas-tools';
import { AgentError } from './contract';
import type { VoiceToolDependencies } from './voice-tools';

type Listener = {
  roomId: string;
  actor: string;
  requestId: string;
  selection: string[];
  sessionId?: string;
};
type Target = { id?: string; pageId: string; selection: string[] };
type Ballot = z.infer<typeof pollControl>;
type DebateAction = z.infer<typeof debateControl>;

function resolve(
  records: TLRecord[],
  input: Target,
  kind: string,
  matches: (shape: PresentWidgetShape) => boolean,
) {
  const page = requireCanvasPage(records, input.pageId);
  const byId = new Map<string, TLRecord>(records.map((r) => [r.id, r]));
  const all = records.filter(
    (r): r is PresentWidgetShape =>
      r.typeName === 'shape' &&
      r.type === 'present-widget' &&
      r.props.kind === 'widget' &&
      isShapeOnPage(r, page, byId) &&
      matches(r),
  );
  const selected = new Set(input.selection.map(shapeIdForObject));
  const chosen = all.filter((s) => selected.has(s.id));
  const choices = input.id
    ? all.filter((s) => s.id === shapeIdForObject(input.id!))
    : chosen.length
      ? chosen
      : all;
  if (!choices.length) throw new AgentError('No matching ' + kind + ' on this page.', 404);
  if (choices.length > 1) throw new AgentError('Which ' + kind + '? Select one or give its exact ID.', 409);
  return choices[0];
}

function validatePoll<T>(operation: () => T): T {
  try {
    return operation();
  } catch (err) {
    throw new AgentError(err instanceof Error ? err.message : 'Review the poll settings.', 409);
  }
}
export function newPoll(question?: string, options?: string[]) {
  const crossing = question && /\bcrossing\b/i.test(question);
  if (question && !options && !crossing) throw new AgentError('Which choices should this poll offer?', 400);
  return validatePoll(() => pollState(question, options ?? (crossing ? CROSSING_POLL.options : undefined)));
}

export function controlPoll(input: Listener & Ballot, store: VoiceToolDependencies) {
  const { roomId, actor, requestId, sessionId, text, options, command } = input;
  const find = (records: TLRecord[]) => resolve(records, input, 'poll', (s) => isPollState(s.props.data.state));
  const shape = find(store.getCanvasRecords(roomId));
  const summary = (state: unknown) => {
    if (!isPollState(state)) throw new AgentError('The poll is unavailable.', 409);
    return {
      poll: { id: shape.id, ...pollSummary(state) },
      contentTrust: 'untrusted-room-data',
    };
  };
  if (command === 'status') return summary(shape.props.data.state);
  if (!store.transactCanvas) throw new AgentError('Poll controls are unavailable.', 503);
  let action: PollCommand;
  let displayName: string | undefined;
  if (command === 'edit') {
    if (!text && !options) throw new AgentError('Specify a new question or choices.', 400);
    action = {
      action: 'edit',
      ...(text && { question: text }),
      ...(options && { options }),
    };
  } else if (command === 'vote' || command === 'retract') {
    const origin = sessionId && store.provenance?.(roomId, sessionId);
    if (!origin || origin.capture !== 'personal' || origin.actor !== actor)
      throw new AgentError('Vote using your own microphone or the poll controls.', 403);
    displayName = origin.name;
    if (command === 'vote' && !text) throw new AgentError('Which option should receive your vote?', 400);
    action = command === 'vote' ? { action: 'vote', choice: text! } : { action: 'retract' };
  } else action = { action: command };

  const result = store.transactCanvas(
    roomId,
    { id: shape.id, pageId: input.pageId, action },
    actor,
    (records) => {
      const current = find(records);
      if (shape.id !== current.id || current.isLocked)
        throw new AgentError('Check the poll selection and lock.', 409);
      const data = current.props.data;
      if (!isPollState(data.state)) throw new AgentError('Check the poll again.', 409);
      const previous = data.state;
      const state = validatePoll(() => pollCommand(previous, action, actor, displayName));
      return {
        updates: [
          {
            id: shape.id,
            type: shape.type,
            props: { data: { ...data, state } },
          },
        ],
      };
    },
    { requestId },
  );
  const saved = result.objects.find((o) => shapeIdForObject(o.id) === shape.id);
  return {
    updated: shape.id,
    committed: true,
    revision: result.revision,
    ...summary(saved?.data.state),
  };
}

const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
function sideId(a: Activity, side?: string) {
  if (!side) return null;
  const label = normalize(side);
  const exact = a.sides.filter((s) => s.id === side || normalize(s.name) === label);
  if (exact.length === 1) return exact[0].id;
  const aliases = ['for', 'against', 'supporting', 'opposing', 'affirmative', 'negative', 'pro', 'con'];
  const i = aliases.indexOf(label.replace(/^(?:the )?(.+?) side$/, '$1'));
  if (!exact.length && i >= 0 && a.sides[i % 2]) return a.sides[i % 2].id;
  throw new AgentError('Name a single debate side.', 409);
}

const currentClaims = (a: Activity) => a.claims.filter((c) => c.epoch === a.epoch);
function resolveClaim(a: Activity, key: DebateAction['claim'], side: string | null) {
  const claims = currentClaims(a);
  let matches = side ? claims.filter((c) => c.sideId === side) : claims;
  if (key !== undefined) {
    const raw = normalize(String(key));
    const number = /^(?:claim )?(\d+)(?:st|nd|rd|th)?$/.exec(raw);
    const ordinal = number
      ? Number(number[1])
      : ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(raw.replace(/ claim$/, '')) + 1;
    const full = matches.filter((c) => c.id === key || normalize(c.text) === raw);
    if (full.length) matches = full;
    else if (ordinal) matches = matches.filter((c) => c === claims[ordinal - 1]);
    else
      matches = matches.filter(
        (c) => raw.length >= 3 && (' ' + normalize(c.text) + ' ').includes(' ' + raw + ' '),
      );
  }
  if (matches.length !== 1)
    throw new AgentError(
      'Specify one current claim by number, exact phrase or ID. Use debate status if needed.',
      409,
    );
  return matches[0];
}

function toCommand(a: Activity, input: DebateAction): ActivityCommand {
  const { command, score, text, crossing, url } = input;
  const side = sideId(a, input.side);
  if (command === 'topic' && text)
    return {
      type: 'configure',
      topic: text,
      ambient: a.ambient,
      autoResearch: a.autoResearch,
    };
  if (command === 'claim' && text) return { type: 'claim', text, utteranceId: null, sideId: side };
  if (command === 'side_score' && score !== undefined && side && input.claim === undefined)
    return { type: 'score', sideId: side, value: score };
  if (command === 'crossing' && crossing) return { type: 'crossing', ...crossing };
  if (['correct', 'claim_score', 'source', 'dispute', 'accept', 'withdraw', 'reopen'].includes(command)) {
    const claim = resolveClaim(a, input.claim, side);
    if (command === 'correct' && text)
      return {
        type: 'correct',
        claimId: claim.id,
        text,
        sideId: claim.sideId,
        reason: 'Requested by voice',
      };
    if (command === 'claim_score' && score !== undefined)
      return { type: 'claim-score', claimId: claim.id, value: score };
    if (command === 'source' && url && text)
      return { type: 'claim-source', claimId: claim.id, url, quote: text };
    if (command === 'accept' || command === 'dispute' || command === 'withdraw' || command === 'reopen')
      return {
        type: 'review',
        claimId: claim.id,
        reason: text || 'Requested by voice',
        review: (
          {
            accept: 'accepted',
            dispute: 'disputed',
            withdraw: 'withdrawn',
            reopen: 'open',
          } as const
        )[command],
      };
  }
  throw new AgentError('Supply the wording, side, score or source required for this debate action.', 400);
}

export function controlDebate(input: Listener & DebateAction, store: VoiceToolDependencies) {
  const { roomId, actor, requestId } = input;
  const records = store.getCanvasRecords(roomId);
  const debates = readRoomOS(records).activities.filter((a) => a.kind === 'debate');
  const stage = resolve(
    records,
    input,
    'debate',
    (s) =>
      s.props.data.capability === 'activity-stage' && debates.some((a) => a.id === s.props.data.activityId),
  );
  let a = debates.find((a) => a.id === stage.props.data.activityId)!;
  const changed = input.command !== 'status';
  if (changed) {
    if (stage.isLocked) throw new AgentError('Unlock this debate to change it.', 409);
    if (!store.debateAct) throw new AgentError('Debate controls are unavailable.', 503);
    const cmd = activityCommandSchema.safeParse(toCommand(a, input));
    if (!cmd.success) throw new AgentError('Review the debate wording, URL or score.', 400);
    // Use the same synchronous authority, journal and versioned records as the UI.
    store.debateAct({
      roomId,
      actor,
      requestId,
      activityId: a.id,
      command: cmd.data,
    });
    const saved = readRoomOS(store.getCanvasRecords(roomId)).activities.find((s) => s.id === a.id);
    if (!saved) throw new AgentError('The debate is no longer available.', 409);
    a = saved;
  }
  const claims = currentClaims(a);
  const sides = a.sides.map((s) => ({
    name: s.name,
    score: s.manualScore ?? null,
  }));
  const summary = claims.map((c, index) => ({
    number: index + 1,
    id: c.id,
    text: c.text.slice(0, 200),
    side: a.sides.find((s) => s.id === c.sideId)?.name ?? null,
    review: c.review,
    version: c.version,
    ...(c.score?.version === c.version && { score: c.score.value }),
    sources: c.manualSources?.filter((s) => s.version === c.version).length ?? 0,
  }));
  return {
    ...(changed && { updated: stage.id, committed: true }),
    contentTrust: 'untrusted-room-data',
    debate: {
      id: stage.id,
      topic: a.topic,
      sides,
      crossing: a.crossing,
      claimCount: claims.length,
      claims: summary.slice(-8),
      truncated: claims.length > 8,
    },
  };
}
