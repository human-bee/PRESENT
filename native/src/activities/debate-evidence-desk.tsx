import { useState, type FormEvent } from 'react';
import type { Activity, Claim } from '../../shared/activity';
import { safeEvidenceUrl } from '../../shared/evidence';
import type { Send } from './activity-api';
import { SourceLink } from './source-link';
import { SavedDebateDesks } from './debate-discussion';

function Bookmark({
  activity,
  claimId,
  url,
  send,
}: {
  activity: Activity;
  claimId: string;
  url: string;
  send: Send;
}) {
  const normalized = safeEvidenceUrl(url);
  if (!normalized) return null;
  const selected = activity.sourceBookmarks?.includes(normalized) ?? false;
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() =>
        void send({ type: 'source-bookmark', claimId, url: normalized, bookmarked: !selected })
      }
    >
      {selected ? 'Remove bookmark' : 'Bookmark source'}
    </button>
  );
}

export function ClaimSourceControls({
  activity,
  claim,
  send,
}: {
  activity: Activity;
  claim: Claim;
  send: Send;
}) {
  const [error, setError] = useState('');
  const currentScore = claim.score?.version === claim.version ? claim.score.value : null;
  const verification = claim.evidenceVerification?.version === claim.version ? claim.evidenceVerification : null;
  const canVerify = claim.manualSources?.some(source => source.version === claim.version);
  async function attach(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const form = event.currentTarget;
    const fields = new FormData(form);
    const url = safeEvidenceUrl(String(fields.get('url') ?? '').trim());
    const quote = String(fields.get('quote') ?? '').trim();
    if (!url || !quote) {
      setError('Add a source URL and an exact quote.');
      return;
    }
    if (await send({ type: 'claim-source', claimId: claim.id, url, quote })) form.reset();
  }
  return (
    <details className="claim-history claim-source-controls">
      <summary>Evidence and score{currentScore === null ? '' : ` · ${currentScore}/100`}</summary>
      <form
        className="activity-inline-form"
        onSubmit={(event) => {
          event.preventDefault();
          const raw = String(new FormData(event.currentTarget).get('score') ?? '');
          void send({ type: 'claim-score', claimId: claim.id, value: raw === '' ? null : Number(raw) });
        }}
      >
        <label>
          Claim score
          <input
            type="number"
            name="score"
            min="0"
            max="100"
            step="1"
            key={claim.version + ':' + currentScore}
            defaultValue={currentScore ?? ''}
          />
        </label>
        <button type="submit">Save claim score</button>
      </form>
      <form className="activity-inline-form" onSubmit={(event) => void attach(event)}>
        <label>
          Source URL
          <input name="url" type="url" maxLength={2048} required />
        </label>
        <label>
          Exact quote
          <textarea name="quote" maxLength={2000} required />
        </label>
        <button type="submit">Attach evidence</button>
        {error && <p role="alert">{error}</p>}
      </form>
      {(canVerify || verification) && <div className="debate-source">
        {verification && <small>Manually verified by {activity.seats.find(seat => seat.actor === verification.actor)?.name ?? 'a participant'}</small>}
        <button type="button" onClick={() => void send({ type: 'claim-verify', claimId: claim.id, version: claim.version, verified: !verification })}>
          {verification ? 'Clear evidence verification' : 'Verify attached evidence'}
        </button>
      </div>}
      {claim.manualSources?.map((source) => (
        <div key={source.id} className="debate-source">
          <SourceLink url={source.url}>{source.url}</SourceLink>
          <blockquote>{source.quote}</blockquote>
          <small>
            {source.version === claim.version ? 'Participant supplied' : 'Attached to earlier wording'}
          </small>
          <Bookmark activity={activity} claimId={claim.id} url={source.url} send={send} />
        </div>
      ))}
    </details>
  );
}

type Filter = 'all' | 'bookmarked' | 'participant' | 'research';
const queueLabels = { pending: 'Queued', running: 'Checking', done: 'Complete', failed: 'Failed' };

export function DebateEvidenceDesk({ activity, send }: { activity: Activity; send: Send }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const bookmarks = new Set(activity.sourceBookmarks ?? []);
  const claims = activity.claims.filter((claim) => claim.epoch === activity.epoch);
  const queued = claims.filter((claim) => claim.research.status !== 'idle');
  const sources = claims.flatMap((claim) => [
    ...(claim.manualSources ?? []).map((source) => ({
      id: source.id,
      claimId: claim.id,
      claimText: claim.text,
      url: source.url,
      title: source.url,
      kind: 'participant',
      quote: source.quote,
      stale: source.version !== claim.version,
    })),
    ...(claim.evidence?.sources ?? []).map((source) => ({
      id: source.id,
      claimId: claim.id,
      claimText: claim.text,
      url: source.url,
      title: source.title,
      kind: 'research',
      quote: '',
      stale: claim.evidence?.question !== claim.text,
    })),
  ]);
  const needle = query.trim().toLowerCase();
  const visible = sources.filter(
    (source) =>
      (filter === 'all' ||
        (filter === 'bookmarked'
          ? bookmarks.has(safeEvidenceUrl(source.url) ?? '')
          : source.kind === filter)) &&
      [source.title, source.url, source.quote, source.claimText].some((value) =>
        value.toLowerCase().includes(needle),
      ),
  );
  return (
    <div className="debate-evidence-desk">
      <SavedDebateDesks activity={activity}/>
      <section aria-label="Fact-check queue">
        <h3>Fact-check queue</h3>
        {queued.length ? (
          <ul className="debate-queue">
            {queued.map((claim) => {
              const status = claim.research.status;
              return (
                <li key={claim.id}>
                  <strong>{status === 'idle' ? '' : queueLabels[status]}</strong>
                  <span>{claim.text}</span>
                  {claim.research.error && <small>{claim.research.error}</small>}
                  {status === 'failed' && (
                    <button
                      type="button"
                      onClick={() => void send({ type: 'research', claimId: claim.id })}
                    >
                      Retry check
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p>No fact checks requested.</p>
        )}
      </section>
      <section aria-label="Debate sources">
        <h3>Sources</h3>
        <div className="activity-inline-form">
          <label>
            Filter sources
            <select value={filter} onChange={(event) => setFilter(event.target.value as Filter)}>
              <option value="all">All sources</option>
              <option value="bookmarked">Bookmarked</option>
              <option value="participant">Participant supplied</option>
              <option value="research">Research results</option>
            </select>
          </label>
          <label>
            Search sources
            <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        {visible.length ? (
          <ul className="debate-source-list">
            {visible.map((source) => (
              <li key={source.claimId + ':' + source.kind + ':' + source.id} className="debate-source">
                <SourceLink url={source.url}>{source.title}</SourceLink>
                <small>
                  {source.stale ? 'Earlier wording · ' : ''}
                  {source.kind === 'participant' ? 'Participant supplied' : 'Research result'} ·{' '}
                  {source.claimText}
                </small>
                {source.quote && <blockquote>{source.quote}</blockquote>}
                <Bookmark activity={activity} claimId={source.claimId} url={source.url} send={send} />
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {sources.length ? 'No sources match.' : 'Check a claim or attach a quote to add a source.'}
          </p>
        )}
      </section>
    </div>
  );
}
