import { useState, type CSSProperties } from 'react';
import type { Claim } from '../../shared/activity';
import { deadlineScale } from '../../shared/debate-brief';
import { SourceLink } from '../activities/source-link';
import type { FaceProps } from './types';
import './details.css';

const ordinal = (n: number) => String(n).padStart(2, '0');

function Question({ activity, question, open, mode }: FaceProps) {
  if (!question) return <p className="cd-await">Listening for a question…</p>;
  const replies = activity.claims.filter(
    (c) => c.epoch === activity.epoch && c.questionId === question.id && c.review !== 'withdrawn',
  );
  const prompt = <q>{question.text}</q>;
  const total = replies.length + (replies.length === 1 ? ' reply' : ' replies');
  return (
    <section data-testid="live-question" data-question-id={question.id} className="cd-question">
      {mode === 'full' ? (
        <div className="cd-read">
          {prompt}
          <div className="cd-kicker">{total} linked to this question</div>
          {replies.length ? (
            replies.map((c) => (
              <button type="button" className="cd-answer" key={c.id} onClick={() => open('claim', c.id)}>
                <b>{activity.sides.find((s) => s.id === c.sideId)?.name ?? 'Open'}</b>
                <span>{c.text}</span>
                <span aria-hidden="true">↗</span>
              </button>
            ))
          ) : (
            <p>When someone answers, their argument will appear here.</p>
          )}
        </div>
      ) : (
        <button type="button" onClick={() => open('question', question.id)} className="cd-prompt">
          <svg
            viewBox="0 0 45 43"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="2.8"
          >
            <path d="M12 30C-3 19 6 3 22 3c13 0 20 6 20 15 0 10-8 16-20 16l-11 6 2-9" />
            <path d="M16 15c1-8 13-7 12 0-1 4-6 3-6 7m0 4v.2" />
          </svg>
          {prompt}
          <span>{total} ↗</span>
        </button>
      )}
    </section>
  );
}

function SideVote({ score, mode }: FaceProps) {
  if (!score) return null;
  const { votes, total, percent, simulated } = score;
  // This is shared sentiment for the position. Claim reviews and points remain independent.
  const label =
    (simulated ? 'Simulated audience' : 'Audience') + ' · ' + votes + ' of ' + total + ' votes for this side';
  return (
    <span
      className="cd-vote"
      role="img"
      data-support={percent}
      data-votes-for-side={votes}
      data-vote-total={total}
      data-simulated={simulated}
      aria-label={label}
      title={label}
    >
      {mode !== 'mini' && (
        <svg viewBox="0 0 86 48" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="8">
          <path d="M5 43a38 38 0 0 1 76 0" opacity=".17" />
          <path d="M5 43a38 38 0 0 1 76 0" pathLength="100" strokeDasharray={percent + ' 100'} />
        </svg>
      )}
      <strong>{total ? percent + '%' : '—'}</strong>
      <small>Side vote</small>
      {mode === 'full' && (
        <small>
          {votes} of {total} · {simulated ? 'simulated' : 'audience'}
        </small>
      )}
    </span>
  );
}

function linkedSources(claim: Claim) {
  const refs = claim.evidence?.question === claim.text ? claim.evidence.sources : [];
  const extra = (claim.manualSources || [])
    .filter((s) => s.version === claim.version)
    .map((s) => ({ id: s.id, url: s.url, title: s.quote }));
  return [...refs, ...extra];
}

function Argument(p: FaceProps) {
  const { activity, claim, mode, open, brief } = p;
  if (!claim) return <p className="cd-await">This argument is no longer available.</p>;
  const question = activity.questions?.find((q) => q.id === claim.questionId);
  const insight = claim.insight;
  const sources = linkedSources(claim);
  const reviewed = claim.evidenceVerification?.version === claim.version;
  const quote = <q data-claim-text={claim.id}>{claim.text}</q>;
  const position = activity.sides.findIndex((s) => s.id === claim.sideId);
  const color = position === 0 ? '#126951' : position === 1 ? '#ad4624' : '#495a53';
  const showDiagram = brief?.claimId === claim.id;
  return (
    <section
      className="cd-claim"
      style={{ '--cd-accent': color } as CSSProperties}
      data-review={claim.review}
      data-testid={mode === 'full' ? 'claim-detail' : undefined}
    >
      {mode === 'full' ? (
        <div className="cd-read">
          <div className="cd-argument">
            <div>
              <div className="cd-kicker">
                {insight?.reasoning ?? 'Argument'} · {claim.review}
              </div>
              {quote}
            </div>
            <SideVote {...p} />
          </div>
          {question && (
            <button type="button" className="cd-link" onClick={() => open('question', question.id)}>
              {question.text} ↗
            </button>
          )}
          {claim.quote && <blockquote>“{claim.quote}”</blockquote>}
          {insight && (
            <div className="cd-pair">
              <div>
                <div className="cd-kicker">What follows</div>
                {insight.implication}
              </div>
              <div>
                <div className="cd-kicker">What would test it?</div>
                {insight.evidenceNeed}
              </div>
            </div>
          )}
          <div className="cd-kicker">
            {reviewed ? 'Reviewed by a participant' : 'Unverified'}
            {claim.score?.version === claim.version && ' · Judge score ' + claim.score.value}
          </div>
          {showDiagram && (
            <button type="button" className="cd-link" onClick={() => open('diagram')}>
              See comparison ↗
            </button>
          )}
          {sources.map((s) => (
            <div className="cd-ref" key={s.url + s.id}>
              <SourceLink url={s.url}>{s.title}</SourceLink>
            </div>
          ))}
          {!showDiagram && !sources.length && <p>No evidence attached to this argument yet.</p>}
        </div>
      ) : (
        <button type="button" className="cd-summary" onClick={() => open('claim', claim.id)}>
          <span>
            {quote}
            {mode === 'normal' && insight && (
              <span className="cd-implication">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 20 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2 2q-1 11 15 8l-6-4m6 4-5 5" />
                </svg>
                <span>{insight.implication}</span>
              </span>
            )}
          </span>
          <SideVote {...p} />
        </button>
      )}
    </section>
  );
}

function Source({ source, mode, index, open, brief }: FaceProps) {
  const [failed, fail] = useState('');
  if (!source) return <p className="cd-await">Waiting for a source…</p>;
  const clip = source.clip;
  const image =
    clip?.crop && failed !== clip.crop && clip.crop.startsWith('/api/assets/') ? (
      <img
        data-testid="source-crop"
        alt={'Excerpt from ' + source.publisher}
        src={clip.crop}
        onError={() => fail(clip.crop || '')}
      />
    ) : null;
  const snippet = clip?.snippet ? <q data-testid="source-snippet">{clip.snippet}</q> : null;
  const connected = brief?.sources.some((s) => s.url === source.url);
  const full = mode === 'full';
  return (
    <section
      className="cd-source"
      data-testid={full ? 'source-detail' : 'source-card'}
      data-source-index={index - 1}
      data-kind={source.kind}
    >
      {full ? (
        <div className="cd-read">
          <div className="cd-topline">
            <span className="cd-kicker">
              {source.publisher} · {source.kind === 'news' ? 'Reporting' : 'Primary text'} {source.date}
            </span>
            <SourceLink url={source.url}>Open original</SourceLink>
          </div>
          <h2>{source.title}</h2>
          {image}
          {snippet}
          {clip?.locator && <div className="cd-caption">{clip.locator}</div>}
          {connected && (
            <button type="button" className="cd-link" onClick={() => open('diagram')}>
              See comparison ↗
            </button>
          )}
        </div>
      ) : (
        <div className="cd-teaser">
          <SourceLink url={source.url}>Original</SourceLink>
          <button
            type="button"
            className="cd-preview"
            onClick={() => open('source', source.url)}
            aria-label={'Read ' + source.title}
          >
            <strong>{source.publisher}</strong>
            {mode !== 'mini' && image}
            {mode !== 'mini' && snippet ? snippet : <span>{source.title}</span>}
          </button>
        </div>
      )}
    </section>
  );
}

const views = { mechanism: 'How it works', scope: 'Coverage', tradeoff: 'Trade-offs' };
type View = keyof typeof views;
function Diagram({ brief, mode, open }: FaceProps) {
  const [view, select] = useState<View>('mechanism');
  if (!brief) return <p className="cd-await">Looking for comparable sources…</p>;
  const scale = deadlineScale(brief);
  if (mode === 'mini')
    return (
      <button
        type="button"
        data-testid="live-diagram"
        data-comparisons={brief.comparisons.length}
        data-sources={brief.sources.length}
        className="cd-mini-chart"
        onClick={() => open('diagram')}
      >
        {scale && (
          <span>
            {scale.map((m, i) => (
              <i key={brief.comparisons[i].heading} style={{ width: m.percent + '%' }} />
            ))}
          </span>
        )}
        <strong>{brief.title}</strong>
      </button>
    );
  return (
    <section
      className="cd-chart"
      data-testid="live-diagram"
      data-comparisons={brief.comparisons.length}
      data-sources={brief.sources.length}
    >
      {mode === 'full' && (
        <header>
          <h2>{brief.title}</h2>
          <p>{brief.summary}</p>
        </header>
      )}
      <div className="cd-lenses">
        {(Object.keys(views) as View[]).map((v) => (
          <button type="button" key={v} onClick={() => select(v)} aria-pressed={view === v}>
            {scale && v === 'mechanism' ? 'Time windows' : views[v]}
          </button>
        ))}
      </div>
      <div className="cd-compare" key={view}>
        {brief.comparisons.map((item, i) => {
          const measure = scale?.[i],
            ref = brief.sources[item.source];
          return (
            <div key={item.heading + item.source}>
              <button
                type="button"
                className="cd-origin"
                onClick={() => open('source', ref.url)}
                title={'View ' + ref.publisher}
                aria-label={item.heading + ' · Open ' + ref.publisher}
              >
                <b>{item.heading}</b>
                <span>{ordinal(item.source + 1)} ↗</span>
              </button>
              <small>{item.status}</small>
              {measure && view === 'mechanism' && (
                <div className="cd-scale">
                  <div>
                    <i style={{ width: measure.percent + '%' }} />
                  </div>
                  <strong>{measure.label}</strong>
                </div>
              )}
              <p>{item[view]}</p>
            </div>
          );
        })}
      </div>
      {mode === 'full' && (
        <button type="button" className="cd-link" onClick={() => open('claim', brief.claimId)}>
          Open original argument ↗
        </button>
      )}
    </section>
  );
}

export function Details(p: FaceProps) {
  return (
    <div className="cd-detail" data-size={p.mode}>
      {p.kind === 'question' && <Question {...p} />}
      {p.kind === 'claim' && <Argument {...p} />}
      {p.kind === 'source' && <Source {...p} />}
      {p.kind === 'diagram' && <Diagram {...p} />}
    </div>
  );
}
