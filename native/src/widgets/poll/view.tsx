import type { CSSProperties } from 'react';
import { Actions, optionProps, route, Status, type BallotProps } from './poll';
import './view.css';

export const confirmFirst = false;
const palette = ['#ffd498', '#ff65a9', '#74ecbb', '#9dc6ff', '#be99ff', '#f8d857'];
const tau = 2 * Math.PI;
function polar(angle: number, r: number) {
  return { left: 50 + r * Math.sin(angle) + '%', top: 50 - r * Math.cos(angle) + '%' };
}
function sector(start: number, end: number) {
  const points = ['50% 50%'];
  for (let n = 0; n <= 64; n++) {
    const p = polar(start + ((end - start) * n) / 64, 50);
    points.push(p.left + ' ' + p.top);
  }
  return 'polygon(' + points.join(',') + ')';
}
function Emblem({ kind }: { kind: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.15"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 1 ? (
        <>
          <path d="M4 19h89l-7 7H13zM17 19l9-12h43l10 12M29 7v12M43 7v12M57 7v12M69 7v12M36 7l4-4h11" />
          <path d="M11 30q11-4 22 0t22 0t22 0t13 0" />
        </>
      ) : (
        <>
          <path d="M1 22Q50 0 99 22M1 26Q50 4 99 26M20 20v7M80 20v7M8 30h30m20 0h33" />
          {kind === 2 ? (
            <>
              <circle cx="41" cy="16" r="6" />
              <circle cx="59" cy="16" r="6" />
              <path d="M41 16l6-9 5 9H41l12-9h3l3 9M53 4h5M43 6h6" />
            </>
          ) : (
            <>
              <circle cx="51" cy="3" r="1.5" fill="currentColor" />
              <path d="M51 5v7l-4 6m4-6 4 6M47 11l4-5 4 5" />
            </>
          )}
        </>
      )}
    </svg>
  );
}

export function Ballot(p: BallotProps) {
  const n = p.options.length;
  const step = tau / n;
  const long = p.options.some((x) => x.length > 23);
  return (
    <section className="poll-orbit">
      <div className="poll-preamble">
        <Status p={p} />
        <h2>{p.question}</h2>
        <span className="poll-your-choice">
          {p.myVote >= 0
            ? 'Your vote · ' + p.options[p.myVote]
            : p.closed
              ? 'Voting has ended'
              : 'Choose a segment to vote'}
        </span>
        <Actions p={p} />
      </div>
      <div className="poll-wheel" data-compact={n >= 5 || long}>
        {p.options.map((label, i) => {
          const order = n === 3 ? [0, 2, 1][i] : i;
          const mid = (order + 0.5) * step;
          const glow = palette[i],
            center = polar(mid, n === 2 ? 26 : 28);
          const selected = i === p.myVote;
          const voters = p.voters[i]
            .slice()
            .sort((a, b) => Number(b.self) - Number(a.self))
            .slice(0, Math.floor(24 / n));
          return (
            <button
              key={label}
              {...optionProps(p, i)}
              className="option"
              title={label + ' · ' + p.voters[i].map((v) => v.name).join(', ')}
              style={
                {
                  ...center,
                  '--glow': glow,
                  '--shade': glow + '44',
                  '--segment': sector(mid - step / 2, mid + step / 2),
                } as CSSProperties
              }
            >
              <span
                className="poll-sector"
                aria-hidden="true"
                style={{
                  left: ((16.5 - parseFloat(center.left)) / 33) * 100 + '%',
                  top: ((15.5 - parseFloat(center.top)) / 31) * 100 + '%',
                }}
              >
                {voters.map((person, j) => (
                  <span
                    className={'poll-pearl' + (person.self ? ' my-pearl' : '')}
                    key={person.id}
                    style={polar(
                      mid + (j - (voters.length - 1) / 2) * Math.min(0.245, step / (voters.length + 1)),
                      44,
                    )}
                    title={person.name}
                  />
                ))}
              </span>
              <span className="poll-orbit-label">
                {selected && <span className="poll-tick">✓</span>}
                {label}
              </span>
              <strong>{p.counts[i]}</strong>
              {route(label) >= 0 && n <= 4 && <Emblem kind={route(label)} />}
            </button>
          );
        })}
        <div className="poll-hub">
          <b>{p.total}</b>
          {p.total === 1 ? 'vote' : 'votes'}
        </div>
      </div>
    </section>
  );
}
