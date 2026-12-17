import { useEffect, useMemo, useState } from 'react';
import { useMaybeEditor, useValue } from 'tldraw';
import type { Activity, Claim } from '../../shared/activity';
import { debateBriefSchema, type DebateBrief } from '../../shared/debate-brief';
import { formatRemaining, readTimer, timerStatus, type TimerState } from '../../shared/timer';
import { stageState } from './debate-instruments';
import type { AudienceResult } from './debate-audience';
import { useDebateAudience } from './use-debate-audience';
import { EvidenceDiagram } from './evidence-diagram';
import { SourceLink } from './source-link';
import { variant } from './studio-variant';
import './live-desk.css';

type Mode = 'live' | 'record' | 'evidence';
type Source = DebateBrief['sources'][number];
type Brief = DebateBrief;
type Props = { activity: Activity; active: boolean; onFloor: () => void };
type BoardProps = Props & {
  timer?: TimerState;
  audience?: AudienceResult;
  brief?: Brief;
  pending?: string;
  error?: string;
};
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (t: number) =>
  new Date(t).toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

export function LiveDesk(props: Props) {
  const a = props.activity,
    editor = useMaybeEditor();
  const audience = useDebateAudience(a);
  const timer = useValue('Desk timer', () => {
    const timers = editor
      ?.getCurrentPageShapes()
      .filter((s) => s.type === 'present-widget' && s.props.kind === 'timer');
    const item = timers?.length === 1 ? timers[0] : null;
    return item?.type === 'present-widget' ? readTimer(item.props.data) : undefined;
  }, [editor]);
  const record = useValue('Debate evidence', () => {
    const item = editor?.getCurrentPageShapes().find((s) => {
      if (
        s.type !== 'present-widget' ||
        s.props.data.capability !== 'debate-research' ||
        editor.isShapeHidden(s)
      )
        return false;
      const state = s.props.data.state;
      return (
        state &&
        typeof state === 'object' &&
        !Array.isArray(state) &&
        state.activityId === a.id &&
        a.claims.some((c) => c.id === state.claimId && c.epoch === a.epoch)
      );
    });
    return item?.type === 'present-widget' ? item.props.data.state : null;
  }, [editor, a.id, a.epoch, a.claims]);
  const info = useMemo(() => {
    const result = debateBriefSchema.safeParse(record);
    if (result.success) return { brief: result.data };
    if (record && typeof record === 'object' && !Array.isArray(record)) {
      if (record.pending && typeof record.query === 'string') return { pending: record.query };
      if (record.error && typeof record.error === 'string') return { error: record.error };
    }
    return {};
  }, [record]);
  return (
    <LiveDeskBoard
      key={a.id + '-' + a.epoch}
      {...props}
      {...info}
      timer={timer}
      audience={audience?.result}
    />
  );
}

function Countdown({ timer }: { timer: TimerState }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (timer.endsAt === null) return;
    const handle = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (timer.endsAt != null && timer.endsAt <= t) clearInterval(handle);
    }, 300);
    return () => clearInterval(handle);
  }, [timer.endsAt]);
  const s = timerStatus(timer, now);
  return (
    <div
      className="ld-clock"
      data-testid="desk-clock"
      data-running={s.running}
      data-duration-ms={s.durationMs}
      data-remaining-ms={s.remainingMs}
    >
      <svg aria-hidden="true" width="34" height="34" viewBox="0 0 34 34">
        <circle cx="17" cy="17" r="14" fill="none" stroke="currentColor" opacity=".23" strokeWidth="3" />
        <circle
          cx="17"
          cy="17"
          r="14"
          transform="rotate(-90 17 17)"
          pathLength="100"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          strokeDasharray={(100 * s.remainingMs) / s.durationMs + ' 100'}
        />
        <path stroke="currentColor" fill="none" strokeLinecap="round" strokeWidth="1.8" d="M17 9v8l6 3" />
      </svg>
      <span>
        <b>{formatRemaining(s.remainingMs)}</b>
        <small>
          {s.running
            ? s.phase?.label || 'Running'
            : s.remainingMs === 0
              ? 'Time up'
              : s.remainingMs === s.durationMs
                ? 'Ready'
                : 'Paused'}
        </small>
      </span>
    </div>
  );
}

function Audience({ result }: { result?: AudienceResult }) {
  if (!result)
    return <section className="ld-notice">No audience poll linked. Choose one on the floor.</section>;
  return (
    <section
      className="ld-audience"
      data-testid="debate-audience"
      data-total={result.total}
      data-counts={result.counts.join(',')}
      data-poll-id={result.shapeId}
      data-closed={result.closed}
      data-simulated={result.simulated}
      aria-label={result.question}
    >
      <div className="ld-turnout">
        <span className="ld-label">{result.simulated ? 'Simulated audience' : 'Audience'}</span>
        <div>
          <b>{result.total}</b> {result.total === 1 ? 'vote' : 'votes'} · {result.closed ? 'Closed' : 'Open'}
        </div>
      </div>
      <div className="ld-audience-data">
        <div className="ld-scale">
          {result.options.map((o, i) => (
            <i
              key={o}
              style={{ width: (result.total ? (100 * result.counts[i]) / result.total : 0) + '%' }}
            />
          ))}
        </div>
        <div className="ld-choices">
          {result.options.map((o, i) => (
            <div key={o}>
              <i />
              <span title={o}>{o}</span>
              <b>{result.shares[i]}%</b>
              <small>({result.counts[i]})</small>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// Links, quotations and recorded reviews are signals of coverage, not a verdict.
function signals(c: Claim) {
  const sources = new Set(
    [
      ...(c.evidence?.question === c.text ? c.evidence.sources : []),
      ...(c.manualSources ?? []).filter((e) => e.version === c.version),
    ].map((s) => s.url),
  );
  return { links: sources.size, reviewed: c.evidenceVerification?.version === c.version, quoted: !!c.quote };
}

function ClaimLine({ c, n, active, open }: { c: Claim; n: number; active: boolean; open: () => void }) {
  const { links, reviewed, quoted } = signals(c);
  return (
    <button
      type="button"
      className="ld-claim"
      data-id={c.id}
      data-review={c.review}
      aria-pressed={active}
      onClick={open}
    >
      <span className="ld-claim-tag">
        <span>
          {pad(n)} &nbsp; {c.insight?.reasoning || c.review}
        </span>
        {links > 0 ? (
          <strong>
            {links} {links === 1 ? 'source' : 'sources'}
          </strong>
        ) : null}
        {reviewed ? <span>Reviewed</span> : null}
        {c.review !== 'open' && c.insight ? <span>{c.review}</span> : null}
        <span
          className="ld-signal"
          title={[
            quoted ? 'Original words' : 'No quote',
            links ? 'Sources attached' : 'No source',
            reviewed ? 'Reviewed' : 'Unverified',
          ].join(' · ')}
        >
          <svg width="30" height="13" aria-hidden="true" viewBox="0 0 30 13" fill="currentColor">
            <rect x="0" y="7" width="6" height="6" rx="1.5" opacity={quoted ? 1 : 0.18} />
            <rect x="10" y="4" width="6" height="9" rx="1.5" opacity={links ? 1 : 0.18} />
            <rect x="20" y="1" width="6" height="12" rx="1.5" opacity={reviewed ? 1 : 0.18} />
          </svg>
        </span>
        <span aria-hidden="true">↗</span>
      </span>
      <q>{c.text}</q>
      {c.insight && (
        <span className="ld-next">
          <svg width="21" height="16" fill="none" viewBox="0 0 21 16" aria-hidden="true">
            <path
              d="M1 1q1 11 17 8m-4-5 5 5-4 5"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
            />
          </svg>
          <span>{c.insight.implication}</span>
        </span>
      )}
    </button>
  );
}

function ClaimDetail({ a, claim, onSources }: { a: Activity; claim: Claim; onSources?: () => void }) {
  const u = a.utterances.find((x) => x.id === claim.utteranceId);
  const { reviewed, links } = signals(claim);
  const question = a.questions?.find((q) => q.id === claim.questionId);
  return (
    <aside key={claim.id} data-testid="claim-detail" className="ld-reader ld-paper">
      <div className="ld-label">
        {a.sides.find((s) => s.id === claim.sideId)?.name ?? 'Unassigned'} ·{' '}
        {claim.insight?.reasoning ?? 'Argument'} · {claim.review}
      </div>
      <h2>{claim.text}</h2>
      <div className="ld-badges">
        <span>{links ? links + ' references' : 'No reference attached'}</span>
        <span>{reviewed ? 'Reviewed by a participant' : 'Not verified'}</span>
      </div>
      {question && (
        <>
          <h3>Question</h3>
          <p>{question.text}</p>
        </>
      )}
      {claim.insight && (
        <>
          <h3>Implication</h3>
          <p>{claim.insight.implication}</p>
          <h3>What would test it?</h3>
          <p>{claim.insight.evidenceNeed}</p>
        </>
      )}
      {claim.quote && (
        <>
          <h3>Captured words {u ? ' · ' + clock(u.at) : ''}</h3>
          <blockquote>{claim.quote}</blockquote>
        </>
      )}
      {onSources && (
        <button className="ld-link" type="button" onClick={onSources}>
          View source material ↗
        </button>
      )}
      {!onSources &&
        claim.evidence?.question === claim.text &&
        claim.evidence.sources.map((ref) => (
          <p key={ref.id}>
            <SourceLink url={ref.url}>{ref.title}</SourceLink>
          </p>
        ))}
      {claim.manualSources
        ?.filter((s) => s.version === claim.version)
        .map((s) => (
          <p key={s.id}>
            <SourceLink url={s.url}>{s.quote}</SourceLink>
          </p>
        ))}
    </aside>
  );
}

function Crop({ source }: { source: Source }) {
  const crop = source.clip?.crop;
  const [failed, fail] = useState('');
  if (!crop || failed === crop || !crop.startsWith('/api/assets/')) return null;
  return (
    <img
      data-testid="source-crop"
      className="ld-crop"
      src={crop}
      alt={'Excerpt from ' + source.title}
      onError={() => fail(crop)}
    />
  );
}

function SourceCard({
  source,
  index,
  focus,
  onOpen,
  selected,
}: {
  source: Source;
  index: number;
  focus?: boolean;
  selected?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      className={'ld-source' + (focus ? ' ld-feature' : '')}
      data-source-index={index}
      data-testid="source-card"
      type="button"
      aria-label={'Open source ' + (index + 1)}
      aria-pressed={selected}
      onClick={onOpen}
    >
      <span className="ld-source-head">
        <b>{pad(index + 1)}</b>
        <strong>{source.publisher}</strong>
        <small>{source.kind === 'primary' ? 'Primary' : 'News'}</small>
        <span aria-hidden="true">↗</span>
      </span>
      <span className="ld-window">
        <Crop source={source} />
        {source.clip?.snippet ? (
          <span data-testid="source-snippet">
            <mark>{source.clip.snippet}</mark>
          </span>
        ) : (
          <span>{source.title}</span>
        )}
      </span>
    </button>
  );
}

function SourceDetail({ source, index }: { source: Source; index: number }) {
  return (
    <section
      key={source.url}
      data-testid="source-detail"
      data-source-index={index}
      className="ld-reader ld-paper"
    >
      <div className="ld-tools">
        <div className="ld-label">
          Source {pad(index + 1)} · {source.publisher} {source.date && ' · ' + source.date}
        </div>
        <div className="ld-link">
          <SourceLink url={source.url}>Open original</SourceLink>
        </div>
      </div>
      <h2>{source.title}</h2>
      <Crop source={source} />
      {source.clip?.snippet && (
        <blockquote data-testid="source-snippet">
          <mark>{source.clip.snippet}</mark>
        </blockquote>
      )}
      {source.clip?.locator && <p>{source.clip.locator}</p>}
    </section>
  );
}

function DataWaiting({
  activity: a,
  pending,
  error,
}: {
  activity: Activity;
  pending?: string;
  error?: string;
}) {
  return (
    <div className="ld-wait">
      <div className="ld-label">
        {pending ? 'Checking the sources' : error ? 'Research interrupted' : 'Argument trail'}
      </div>
      <div className="ld-stream" role="img" aria-label="Recent arguments by side">
        {a.claims.slice(-24).map((c, i) => (
          <i key={c.id} data-bank={a.sides.findIndex((s) => s.id === c.sideId) % 2}>
            {pad(a.claims.length - Math.min(a.claims.length, 24) + i + 1)}
          </i>
        ))}
        {a.ambient && <i className="ld-pulse" />}
      </div>
      <p>
        {pending || error || a.claims.at(-1)?.insight?.evidenceNeed || 'Listening for the first argument.'}
      </p>
    </div>
  );
}

type ViewContext = { activity: Activity; brief?: Brief; error?: string; pending?: string };
type OpenSource = (n: number) => void;
function Evidence({
  brief,
  activity,
  pending,
  error,
  expanded,
  openSource,
  gallery,
}: { expanded: boolean; openSource: OpenSource; gallery: () => void } & ViewContext) {
  const [index, setIndex] = useState(0);
  const [paused, pause] = useState(false);
  const count = brief?.sources.length ?? 0;
  useEffect(() => {
    if (count <= 1 || paused || expanded) return;
    const id = setInterval(() => setIndex((x) => (x + 1) % count), 9000);
    return () => clearInterval(id);
  }, [expanded, count, paused]);
  if (!brief) return <DataWaiting activity={activity} pending={pending} error={error} />;
  const sources: Source[] = brief.sources;
  const n = index % count;
  return (
    <div className="ld-proof">
      <div className="ld-diagram" data-testid="live-diagram">
        <EvidenceDiagram brief={brief} />
      </div>
      {!expanded && (
        <section
          aria-label="Source previews"
          className="ld-clips"
          onMouseEnter={() => pause(true)}
          onMouseLeave={() => pause(false)}
          onFocus={() => pause(true)}
          onBlur={() => pause(false)}
        >
          <div className="ld-tools">
            <button type="button" className="ld-label" onClick={gallery}>
              Sources · {count} ↗
            </button>
            <div className="ld-selectors">
              {sources.map((s, i) => (
                <button
                  type="button"
                  key={s.url}
                  title={s.title}
                  aria-label={'Preview source ' + (i + 1)}
                  aria-pressed={i === n}
                  onClick={() => setIndex(i)}
                >
                  {pad(i + 1)}
                </button>
              ))}
            </div>
          </div>
          <SourceCard key={sources[n].url} index={n} source={sources[n]} focus onOpen={() => openSource(n)} />
        </section>
      )}
    </div>
  );
}

export function LiveDeskBoard({
  activity: a,
  active,
  onFloor,
  timer,
  audience,
  brief,
  pending,
  error,
}: BoardProps) {
  const [mode, setMode] = useState<Mode>('live');
  const [pinned, setPinned] = useState('');
  const [source, setSource] = useState<number | null>(null);
  const [question, choose] = useState('');
  const questions = a.questions?.filter((x) => x.epoch === a.epoch) ?? [];
  const selectedQ = questions.find((q) => q.id === question);
  const q = selectedQ ?? questions.at(-1);
  const qIndex = q ? questions.indexOf(q) : -1;
  const claims = selectedQ ? a.claims.filter((c) => c.questionId === selectedQ.id) : a.claims;
  const focus = claims.find((c) => c.id === pinned) ?? claims.at(-1);
  const refs: Source[] = brief?.sources ?? [];
  const highlighted = source != null && refs[source] ? source : null;
  const selectSource = (i: number) => {
    setMode('evidence');
    setSource(i);
  };
  const change = (mode: Mode) => {
    setMode(mode);
    setSource(null);
    setPinned('');
    choose('');
  };
  const inspect = (id: string) => {
    setMode('record');
    setPinned(id);
  };
  const evidence = (expanded: boolean) => (
    <Evidence
      activity={a}
      brief={brief}
      error={error}
      pending={pending}
      expanded={expanded}
      openSource={selectSource}
      gallery={() => change('evidence')}
    />
  );
  const linked = a.claims.filter((c) => signals(c).links);
  const banks = [
    ...a.sides.map((s) => ({ name: s.name, id: s.id, score: s.manualScore })),
    ...(claims.some((c) => !c.sideId) ? [{ name: 'Unassigned', id: null, score: undefined }] : []),
  ];
  const display = { a: 'The floor', b: 'Open gallery', c: 'The record' }[variant];
  const clips = refs.filter((s) => s.clip?.snippet).length;
  const subject = q?.text ?? a.topic;
  return (
    <section
      className="live-desk"
      data-testid="live-desk"
      {...stageState(a, variant)}
      data-mode={mode}
      data-sources={refs.length}
      data-crops={refs.filter((r) => r.clip?.crop).length}
      data-excerpts={refs.filter((r) => r.clip?.snippet).length}
      data-questions={questions.length}
      aria-label="Live debate desk"
    >
      <div className="ld-content">
        <header className="ld-top">
          <div className="ld-brand">
            <i data-active={active && a.ambient} />
            {active && a.ambient ? 'Live' : 'Review'} <span> / {display}</span>
          </div>
          <nav aria-label="Reading views">
            {(
              [
                ['live', 'Live'],
                ['record', 'Arguments'],
                ['evidence', 'Sources'],
              ] as [Mode, string][]
            ).map(([id, title]) => (
              <button
                type="button"
                key={id}
                aria-pressed={mode === id}
                aria-label={title}
                onClick={() => change(id)}
              >
                {title} {id !== 'live' && <span>{id === 'record' ? a.claims.length : refs.length}</span>}
              </button>
            ))}
          </nav>
          {timer && <Countdown timer={timer} />}
          <button type="button" className="ld-return" aria-label="The floor" onClick={onFloor}>
            The floor ↗
          </button>
        </header>
        <div className="ld-question" data-testid="live-question" data-question-id={q?.id ?? ''}>
          <div className="ld-prompt">
            <div className="ld-label">
              {q ? 'Question ' + pad(qIndex + 1) + '  ·  ' + clock(q.at) : 'Motion'}
            </div>
            {q && <small>{a.topic}</small>}
          </div>
          <h1
            key={subject}
            data-length={subject.length > 160 ? 'long' : subject.length > 91 ? 'mid' : 'short'}
            title={subject}
          >
            <q>{subject}</q>
          </h1>
          {questions.length > 0 && (
            <label className="ld-question-count">
              <select
                aria-label="Browse questions"
                value={selectedQ?.id ?? ''}
                onChange={(e) => {
                  choose(e.target.value);
                  setPinned('');
                  setMode(e.target.value ? 'record' : 'live');
                }}
              >
                <option value="">Follow latest</option>
                {questions.map((v, i) => (
                  <option key={v.id} value={v.id}>
                    {pad(i + 1)} · {v.text}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="ld-center">
          {mode !== 'evidence' && (
            <div className="ld-banks" data-count={banks.length}>
              {banks.map((side, i) => {
                const list = claims.filter((c) => c.sideId === side.id).reverse();
                return (
                  <section
                    key={side.id ?? 'unknown'}
                    className="ld-side"
                    data-bank={i % 2}
                    aria-label={side.name + ' arguments'}
                  >
                    <div className="ld-side-head">
                      <b>{side.name}</b>
                      <span>{list.length}</span>
                      {side.score != null && <small>{side.score} pts</small>}
                    </div>
                    <div className="ld-list" key={mode === 'live' ? list[0]?.id : selectedQ?.id}>
                      {list.length ? (
                        list.map((c) => (
                          <ClaimLine
                            key={c.id}
                            n={a.claims.indexOf(c) + 1}
                            c={c}
                            active={focus === c}
                            open={() => inspect(c.id)}
                          />
                        ))
                      ) : (
                        <span className="ld-none">
                          {selectedQ ? 'No linked answer yet.' : 'Waiting for an argument…'}
                        </span>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
          {mode === 'live' && evidence(false)}
          {mode === 'record' && focus && (
            <ClaimDetail
              a={a}
              claim={focus}
              onSources={brief?.claimId === focus.id ? () => change('evidence') : undefined}
            />
          )}
          {mode === 'record' && !focus && (
            <div className="ld-wait">
              {selectedQ ? 'No arguments have been linked to this question.' : 'No arguments yet.'}
            </div>
          )}
          {mode === 'evidence' &&
            (!brief ? (
              evidence(true)
            ) : (
              <>
                <div className="ld-catalog">
                  <button
                    className="ld-overview"
                    type="button"
                    aria-pressed={highlighted === null}
                    onClick={() => setSource(null)}
                  >
                    Comparison ↗
                  </button>
                  {refs.map((s, i) => (
                    <SourceCard
                      key={s.url}
                      source={s}
                      index={i}
                      selected={highlighted === i}
                      onOpen={() => selectSource(i)}
                    />
                  ))}
                </div>
                {highlighted !== null ? (
                  <SourceDetail source={refs[highlighted]} index={highlighted} />
                ) : (
                  evidence(true)
                )}
              </>
            ))}
        </div>
        <div className="ld-status">
          <span>
            {a.claims.length} {a.claims.length === 1 ? 'argument' : 'arguments'} · {linked.length} with
            sources
          </span>
          <span>
            {pending
              ? 'Research in progress…'
              : brief
                ? refs.length +
                  ' reference' +
                  (refs.length === 1 ? '' : 's') +
                  ' · ' +
                  clips +
                  ' excerpt' +
                  (clips === 1 ? '' : 's')
                : error
                  ? 'Research unavailable'
                  : a.autoResearch
                    ? 'Listening for research leads'
                    : 'Automatic research off'}
          </span>
        </div>
        <Audience result={audience} />
      </div>
    </section>
  );
}
