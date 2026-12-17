import { LocalRecording } from './debate-recording';
import { AudienceTally, type AudienceControl } from './debate-audience';
import { useEffect, useRef, useState } from 'react';
import type { Activity } from '../../shared/activity';
import type { Send } from './activity-api';
import {
  journey,
  review,
  ReviewLabel,
  Score,
  Speaker,
  stageState,
  author,
  sourceFor,
  type DebateProps,
} from './debate-instruments';
import { SourceLink } from './source-link';

type Times = NonNullable<Activity['crossing']>;
function Estimate({ times, send, shared }: { times: Times; send: Send; shared: boolean }) {
  const [draft, setDraft] = useState<number>();
  const [editing, edit] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const revision = useRef(0);
  useEffect(() => () => clearTimeout(debounce.current), []);
  const wait = draft ?? times.wait;
  const ferry = times.ride + wait;
  const margin = Math.abs(ferry - times.walk);
  const maxWait = Math.max(10, Math.ceil(times.wait / 10) * 10);
  function adjust(next: number) {
    const req = ++revision.current;
    setDraft(next);
    clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      await send({ type: 'crossing', wait: next });
      if (req === revision.current) setDraft(undefined);
    }, 160);
  }
  return (
    <div className="db-simulator">
      <div className="db-verdict" aria-live="polite">
        <span>{shared ? 'Estimate' : 'Example'}</span>
        <strong>
          {margin === 0
            ? 'Same arrival time'
            : `${ferry < times.walk ? 'Ferry' : 'Walking'} saves ${margin} min`}
        </strong>
        <button type="button" onClick={() => edit(!editing)} aria-expanded={editing}>
          {editing ? 'Cancel' : 'Change times'}
        </button>
      </div>
      {editing && (
        <form
          className="db-assumptions"
          onSubmit={async (e) => {
            e.preventDefault();
            const values = new FormData(e.currentTarget);
            if (
              await send({
                type: 'crossing',
                walk: Number(values.get('walk')),
                ride: Number(values.get('ride')),
                wait: Number(values.get('wait')),
              })
            )
              edit(false);
          }}
        >
          {(['walk', 'ride', 'wait'] as const).map((k) => (
            <label key={k}>
              {k} (min)
              <input
                name={k}
                type="number"
                required
                min={k === 'wait' ? 0 : 1}
                max={120}
                step={1}
                defaultValue={k === 'wait' ? wait : times[k]}
              />
            </label>
          ))}
          <button type="submit">Save times</button>
        </form>
      )}
      {!editing && (
        <div className="db-route">
          <div className="db-trip" data-faster={ferry <= times.walk}>
            <div>
              <strong>Ride + wait</strong>
              <small>{times.ride} min ride</small>
            </div>
            <output>{ferry} min</output>
          </div>
          <label>
            Wait time <strong>{wait} min</strong>
            <input
              aria-label="Ferry wait in minutes"
              aria-valuetext={`${wait} minutes`}
              type="range"
              min="0"
              max={maxWait}
              value={wait}
              onChange={(e) => adjust(e.currentTarget.valueAsNumber)}
            />
            <span>
              <small>0 min</small>
              <small>{maxWait} min</small>
            </span>
          </label>
          <div className="db-trip" data-faster={times.walk <= ferry}>
            <div>
              <strong>Walk</strong>
              <small>Footbridge</small>
            </div>
            <output>{times.walk} min</output>
          </div>
        </div>
      )}
    </div>
  );
}

function Argument({ ctx, index }: { ctx: DebateProps; index: number }) {
  const { a, send } = ctx;
  const side = a.sides[index];
  const claims = a.claims.filter((c) => c.sideId === side.id);
  const containsMap = !!journey(a);
  const [id, pick] = useState('');
  const claim = claims.find((c) => c.id === id) ?? claims.at(-1);
  const source = claim && sourceFor(claim);
  return (
    <article className="db-position" data-bank={index}>
      <div className="db-byline">
        <Speaker ctx={ctx} side={side} />
        <Score side={side} send={send} />
      </div>
      {claim ? (
        <>
          <button
            type="button"
            title={claim.text}
            onClick={(e) => review(e.currentTarget, claim, 'edit')}
            className="db-statement db-clip"
            data-claim-text={containsMap ? claim.id : undefined}
          >
            <q>{claim.text}</q>
          </button>
          <div className="db-attribution">
            {author(a, claim) !== side.name && <span>{author(a, claim)}</span>}
            <ReviewLabel c={claim} />
            {claims.length > 1 && (
              <button
                type="button"
                onClick={() => pick(claims[(claims.indexOf(claim) + 1) % claims.length].id)}
              >
                {claims.indexOf(claim) + 1} / {claims.length} →
              </button>
            )}
          </div>
          {source ? (
            <SourceLink url={source.url}>
              <span className="db-clip">{source.text}</span>
            </SourceLink>
          ) : (
            <button
              className="db-proof"
              type="button"
              onClick={(e) => review(e.currentTarget, claim, 'evidence')}
            >
              ＋ Evidence & score
            </button>
          )}
        </>
      ) : (
        <button
          type="button"
          className="db-statement"
          onClick={(e) => review(e.currentTarget, undefined, 'read', side)}
        >
          ＋ {side.name} · Add a claim
        </button>
      )}
      {!containsMap && claims.length > 0 && (
        <section className="db-archive" aria-label={side.name + ' argument list'}>
          <div className="db-archive-head">
            <strong>
              {side.name} · {claims.length} {claims.length === 1 ? 'claim' : 'claims'}
            </strong>
            <span>{claims.filter((c) => sourceFor(c)).length} with sources</span>
            {id && (
              <button type="button" onClick={() => pick('')}>
                Follow latest ↗
              </button>
            )}
          </div>
          <ol>
            {claims
              .slice()
              .reverse()
              .map((c, i) => (
                <li key={c.id}>
                  <button
                    type="button"
                    title={c.text}
                    aria-pressed={c.id === claim?.id}
                    onClick={() => pick(c.id)}
                  >
                    <b>{String(claims.length - i).padStart(2, '0')}</b>
                    <span data-claim-text={c.id}>{c.text}</span>
                    <em>{sourceFor(c) ? 'Cited' : c.review}</em>
                  </button>
                </li>
              ))}
          </ol>
        </section>
      )}
      <svg viewBox="0 0 60 80" aria-hidden="true">
        <path d="M52 0 9 70" stroke="currentColor" strokeWidth="2.5" />
        <circle cx="9" cy="70" r="6" fill="white" />
      </svg>
    </article>
  );
}

export function DebateEdition(ctx: DebateProps & { audience?: AudienceControl }) {
  const { a, send } = ctx,
    times = journey(a);
  const [pair, setPair] = useState(0);
  const first = pair * 2;
  const open = a.claims.filter((claim) => {
    const index = a.sides.findIndex((side) => side.id === claim.sideId);
    return index < first || index > first + 1;
  });
  return (
    <section {...stageState(a, 'b')} className="db-cross" data-river={!!times}>
      <AudienceTally control={ctx.audience} result={ctx.audience?.result} />
      <div className="db-positions">
        <Argument ctx={ctx} index={first} />
        {a.sides[first + 1] && <Argument ctx={ctx} index={first + 1} />}
      </div>
      {open.length > 0 && (
        <aside className="db-outside" aria-label="Other contributions">
          {open.map((claim) => (
            <button
              key={claim.id}
              type="button"
              title={claim.text}
              onClick={(event) => review(event.currentTarget, claim)}
            >
              <strong>{a.sides.find((s) => s.id === claim.sideId)?.name || 'Open floor'}</strong>
              <span data-claim-text={claim.id}>{claim.text}</span>
            </button>
          ))}
        </aside>
      )}
      <div className="db-cross-actions">
        {!times && <LocalRecording activity={a} activeId={a.claims.at(-1)?.id} />}
        {a.sides.length > 2 && (
          <button
            type="button"
            className="db-action"
            onClick={() => setPair((pair + 1) % Math.ceil(a.sides.length / 2))}
          >
            Other perspectives →
          </button>
        )}
        <button className="db-action" type="button" onClick={(e) => review(e.currentTarget)}>
          ＋ New claim
        </button>
      </div>
      {times && <Estimate times={times} send={send} shared={!!a.crossing} />}
    </section>
  );
}
