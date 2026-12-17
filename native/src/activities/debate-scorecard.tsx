import { review } from './debate-instruments';
import { audienceSupport, AudienceTally, type AudienceResult } from './debate-audience';
import type { FormEvent } from 'react';
import type { Activity } from '../../shared/activity';
import type { Send } from './activity-api';

export function scorecardSnapshot(activity: Activity, audiencePoll?: AudienceResult) {
  const claims = activity.claims.filter((claim) => claim.epoch === activity.epoch);
  return {
    audiencePoll,
    ...(audiencePoll?.sideOptions
      ? {
          sideSupportByClaim: claims.map((c) => ({
            claimId: c.id,
            sideId: c.sideId,
            sideSupport: audienceSupport(activity, c.sideId, audiencePoll) ?? null,
          })),
        }
      : {}),
    questions: (activity.questions ?? []).filter((q) => q.epoch === activity.epoch),
    topic: activity.topic,
    crossingEstimate: activity.crossing,
    scores: activity.sides.map((side) => ({
      id: side.id,
      side: side.name,
      manualScore: side.manualScore ?? 0,
    })),
    claims,
    discussion: (activity.debateContributions ?? []).filter((item) =>
      claims.some((claim) => claim.id === item.claimId),
    ),
    previousDesks: activity.debateDeskImports ?? [],
  };
}

function exportScorecard(activity: Activity, audiencePoll?: AudienceResult) {
  const contents = JSON.stringify(scorecardSnapshot(activity, audiencePoll), null, 2);
  const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'debate-scorecard.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DebateScorecard({
  activity,
  send,
  audience,
}: {
  activity: Activity;
  send: Send;
  audience?: AudienceResult;
}) {
  const claims = activity.claims.filter((claim) => claim.epoch === activity.epoch);
  const addClaim = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const text = String(fields.get('claim') ?? '').trim();
    if (
      text &&
      (await send({
        type: 'claim',
        text,
        sideId: String(fields.get('side') ?? '') || null,
        utteranceId: null,
      }))
    )
      form.reset();
  };
  return (
    <section className="debate-scorecard" aria-label="Debate scorecard">
      <header>
        <div>
          <h2>Debate scorecard</h2>
          <small>
            {claims.length} {claims.length === 1 ? 'claim' : 'claims'}
          </small>
        </div>
        <button type="button" onClick={() => exportScorecard(activity, audience)}>
          Export scorecard
        </button>
      </header>
      <div className="debate-scorecard-sides">
        {activity.sides.map((side) => {
          const sideClaims = claims.filter((claim) => claim.sideId === side.id);
          const score = side.manualScore ?? 0;
          return (
            <div key={side.id} className="debate-scorecard-side">
              <label>
                <strong>{side.name}</strong>
                <input
                  key={score}
                  type="number"
                  aria-label={`${side.name} manual score`}
                  min={0}
                  max={100}
                  step={1}
                  defaultValue={score}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                  onBlur={(event) => {
                    const input = event.currentTarget;
                    const next = input.valueAsNumber;
                    if (Number.isInteger(next) && next >= 0 && next <= 100 && next !== score)
                      void send({ type: 'score', sideId: side.id, value: next });
                    else input.value = String(score);
                  }}
                />
              </label>
              <small>
                {sideClaims.filter((claim) => claim.review === 'accepted').length} accepted ·{' '}
                {sideClaims.filter((claim) => claim.review === 'disputed').length} disputed
              </small>
            </div>
          );
        })}
      </div>
      <AudienceTally result={audience} />
      {claims.length > 0 && (
        <div className="db-case-index">
          {[...activity.sides, { id: null, name: 'Unassigned' }].map((side) => {
            const items = claims.filter((c) => c.sideId === side.id);
            return !items.length ? null : (
              <section key={side.id ?? 'unassigned'} aria-label={side.name + ' arguments'}>
                <h3>
                  {side.name} <small>{items.length}</small>
                </h3>
                <ol>
                  {items.map((claim, i) => (
                    <li key={claim.id}>
                      <button
                        type="button"
                        data-review-id={claim.id}
                        onClick={(event) => review(event.currentTarget, claim)}
                        title={claim.text}
                      >
                        <span>{String(i + 1).padStart(2, '0')}</span>
                        <span>
                          {claim.text}
                          {claim.review !== 'open' && <em> · {claim.review}</em>}
                        </span>
                        {audienceSupport(activity, claim.sideId, audience) && (
                          <b>{audienceSupport(activity, claim.sideId, audience)?.percent}% side vote</b>
                        )}
                        {claim.evidence?.sources.length ? (
                          <b>{claim.evidence.sources.length} sources ↗</b>
                        ) : (
                          <span aria-hidden="true">↗</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      )}
      <form className="debate-scorecard-add" onSubmit={(event) => void addClaim(event)}>
        <select name="side" aria-label="Claim side">
          <option value="">Unassigned</option>
          {activity.sides.map((side) => (
            <option value={side.id} key={side.id}>
              {side.name}
            </option>
          ))}
        </select>
        <input name="claim" aria-label="New claim" placeholder="Add a claim" required maxLength={1500} />
        <button type="submit">Add claim</button>
      </form>
    </section>
  );
}
