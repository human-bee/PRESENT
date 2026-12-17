import { useState } from 'react';
import { deadlineScale, type DebateBrief } from '../../shared/debate-brief';
import './evidence-diagram.css';

const modes = { mechanism: 'How it works', scope: 'Coverage', tradeoff: 'Trade-offs' };
type Mode = keyof typeof modes;
export function EvidenceDiagram({ brief }: { brief: DebateBrief }) {
  const [view, pick] = useState<Mode>('mechanism');
  const scale = deadlineScale(brief);
  return (
    <section className="ed-figure" aria-label="Compare the evidence">
      <nav aria-label="Comparison lens">
        {(Object.keys(modes) as Mode[]).map((m) => (
          <button type="button" key={m} onClick={() => pick(m)} aria-pressed={view === m}>
            {scale && m === 'mechanism' ? 'Time windows' : modes[m]}
          </button>
        ))}
      </nav>
      <div className="ed-grid" key={view}>
        {brief.comparisons.map((c, i) => {
          const entry = scale?.[i],
            show = view === 'mechanism' && entry;
          return (
            <article key={c.heading + c.source} title={c.status + ' · ' + c[view]}>
              <header>
                <b>{c.heading}</b>
                <small>{c.status}</small>
              </header>
              {show && (
                <div className="ed-ruler" role="img" aria-label={c.heading + ' · ' + entry.label}>
                  <div>
                    <i style={{ width: entry.percent + '%' }} />
                  </div>
                  <strong>{entry.label}</strong>
                </div>
              )}
              <div className="ed-impact">
                <svg aria-hidden="true" width="23" height="15" viewBox="0 0 23 15">
                  <path
                    d="M1 7Q9 5 20 7L13 2M20 7L14 13"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
                <span>{c[view]}</span>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
