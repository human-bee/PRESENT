import { family } from '../../shared/constellation';
import type { TLShape } from '@tldraw/tlschema';
import { isPollState, pollSummary } from '../../shared/poll';
import { shapeIdForObject } from '../../shared/tldraw-adapter';
import type { Activity } from '../../shared/activity';

export type AudienceResult = ReturnType<typeof pollSummary> & {
  shapeId: string;
  simulated: boolean;
  shares: number[];
  sideOptions?: string[];
};
type Choice = { id: string; question: string };
type Selection = {
  stageId: TLShape['id'];
  polls: Choice[];
  selected: string;
  result?: AudienceResult;
  deadline?: number;
};
export type AudienceControl = Selection & {
  connect?: (id: string, simulated: boolean) => void;
};

// Store only the reference on the stage. The current poll owns all ballots.
// An unavailable source is never replaced by a different poll.
export function audienceSelection(
  currentPage: TLShape[],
  activity: Pick<Activity, 'id' | 'epoch'>,
  now = Date.now(),
): Selection | undefined {
  const direct = shapeIdForObject(activity.id);
  const stages = currentPage.filter(
    (shape) =>
      shape.type === 'present-widget' &&
      shape.props.data.capability === 'activity-stage' &&
      shape.props.data.activityId === activity.id,
  );
  const stage = stages.find((s) => s.id === direct) ?? (stages.length === 1 ? stages[0] : undefined);
  if (!stage) return;
  const link = stage.meta.debateAudience;
  const binding =
    link && typeof link === 'object' && !Array.isArray(link) && link.epoch === activity.epoch
      ? link
      : undefined;
  const selected = typeof binding?.poll === 'string' ? binding.poll : '';
  const polls: Choice[] = [];
  let result: AudienceResult | undefined;
  let deadline: number | undefined;
  for (const s of currentPage) {
    if (s.type !== 'present-widget' || s.props.kind !== 'widget' || !isPollState(s.props.data.state))
      continue;
    const state = s.props.data.state;
    polls.push({ id: s.id, question: state.question });
    if (s.id !== selected) continue;
    const tally = pollSummary(state, now);
    const mapping = stage.type === 'present-widget' ? family(stage) : undefined;
    result = {
      ...(mapping?.ballot === s.id ? { sideOptions: mapping.options } : {}),
      shapeId: s.id,
      ...tally,
      simulated: binding?.simulated === true,
      shares: tally.counts.map((count) => (tally.total ? Math.round((1000 * count) / tally.total) / 10 : 0)),
    };
    if (!tally.closed && state.endsAt != null) deadline = state.endsAt;
  }
  if (!polls.length && !selected) return;
  return { stageId: stage.id, polls, selected, result, deadline };
}

export function AudienceTally({ result, control }: { result?: AudienceResult; control?: AudienceControl }) {
  if (!result && !control) return null;
  return (
    <section
      className="db-audience"
      data-testid={control ? 'debate-audience' : 'scorecard-audience'}
      data-total={result?.total}
      data-counts={result?.counts.join(',')}
      data-closed={result?.closed}
      data-simulated={result?.simulated}
      data-poll-id={result?.shapeId}
      aria-label="Audience results"
    >
      <div className="db-audience-head">
        <strong>{!control && result?.simulated ? 'Simulated audience' : 'Audience'}</strong>
        {control ? (
          <>
            <select
              aria-label="Audience poll"
              title={result?.question ?? 'Link an audience poll'}
              value={control.selected}
              disabled={!control.connect}
              onChange={(e) => control.connect?.(e.target.value, false)}
            >
              <option value="">Link a poll on this page</option>
              {control.selected && !result && (
                <option value={control.selected} disabled>
                  Poll unavailable
                </option>
              )}
              {control.polls.map((p, i) => (
                <option key={p.id} value={p.id}>
                  {control.polls.length > 1 ? i + 1 + ' · ' : ''}
                  {p.question}
                </option>
              ))}
            </select>
            {result && (
              <label>
                <input
                  type="checkbox"
                  checked={result.simulated}
                  disabled={!control.connect}
                  onChange={(e) => control.connect?.(control.selected, e.target.checked)}
                />
                Simulated audience
              </label>
            )}
          </>
        ) : (
          <span>{result?.question}</span>
        )}
        {result && (
          <b aria-live="polite" data-closed={result.closed}>
            {result.closed ? 'Closed' : 'Live'} · {result.total} {result.total === 1 ? 'vote' : 'votes'}
          </b>
        )}
      </div>
      {result && (
        <div className="db-audience-votes">
          {result.options.map((label, i) => (
            <div key={label} className="db-audience-choice">
              <span title={label}>{label}</span>
              <b>
                {result.shares[i]}% <small>({result.counts[i]})</small>
              </b>
              <div className="db-audience-track">
                <div style={{ width: (result.total ? (100 * result.counts[i]) / result.total : 0) + '%' }} />
              </div>
            </div>
          ))}
        </div>
      )}
      {!control && <small>Audience preferences do not change the judge’s points.</small>}
    </section>
  );
}

// A ballot is for the motion, not for an individual claim. Include undecided
// votes in the denominator and never convert support to verification or points.
export function audienceSupport(a: Activity, sideId: string | null | undefined, poll?: AudienceResult) {
  const side = a.sides.findIndex((s) => s.id === sideId),
    choice = poll?.sideOptions?.[side];
  const index = choice && poll ? poll.options.indexOf(choice) : -1;
  if (!poll || index < 0) return;
  return {
    percent: poll.shares[index],
    votes: poll.counts[index],
    total: poll.total,
    simulated: poll.simulated,
  };
}
