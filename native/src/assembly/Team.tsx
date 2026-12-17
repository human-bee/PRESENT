import type { CSSProperties } from 'react';
import type { FaceProps } from './types';
import './team.css';

type Part = FaceProps['part'];
const palette = ['#ffae7f', '#a8b6fc', '#87d7b8', '#f6d164', '#ecaece', '#9acdda'];
const ink = '#132f32';
const clean = (s?: string) => s?.trim().toLowerCase() ?? '';
const personKey = (p: Part) => clean(p.owner || p.title);
const linked = (a: Part, b: Part) => a.links.includes(b.key) || b.links.includes(a.key);
const owns = (a: Part, b: Part) =>
  !!b.owner && [personKey(a), clean(a.title), clean(a.key)].includes(clean(b.owner));
const pending = (p: Part) => p.kind === 'task' && !p.done;

// These are decorative sketches, assigned by seat. They do not infer participant identity from the voice.
function Sketch({ seat }: { seat: number }) {
  const i = seat % palette.length,
    c = palette[i],
    hair = i % 3 === 2 ? '#984e31' : ink;
  const styles = [
    'M20 53Q10 34 23 21Q33 8 52 16Q67 12 72 31Q75 39 67 46L64 32Q54 40 43 35Q31 42 27 38L25 52Z',
    'M22 47Q9 42 11 25Q10 14 24 13Q25 1 41 9Q55 3 59 17Q71 15 72 27Q77 36 67 44L64 34Q57 30 49 32Q46 27 37 33Q28 30 26 45Z',
    'M27 43Q18 41 19 27Q20 16 32 16Q37 5 55 13Q65 13 66 22Q79 29 69 39L63 29Q49 38 38 30Q36 39 28 36Z',
    'M25 53Q7 32 25 20Q40 9 50 18Q68 17 70 29Q76 41 71 53L63 44L59 32Q41 43 32 34L28 50Z',
    'M24 56Q9 30 30 17Q34 9 45 14Q55 11 59 19Q71 18 72 34L68 49Q63 36 59 29Q47 40 33 42L27 55Z',
    'M22 51Q15 40 21 31L26 23L39 13L54 16Q68 14 72 30L68 47L61 33L56 37L55 28Q46 39 27 37Z',
  ];
  return (
    <svg
      className="tm-face"
      viewBox="0 0 96 96"
      aria-hidden="true"
      fill="none"
      stroke={ink}
      strokeWidth={2.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d="M10 55C2 20 43 2 69 15C99 29 90 72 66 82C36 94 18 77 10 55Z"
        fill={c}
        stroke="none"
        opacity=".57"
      />
      {i === 0 || i === 4 ? (
        <path
          fill={hair}
          d="M27 23Q10 35 16 54Q18 62 10 71Q25 83 38 72L67 72Q80 69 84 61Q72 63 72 34Q68 16 57 18Z"
        />
      ) : null}
      {i === 4 && <path fill={hair} d="M24 25Q7 21 16 10Q26-1 35 15Z" />}
      <path fill={c} d="M9 83Q17 71 39 67L54 66Q76 69 85 82Q45 99 9 83Z" />
      <path fill="#fffdf6" d="M39 59L36 71C37 81 52 80 55 71L54 60" />
      <path d="M38 65L51 68L38 72Z" fill={ink} stroke="none" />
      <path
        fill="#fffdf6"
        d="M29 33Q20 26 27 49C15 40 13 60 29 60Q34 73 53 69Q69 67 68 46Q70 19 46 22Q31 23 29 33Z"
      />
      <path fill={hair} d={styles[i]} />
      <path d="M21 51L25 55M38 43Q41 40 45 41M57 40L62 41M51 45L54 53L50 54M45 60Q51 64 56 58" />
      <path strokeWidth="3.4" d="M42 48V49M60 47V48" />
      {i % 3 === 0 && (
        <path d="M33 47Q41 44 48 47Q48 56 42 56Q33 56 33 47ZM54 46Q62 43 68 46Q69 55 62 55Q55 56 54 46ZM48 48L54 47M26 47L33 48" />
      )}
      {i === 2 && (
        <path d="M30 54Q37 59 46 58Q50 55 57 57Q64 58 67 51Q66 73 50 72Q31 71 30 54Z" fill={hair} />
      )}
      {i === 2 && <path d="M46 61Q52 65 56 60" stroke="#fffdf6" />}
      {i === 3 && (
        <path d="M17 34Q12 13 37 12Q59 6 70 25Q41 23 17 34ZM16 34Q52 19 80 27Q69 31 19 39Z" fill={c} />
      )}
      {i % 2 === 0 ? (
        <path d="M23 78L22 85M67 78L69 85M31 72Q41 89 59 73" />
      ) : (
        <path d="M12 82Q47 91 82 80M20 76L33 79M62 78L75 76" />
      )}
      <path d="M80 11L80 21M75 16H85M9 48L5 51" strokeWidth="2.8" />
    </svg>
  );
}
function Stamp({ kind, done }: { kind: string; done: boolean }) {
  return (
    <svg
      className="tm-stamp"
      viewBox="0 0 64 64"
      aria-hidden="true"
      fill="none"
      stroke={ink}
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {done || kind === 'task' ? (
        <>
          <path d="M8 15L48 11L52 51L12 53Q8 34 8 15Z" fill={done ? '#d3f975' : '#fffef8'} />
          {done ? (
            <path d="M17 31L28 41Q40 20 58 8" stroke="#126349" strokeWidth="6" />
          ) : (
            <path d="M17 45L29 44M43 48L46 47" strokeWidth="1.5" />
          )}
        </>
      ) : kind === 'issue' ? (
        <>
          <path d="M11 16L38 6L56 19L51 47L25 58L8 42Z" fill="#a8b6fc" />
          <path d="M15 20L32 33L51 23M32 33L28 52M24 13L43 28M43 28L42 36" />
        </>
      ) : kind === 'blocker' ? (
        <>
          <path d="M10 51L28 9Q31 4 34 10L57 50Q57 54 52 54L12 55Q6 55 10 51Z" fill="#ffae7f" />
          <path d="M31 22L32 35M33 43V44" strokeWidth="5" />
          <path d="M15 21L10 17M46 12L49 6M48 20L56 16" />
        </>
      ) : kind === 'goal' ? (
        <>
          <path
            d="M8 34Q4 14 26 11Q50 9 52 32Q55 52 33 55Q10 57 8 34ZM18 34Q15 19 33 21Q48 25 39 40Q23 52 18 34Z"
            fill="#d3f975"
            fillRule="evenodd"
          />
          <path d="M30 33L56 8L47 9L44 16M53 12V19L43 21" />
          <circle cx="30" cy="33" r="2" fill={ink} />
        </>
      ) : kind === 'decision' ? (
        <>
          <path d="M7 33Q5 11 29 9Q54 7 55 33Q57 51 32 55Q9 53 7 33Z" fill="#d3f975" />
          <path d="M18 31L28 41L45 21" strokeWidth="5" />
          <path d="M47 10L50 5M53 15L60 11M55 21H61" />
        </>
      ) : (
        <>
          <path d="M9 16Q32 9 52 17L55 42L40 44L25 56L27 45L10 43Z" fill="#a8b6fc" />
          <path d="M19 25H41M20 34L34 33" />
        </>
      )}
    </svg>
  );
}
function Dawn() {
  return (
    <svg
      className="tm-dawn"
      viewBox="0 0 104 76"
      aria-hidden="true"
      fill="none"
      stroke="#d3f975"
      strokeWidth="3"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21 53Q22 24 48 24Q75 23 79 49Z" fill="#d3f975" />
      <path d="M11 53L91 49M23 61L78 58M34 68L61 67M8 34L15 38M17 18L25 28M36 7L39 16M53 13L56 4M68 18L76 8M80 28L91 20M86 39L97 36" />
      <path d="M42 36V39M56 35L55 38M44 45Q49 48 55 43" stroke={ink} />
    </svg>
  );
}
function Marker() {
  return (
    <svg className="tm-marker" viewBox="0 0 145 10" preserveAspectRatio="none" aria-hidden="true">
      <path
        d="M3 7Q44 2 90 3T142 6Q90 3 43 8"
        stroke="currentColor"
        strokeWidth="3.5"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Heading({ part, nodes, select }: FaceProps) {
  const people = nodes.filter((p) => p.kind === 'person');
  const tasks = nodes.filter((p) => p.kind === 'task');
  const closed = tasks.filter((p) => p.done).length;
  const blockers = nodes.filter((p) => p.kind === 'blocker' && !p.done);
  const plans = nodes.filter((p) => p.kind === 'decision');
  const summary = [
    { label: 'People', value: people.length, first: people[0] },
    { label: 'Tasks done', value: closed + '/' + tasks.length, first: tasks.find(pending) ?? tasks[0] },
    { label: 'Blockers', value: blockers.length, first: blockers[0] },
    { label: 'Decisions', value: plans.length, first: plans[0] },
  ];
  return (
    <div className="tm-heading">
      <Dawn />
      <div className="tm-head-copy">
        <b title={part.title}>{part.title}</b>
        {(part.body || part.label) && <span>{part.body || part.label}</span>}
      </div>
      <div className="tm-stats">
        {summary.map(({ label, value, first }) => (
          <button
            key={label}
            type="button"
            disabled={!first}
            onClick={() => first && select(first.key)}
            aria-label={label + ' ' + value + (first ? ', open ' + first.title : '')}
            title={first?.title}
          >
            <span>{first || label !== 'Tasks done' ? value : '—'}</span>
            <small>{label}</small>
            {first && label === 'Blockers' && <Marker />}
          </button>
        ))}
      </div>
    </div>
  );
}
function issueLink(part: Part) {
  if (!part.url) return;
  try {
    const u = new URL(part.url);
    if (u.protocol === 'https:' && u.hostname === 'linear.app' && !u.username && !u.password) return u.href;
  } catch {}
}
function Connections({
  items,
  select,
  people,
  full,
}: {
  items: Part[];
  select: FaceProps['select'];
  people: Part[];
  full: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className="tm-links">
      {items.slice(0, full ? items.length : 1).map((p) => (
        <button
          key={p.key}
          type="button"
          className="tm-link"
          data-testid="team-linked"
          onClick={() => select(p.key)}
          title={p.title}
          aria-label={'Open ' + p.title}
        >
          {p.kind === 'person' ? (
            <Sketch seat={people.indexOf(p)} />
          ) : (
            <svg
              width="27"
              height="18"
              viewBox="0 0 27 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M2 2Q3 12 19 10L23 9M18 4L24 9L18 15" />
            </svg>
          )}
          <span>{p.title}</span>
        </button>
      ))}
    </div>
  );
}
export function Team(p: FaceProps) {
  const { part, nodes, full, act, select } = p;
  const { kind, label, owner, title, body, done, state } = part;
  const people = nodes.filter((x) => x.kind === 'person');
  const seat = people.findIndex((x) => x.key === part.key);
  const person = kind === 'person';
  const related = nodes.filter(
    (x) =>
      x.key !== part.key &&
      x.kind !== 'motion' &&
      (linked(part, x) ||
        (person && owns(part, x)) ||
        (x.kind === 'person' && owns(x, part)) ||
        kind === 'motion'),
  );
  const work = related.filter((x) => x.kind === 'task');
  const completed = work.filter((x) => x.done).length;
  const assigned = related.find((x) => x.kind === 'person' && owns(x, part));
  const order = related
    .slice()
    .sort(
      (a, b) => Number(b === assigned) - Number(a === assigned) || Number(pending(b)) - Number(pending(a)),
    );
  const issue = issueLink(part);
  const tag = [label, state].find((x) => !!x && ![owner, title, body].some((t) => clean(t) === clean(x)));
  const subtitle = person ? tag : owner && !assigned ? owner : tag;
  const decoration = palette[Math.max(0, seat) % palette.length];
  return (
    <div
      className="tm-body"
      data-kind={kind}
      data-full={full}
      data-done={done}
      style={{ '--tm-marker': decoration } as CSSProperties}
    >
      {kind === 'motion' ? (
        <Heading {...p} />
      ) : (
        <div className="tm-summary">
          {person ? (
            <Sketch seat={Math.max(0, seat)} />
          ) : kind === 'task' ? (
            <button
              type="button"
              className="tm-check"
              data-testid="team-toggle"
              aria-label={(done ? 'Reopen ' : 'Complete ') + title}
              aria-pressed={done}
              onClick={() => act('toggle')}
            >
              <Stamp kind={kind} done={done} />
            </button>
          ) : (
            <Stamp kind={kind} done={done} />
          )}
          <div className="tm-copy">
            <h3 title={title} data-title={part.key}>
              {title}
              {person && <Marker />}
            </h3>
            {person && tag && <span className="tm-role">{tag}</span>}
            {!person && body && clean(body) !== clean(title) && <p title={body}>{body}</p>}
          </div>
          {person && body && clean(body) !== clean(title) && (
            <p className="tm-update" title={body}>
              {body}
            </p>
          )}
          {!full && (
            <div className="tm-bottom">
              {issue && (
                <a
                  data-testid="team-linear"
                  className="tm-linear"
                  href={issue}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Linear ↗
                </a>
              )}
              {!person && subtitle && (
                <span className="tm-tag" title={subtitle}>
                  {subtitle}
                </span>
              )}
              {!!order.length && <Connections items={order} select={select} people={people} full={false} />}
              {person && !!work.length && (
                <span
                  className="tm-progress"
                  role="img"
                  aria-label={completed + ' of ' + work.length + ' tasks complete'}
                >
                  {work.slice(0, 6).map((x) => (
                    <i key={x.key} data-done={x.done} />
                  ))}
                  {completed}/{work.length}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {full && (
        <div className="tm-detail">
          {kind !== 'motion' && (
            <div className="tm-facts">
              {issue && (
                <a
                  data-testid="team-linear"
                  className="tm-linear"
                  href={issue}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Linear ↗
                </a>
              )}
              {owner && !person && (
                <span>
                  Owner <strong>{owner}</strong>
                </span>
              )}
              {label && !person && <span>{label}</span>}
              {state && clean(state) !== clean(label) && <span>{state}</span>}
              {kind === 'task' && <span>{done ? 'Done' : 'Open'}</span>}
              {person && !!work.length && (
                <span>
                  {completed} of {work.length} tasks done
                </span>
              )}
            </div>
          )}
          {!!order.length && (
            <>
              <h4>{person ? 'Linked work' : 'On the canvas'}</h4>
              <Connections items={order} select={select} people={people} full />
            </>
          )}
        </div>
      )}
    </div>
  );
}
