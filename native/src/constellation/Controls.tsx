import { useEffect, useState } from 'react';
import { changeTimer, formatRemaining, readTimer, timerStatus } from '../../shared/timer';
import { isPollState, pollSummary } from '../../shared/poll';
import type { FaceProps } from './types';
import './controls.css';

function ClockFace({ object, mode, patch, open, children }: FaceProps) {
  const timer = readTimer(object.data);
  const [, tick] = useState(0);
  const { remainingMs, durationMs, running, phase } = timerStatus(timer, Date.now());
  // The room shares one deadline. Rendering the hand never patches the document.
  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => tick((i) => i + 1), 250);
    return () => window.clearInterval(interval);
  }, [running]);
  const action = running
    ? 'Pause'
    : !remainingMs
      ? 'Restart'
      : remainingMs === durationMs
        ? 'Start'
        : 'Resume';
  const ratio = remainingMs / durationMs;
  const time = formatRemaining(remainingMs);
  const label = !remainingMs
    ? 'Time up'
    : running
      ? phase?.label || 'Running'
      : remainingMs === durationMs
        ? 'Ready'
        : 'Paused';
  return (
    <div
      className="oc-face"
      data-testid="orbit-clock"
      data-running={running}
      data-duration={durationMs}
      data-remaining={remainingMs}
    >
      {mode === 'full' ? (
        children
      ) : (
        <div className="oc-clock" data-ending={remainingMs <= 10000}>
          <button
            type="button"
            className="oc-hand"
            title={`${action} timer`}
            aria-label={`${action} timer`}
            onClick={() => patch({ data: changeTimer(timer, running ? 'pause' : 'start', Date.now()) })}
          >
            <svg aria-hidden="true" viewBox="0 0 64 64" fill="none">
              <circle cx="32" cy="32" r="28" stroke="currentColor" strokeOpacity=".2" strokeWidth="4" />
              <circle
                cx="32"
                cy="32"
                r="28"
                stroke="currentColor"
                strokeWidth="4"
                strokeLinecap="round"
                pathLength={1}
                strokeDasharray={1}
                strokeDashoffset={1 - ratio}
                transform="rotate(-90 32 32)"
              />
              <path
                fill="currentColor"
                d={running ? 'M24 22h5v20h-5z M35 22h5v20h-5z' : 'M26 21v22l17-11z'}
              />
            </svg>
          </button>
          <button type="button" className="oc-readout" onClick={() => open('timer')} title="Open timer">
            <span role="timer" aria-label={`${time} remaining`} data-long={time.length > 5}>
              {time}
            </span>
            <small>{label}</small>
          </button>
        </div>
      )}
    </div>
  );
}

const colors = ['#126951', '#bd502d', '#828a92', '#6658a3', '#b28926', '#3c6a9a'];

function BallotFace({ audience, object, mode, open, children }: FaceProps) {
  const state = object.data.state;
  const result = audience ?? (isPollState(state) ? pollSummary(state) : undefined);
  if (!result) return <div className="oc-face">{children}</div>;
  const { counts, total, closed, options, question } = result;
  const overall = total + (total === 1 ? ' vote' : ' votes');
  return (
    <div
      className="oc-face"
      data-testid="orbit-ballot"
      data-counts={counts.join(',')}
      data-closed={closed}
      data-total={total}
      data-simulated={audience?.simulated === true}
      data-poll-id={audience?.shapeId}
    >
      {mode === 'full' ? (
        children
      ) : (
        <button
          className="oc-vote"
          type="button"
          title={question}
          onClick={() => open('poll')}
          aria-label={`${closed ? 'View poll results' : 'Open poll to vote'} · ${question} · ${overall}`}
        >
          <span className="oc-vote-status">
            <strong>{overall}</strong>
            <span>
              {audience?.simulated && 'Simulated · '}
              {closed ? 'Closed' : 'Open'}
            </span>
          </span>
          <span className="oc-stripe" aria-hidden="true">
            {counts.map((n, i) => (
              <span
                key={options[i]}
                style={{ background: colors[i], width: `${total ? (n / total) * 100 : 0}%` }}
              />
            ))}
          </span>
          <span className="oc-choices" data-crowded={options.length > 3}>
            {options.map((name, i) => {
              const share = total ? `${Math.round((1000 * counts[i]) / total) / 10}%` : '—';
              return (
                <span key={name} title={`${name} · ${counts[i]} of ${total} · ${share}`}>
                  <i style={{ background: colors[i] }} />
                  <span className="oc-name">{name}</span>
                  <b>
                    {share}
                    <small> · {counts[i]}</small>
                  </b>
                </span>
              );
            })}
          </span>
        </button>
      )}
    </div>
  );
}

function MotionFace({ activity, open, mode, children }: FaceProps) {
  const count = activity.claims.filter((c) => c.epoch === activity.epoch).length;
  const sides = activity.sides.slice(0, 2);
  return (
    <div
      className="oc-face"
      data-testid="orbit-motion"
      data-claims={count}
      data-for-score={sides[0]?.manualScore ?? 0}
      data-against-score={sides[1]?.manualScore ?? 0}
    >
      {mode === 'full' ? (
        children
      ) : (
        <button className="oc-motion" type="button" title={activity.topic} onClick={() => open('stage')}>
          <span className="oc-topic" data-long={activity.topic.length > 86}>
            {activity.topic}
          </span>
          <span className="oc-score">
            <span className="oc-score-title">
              Judge points · {count} {count === 1 ? 'claim' : 'claims'}
            </span>
            <span className="oc-points">
              {sides.map((side) => (
                <span key={side.id} title={`${side.name} · ${side.manualScore ?? 0}`}>
                  <span>{side.name}</span>
                  <b>{side.manualScore ?? 0}</b>
                </span>
              ))}
            </span>
          </span>
        </button>
      )}
    </div>
  );
}

export function Controls(p: FaceProps) {
  if (p.kind === 'timer') return <ClockFace {...p} />;
  if (p.kind === 'poll') return <BallotFace {...p} />;
  return <MotionFace {...p} />;
}
