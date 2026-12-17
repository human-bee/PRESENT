import { deadlineScale, datedBriefSummary } from '../../shared/debate-brief';
import { useState, type ReactNode } from 'react';
import { debateBriefSchema, type DebateBrief } from '../../shared/debate-brief';
import { safeEvidenceUrl } from '../../shared/evidence';

type Reference = DebateBrief['sources'][number];
const number = (n: number) => String(n + 1).padStart(2, '0');

function CornerArrow() {
  return (
    <svg
      width="1em"
      height="1em"
      viewBox="0 0 20 20"
      fill="none"
      strokeWidth="1.8"
      stroke="currentColor"
      aria-hidden="true"
    >
      <path d="M4 16 16 4M4 4H16V16" />
    </svg>
  );
}

function Link({ source, children }: { source: Reference | undefined; children: ReactNode }) {
  const url = safeEvidenceUrl(source?.url);
  return url ? (
    <a href={url} title={url} target="_blank" rel="noopener noreferrer">
      {children}
      <CornerArrow />
    </a>
  ) : (
    <span>{children}</span>
  );
}

function Seal() {
  return (
    <svg
      className="brief-seal"
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      aria-hidden="true"
    >
      {Array.from({ length: 20 }, (_, i) => i * 9).map((turn) => (
        <ellipse key={turn} cx="60" cy="60" rx="58" ry="25" transform={'rotate(' + turn + ' 60 60)'} />
      ))}
    </svg>
  );
}

function Landmark({ index }: { index: number }) {
  return (
    <svg
      viewBox="0 0 32 32"
      width="1.6em"
      height="1.6em"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      {index === 0 ? (
        <>
          <circle cx="16" cy="16" r="12" />
          <circle cx="16" cy="16" r="7" />
          <circle cx="16" cy="16" r="1.6" fill="currentColor" />
        </>
      ) : index === 1 ? (
        <>
          <path d="M5 9H25M5 16H25M5 23H25" />
          <circle cx="11" cy="9" r="3" />
          <circle cx="21" cy="16" r="3" />
          <circle cx="14" cy="23" r="3" />
        </>
      ) : (
        <>
          <path d="M5 16H9C18 16 14 6 24 6H27M5 16H9C18 16 14 26 24 26H27M24 3L27 6L24 9M24 23L27 26L24 29" />
        </>
      )}
    </svg>
  );
}

function Track({
  item,
  source,
}: {
  item: DebateBrief['comparisons'][number];
  source: Reference | undefined;
}) {
  return (
    <article
      className="brief-track"
      data-dense={
        item.status.length > 35 ||
        item.heading.length > 40 ||
        [item.scope, item.mechanism, item.tradeoff].some((t) => t.length > 102)
      }
    >
      <header>
        <Seal />
        <span className="brief-status" title={item.status}>
          {item.status}
        </span>
        <h3 title={item.heading}>{item.heading}</h3>
        {source && safeEvidenceUrl(source.url) ? (
          <Link source={source}>
            {source.kind === 'primary' ? 'Original' : 'Coverage'} {number(item.source)}
          </Link>
        ) : (
          <small>Source unavailable</small>
        )}
      </header>
      <ol>
        {[
          ['Scope', item.scope],
          ['How it works', item.mechanism],
          ['Trade-off', item.tradeoff],
        ].map(([label, body], i) => (
          <li key={label}>
            <div className="brief-step">
              <Landmark index={i} />
              {label}
              {i < 2 && <i />}
            </div>
            <p title={body}>{body}</p>
          </li>
        ))}
      </ol>
    </article>
  );
}

function Bibliography({ sources }: { sources: Reference[] }) {
  return (
    <aside aria-label="Sources">
      <div className="brief-sources-bar">
        <h3>Sources</h3>
        <span>{sources.length} references</span>
      </div>
      <ol>
        {sources.map((s, i) => {
          const url = safeEvidenceUrl(s.url);
          return (
            <li key={s.url} data-kind={s.kind}>
              <Link source={s}>
                <b>{number(i)}</b>
                <div>
                  <div className="brief-byline">
                    <span>{s.kind === 'primary' ? 'Primary text' : 'News'}</span>
                    {s.date && <span>{s.date}</span>}
                  </div>
                  <strong title={s.title}>{s.title}</strong>
                  <small>{url ? new URL(url).hostname.replace(/^www[.]/, '') : 'Unavailable link'}</small>
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}

function ValidBrief({ brief }: { brief: DebateBrief }) {
  const [full, setFull] = useState(false);
  const scale = deadlineScale(brief);
  return (
    <section
      className="brief"
      data-testid="debate-research"
      data-phase="ready"
      aria-label="AI research briefing"
      data-comparisons={brief.comparisons.length}
      data-sources={brief.sources.length}
    >
      <div className="brief-layout" data-full={full}>
        <div className="brief-main">
          <div className="brief-heading">
            <div className="brief-line">
              <span className="brief-brand">AI briefing</span>
              {brief.elapsedMs > 0 && (
                <span>Search &amp; synthesis · {(brief.elapsedMs / 1000).toFixed(1)} s</span>
              )}
              <button type="button" aria-pressed={full} onClick={() => setFull(!full)}>
                {full ? 'Show diagram' : 'Read in full'}
              </button>
            </div>
            <h2 title={brief.title} data-dense={brief.title.length > 68}>
              {brief.title}
            </h2>
            {scale && !full ? (
              <section className="brief-windows" aria-label="Time windows">
                {scale.map((entry, i) => (
                  <div key={brief.comparisons[i].heading + entry.label}>
                    <b>{number(brief.comparisons[i].source)}</b>
                    <span>{entry.label}</span>
                    <i>
                      <span style={{ width: entry.percent + '%' }} />
                    </i>
                  </div>
                ))}
                <small>Check each trigger and any emergency exceptions.</small>
              </section>
            ) : (
              <p title={datedBriefSummary(brief)}>{datedBriefSummary(brief)}</p>
            )}
          </div>
          {brief.comparisons.map((item) => (
            <Track key={item.heading + item.source} item={item} source={brief.sources[item.source]} />
          ))}
          {full && (
            <p className="brief-query">
              <b>Search query</b> · {brief.query}
            </p>
          )}
        </div>
        <Bibliography sources={brief.sources} />
      </div>
    </section>
  );
}

export function DebateResearch({ state }: { state: unknown }) {
  const s = state && typeof state === 'object' ? (state as Record<string, unknown>) : {};
  const parsed = debateBriefSchema.safeParse(s);
  if (parsed.success) return <ValidBrief key={parsed.data.createdAt} brief={parsed.data} />;
  const error =
    typeof s.error === 'string' && s.error
      ? s.error
      : !s.pending
        ? 'The saved briefing could not be read.'
        : '';
  return (
    <section
      className="brief"
      data-testid="debate-research"
      data-phase={error ? 'error' : 'loading'}
      data-comparisons={0}
      data-sources={0}
      aria-label="AI research briefing"
    >
      <div className="brief-pending" role="status">
        <Seal />
        <div>
          <span className="brief-brand">AI briefing</span>
          <h2>{error ? 'Research incomplete' : 'Checking the sources…'}</h2>
          <p>{error || (typeof s.query === 'string' ? s.query : 'Reviewing the discussion')}</p>
        </div>
      </div>
    </section>
  );
}
