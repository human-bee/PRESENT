import type { FormEvent } from 'react';
import type { Activity, Claim } from '../../shared/activity';
import { debateRelationLabels, debateRelationSchema, readDebateDesk } from '../../shared/debate';
import type { Send } from './activity-api';
import { SourceLink } from './source-link';

export function ClaimDiscussion({
  activity,
  claim,
  selfId,
  send,
}: {
  activity: Activity;
  claim: Claim;
  selfId: string;
  send: Send;
}) {
  const contributions =
    activity.debateContributions?.filter((item) => item.claimId === claim.id && !item.withdrawn) ?? [];
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const relation = debateRelationSchema.safeParse(values.get('relation'));
    const text = String(values.get('text') ?? '').trim();
    if (
      relation.success &&
      text &&
      (await send({
        type: 'claim-contribution',
        claimId: claim.id,
        version: claim.version,
        relation: relation.data,
        text,
      }))
    )
      form.reset();
  }
  return (
    <details className="claim-history">
      <summary>Discuss claim{contributions.length ? ` · ${contributions.length}` : ''}</summary>
      <form className="activity-inline-form" onSubmit={(event) => void submit(event)}>
        <label>
          Relation
          <select name="relation">
            <option value="support">Supports</option>
            <option value="challenge">Challenges</option>
            <option value="question">Questions</option>
          </select>
        </label>
        <label>
          Contribution
          <textarea name="text" required maxLength={1200} />
        </label>
        <button type="submit">Link contribution</button>
      </form>
      {contributions.map((item) => (
        <article className="debate-source" key={item.id}>
          <small>
            {debateRelationLabels[item.relation]} ·{' '}
            {activity.seats.find((seat) => seat.actor === item.actor)?.name ?? 'Participant'}
          </small>
          {item.claimVersion !== claim.version && <small>Earlier wording: {item.claimText}</small>}
          <p>{item.text}</p>
          {item.actor === selfId && (
            <button
              type="button"
              onClick={() =>
                void send({
                  type: 'withdraw-contribution',
                  claimId: claim.id,
                  contributionId: item.id,
                })
              }
            >
              Withdraw contribution
            </button>
          )}
        </article>
      ))}
    </details>
  );
}

export function SavedDebateDesks({ activity }: { activity: Activity }) {
  const saved = (activity.debateDeskImports ?? []).map((desk) => ({
    desk,
    ...readDebateDesk(desk.state),
  }));
  const entries = saved.filter(
    (item) => item.claims.length || item.contributions.length || item.scores.some(Boolean),
  );
  if (!entries.length) return null;
  return (
    <details className="claim-history">
      <summary>Saved Debate Desk entries</summary>
      {entries.map(({ desk, claims, contributions, scores }) => (
        <section key={desk.objectId} className="debate-source">
          <h4>{desk.title}</h4>
          {scores.some((score) => score !== undefined) && (
            <small>
              Saved side scores · For {scores[0] ?? '—'} · Against {scores[1] ?? '—'}
            </small>
          )}
          {claims.map((claim) => (
            <article key={claim.id}>
              <p>{claim.text}</p>
              <small>
                {claim.side} ·{' '}
                {claim.status === 'verified' ? 'Manually verified' : (claim.status ?? 'pending')}
              </small>
              {claim.quotedEvidence && <blockquote>{claim.quotedEvidence}</blockquote>}
              {claim.sourceURLs?.map((url, index) => (
                <div key={index}>
                  <SourceLink url={url}>{url}</SourceLink>
                </div>
              ))}
            </article>
          ))}
          {contributions.map((item) => (
            <article key={item.id}>
              <p>{item.text}</p>
              {item.links?.map((link, index) => (
                <small key={index}>
                  {debateRelationLabels[link.relation]} · {link.claimText}
                </small>
              ))}
            </article>
          ))}
        </section>
      ))}
    </details>
  );
}
