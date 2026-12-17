import { useState } from 'react';
import { formatRemaining } from '../../shared/timer';
import type { FaceProps } from './timer';
import { durationLabel, Speaker, Wave } from './timer-elements';
import { useTimeDrag } from './timer-shift';
import './timer-face.css';

export function TimerFace(p: FaceProps) {
  const { title, status, timer, turn, items, clock, settings, pass, transfer, controls } = p;
  const [locked, setLocked] = useState(true);
  const keep = locked && !!status.next;
  const { shift, handlers } = useTimeDrag(p, keep, 'x');
  const total = timer.durationMs / 1000 + (keep ? 0 : shift);
  const elapsed = (timer.durationMs - status.remainingMs) / 1000;
  const spans = items.map((item, i) => item.seconds + (i === turn ? shift : keep && i === turn + 1 ? -shift : 0));
  let cursor = 0;
  const stops = spans.map((seconds, i) => {
    cursor += seconds;
    const offset = cursor - seconds;
    const width = (692 * seconds) / total;
    return {
      item: items[i],
      i,
      seconds,
      width,
      start: (692 * offset) / total,
      elapsed: Math.min(seconds, Math.max(0, elapsed - offset)),
    };
  });
  const active = stops[turn];
  const crowded = stops.some((s) => s.width < 88);
  const voice = status.phase?.speaker;
  const remaining = status.phase?.remainingMs ?? status.remainingMs;
  return (
    <div className="pt-rail">
      <div className="pt-heading">
        <h2 title={title}>{title}</h2>
        {settings}
      </div>
      <div className="pt-strip" data-crowded={crowded}>
        {stops.map((s) => (
          <div
            key={s.i}
            className="pt-segment"
            data-active={turn === s.i}
            data-done={s.elapsed >= s.seconds}
            style={{ left: s.start, width: s.width }}
            title={s.item.label + ' · ' + durationLabel(s.seconds)}
          >
            <div className="pt-stop">
              <h3>{s.item.label}</h3>
              <span>{durationLabel(s.seconds)}</span>
            </div>
            <div className="pt-fill" style={{ width: (100 * s.elapsed) / s.seconds + '%' }} />
            {(!crowded || s.i === turn) && (
              <div className="pt-person">
                <Speaker index={s.i} item={s.item} active={turn === s.i} size={42} />
              </div>
            )}
            {s.width > 80 && (
              <div className="pt-stamp">
                {s.elapsed >= s.seconds ? (
                  '✓ Done'
                ) : s.i === turn ? (
                  <>
                    <Wave running={status.running} />
                    {formatRemaining(remaining)}
                  </>
                ) : (
                  durationLabel(s.seconds)
                )}
              </div>
            )}
          </div>
        ))}
        <div className="pt-rule">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <span key={i * 20} style={{ left: i * 20 + '%' }}>
              {formatRemaining(i * total * 200)}
            </span>
          ))}
        </div>
        <button
          type="button"
          className="pt-slider"
          style={{ left: active.start + active.width }}
          title={keep ? 'Drag right to borrow from the next item' : 'Drag to adjust time'}
          aria-label="Slide agenda boundary"
          {...handlers}
        >
          Ⅱ
        </button>
      </div>
      <div className="pt-shift">
        <div>
          {status.next ? (
            <button type="button" role="switch" aria-checked={keep} onClick={() => setLocked(!locked)}>
              Keep end time <span />
            </button>
          ) : (
            <span>{status.remainingMs ? 'Drag the handle to adjust the countdown' : 'Time’s up'}</span>
          )}
        </div>
        <div>
          {shift ? (
            <strong>
              {shift > 0 ? '+' : ''}
              {shift}s
            </strong>
          ) : (
            transfer
          )}
          {pass}
        </div>
      </div>
      <div className="pt-readout">
        {clock}
        <div className="pt-whose">
          <small>
            {voice
              ? voice + '’s turn'
              : status.running
                ? 'Running'
                : !status.remainingMs
                  ? 'Finished'
                  : status.remainingMs === timer.durationMs
                    ? 'Ready'
                    : 'Paused'}
          </small>
          <h3>{items[turn].label}</h3>
        </div>
        {controls}
      </div>
    </div>
  );
}
