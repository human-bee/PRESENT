import { memo, useId, useState } from 'react';
import { isGameArt, type Part } from '../../shared/assembly';
import type { FaceProps } from './types';
import './game.css';

export const gameNames: Record<string, string> = {
  motion: 'Game board',
  hero: 'Player',
  zone: 'Place',
  item: 'Item',
  clue: 'Clue',
  goal: 'Objective',
  meter: 'Track',
  roll: 'Die',
  event: 'Story',
};
function hash(key: string) {
  let n = 0;
  for (const c of key) n = (Math.imul(31, n) + c.charCodeAt(0)) >>> 0;
  return n;
}
export const tintOf = (p: Part) =>
  p.tint ?? (['teal', 'amber', 'blue', 'rose', 'green', 'violet'] as const)[hash(p.key) % 6];
const unique = (a: string, b: string) => a.trim().toLowerCase() !== b.trim().toLowerCase();
function symbolOf(p: Part) {
  const raw = p.symbol?.trim() || '';
  if (!raw || raw.length > 18 || /[a-z0-9]{2}/i.test(raw)) return '';
  return raw;
}
const Panorama = memo(function Panorama({ seed }: { seed: number }) {
  const id = 'wave' + useId().replace(/[^A-Za-z0-9]/g, '');
  const sun = 238 + (seed % 58);
  const horizon = 62 + (seed % 18);
  const crags = (n: number) =>
    Array.from({ length: 21 }, (_, i) => {
      const x = i * 20;
      const y =
        horizon + n * 23 + Math.sin(seed * 0.1 + i * 0.51 + n * 4.3) * 21 + Math.sin(i * 5 + seed) * 12;
      return x + ',' + y.toFixed(1);
    }).join(' ');
  return (
    <svg className="gm-pano" aria-hidden="true" viewBox="0 0 400 206" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor="var(--gm-mid)" />
          <stop offset="1" stopColor="var(--gm-light)" />
        </linearGradient>
      </defs>
      <path fill={'url(#' + id + ')'} d="M0 0H400V206H0Z" />
      <circle fill="#fff3be" cx={sun} cy="70" r="35" />
      {[1, 2, 3, 4].map((i) => (
        <circle
          key={i}
          fill="none"
          stroke="#fff9d3"
          strokeOpacity={0.61 / i}
          cx={sun}
          cy="70"
          r={35 + i * 8}
        />
      ))}
      <g fill="#fff9db" opacity=".78">
        <path d="M87 30h56l-26 1 26 2H66zM304 55h68l-21 3h-59zM10 95l126-6-45 5z" />
        {Array.from({ length: 10 }, (_, i) => seed + i).map((star) => (
          <path
            key={star}
            transform={'translate(' + (20 + ((star * 37) % 354)) + ' ' + (15 + ((star * 53) % 61)) + ')'}
            d="M0-4 1-1 4 0 1 1 0 4-1 1-4 0-1-1Z"
          />
        ))}
      </g>
      {[0, 1, 2, 3].map((i) => (
        <polygon
          key={i}
          fill="var(--gm-dark)"
          opacity={0.22 + i * 0.21}
          points={'0,206 ' + crags(i) + ' 400,206'}
        />
      ))}
      <path d="M0 184Q65 118 166 160T400 129V206H0Z" fill="var(--gm-ink)" opacity=".55" />
      <g fill="none" stroke="#fff4c4" opacity=".5" strokeWidth="1.2">
        <path d="M208 176Q206 160 254 147T319 94" strokeDasharray="6 5" />
        <circle cx="319" cy="94" r="4" />
        <circle cx="319" cy="94" r="10" />
      </g>
    </svg>
  );
});
function Emblem({ part: p }: { part: Part }) {
  const glyph = symbolOf(p);
  const hue = hash(p.key);
  return (
    <span className="gm-emblem" aria-hidden="true">
      {glyph ? (
        <span className="gm-symbol">{glyph}</span>
      ) : (
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.25"
          strokeLinejoin="round"
          strokeLinecap="round"
        >
          {p.kind === 'hero' ? (
            <>
              <path d="M4 105Q7 66 50 65T96 105" fill="var(--gm-mid)" />
              <path d="M30 74Q42 65 41 54L60 56 67 74Q51 87 30 74Z" fill="#ffcf93" />
              <path
                d="M24 28Q29 5 56 13 79 16 75 46L71 52Q65 69 52 68 39 67 33 58 19 56 22 45L26 41Z"
                fill={['#edb488', '#af704a', '#fac68f', '#d5986a'][hue % 4]}
              />
              <path
                d={
                  [
                    'M17 52Q3 35 19 26 15 12 35 8 44-4 65 6 90 6 84 26L72 38Q41 27 42 25 36 37 23 36Z',
                    'M24 48Q12 31 17 17L29 22 42 3 45 12 62 6 56 15 75 14Q92 19 75 34L71 25Q57 39 38 32L30 42Z',
                    'M23 64Q5 45 19 20 38-8 68 8 83 10 86 45L80 77 69 62Q81 42 53 25 47 36 34 40L34 53Z',
                  ][hue % 3]
                }
                fill="var(--gm-ink)"
              />
              <path d="M46 45v2m17-2v2m-8 1 2 5-3 1m-5 5q6 3 11-2" />
              {hue % 2 === 0 && (
                <g strokeWidth="2">
                  <circle cx="45" cy="46" r="8" />
                  <circle cx="65" cy="46" r="8" />
                  <path d="M53 44h4" />
                </g>
              )}
              <path d="m27 73 20 17 21-16" stroke="#fff2c0" />
            </>
          ) : p.kind === 'clue' ? (
            <>
              <circle cx="44" cy="43" r="25" fill="#fffaea" fillOpacity=".8" />
              <path d="M62 62 83 83M39 31l3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" strokeWidth="6" />
            </>
          ) : p.kind === 'goal' ? (
            <>
              <path d="M29 85V16M30 22Q48 7 77 22L62 37 78 53Q52 41 29 55Z" fill="var(--gm-mid)" />
              <path d="M14 85H60" />
            </>
          ) : p.kind === 'event' ? (
            <>
              <path d="M18 30Q33 11 54 24T86 20L76 72Q60 84 44 74T10 79Z" fill="#fff2be" />
              <path d="m27 41 42 3M23 53 56 55" />
            </>
          ) : (
            <>
              <path d="M19 41 31 25H69L81 41 50 78Z" fill="var(--gm-mid)" />
              <path
                d="M19 41H81M50 77 36 41 50 25 64 41 50 77M25 8v12M19 14h12M75 72v14M68 79h14"
                stroke="#fff9ca"
              />
            </>
          )}
        </svg>
      )}
    </span>
  );
}
function Links({
  links,
  select,
  full,
  limit = 1,
}: {
  links: Part[];
  select: (key: string) => void;
  full: boolean;
  limit?: number;
}) {
  if (!links.length) return null;
  return (
    <div className="gm-links">
      {(full ? links : links.slice(0, limit)).map((n) => (
        <button
          key={n.key}
          type="button"
          title={'Inspect ' + n.title}
          aria-label={'Inspect ' + n.title}
          data-game-link={n.key}
          onClick={() => select(n.key)}
        >
          <span aria-hidden="true">{symbolOf(n) || '◆'}</span>
          {n.title}
        </button>
      ))}
    </div>
  );
}
type Props = FaceProps & { disabled: boolean; rollStamp?: string };
function Counter({ part: p, act, disabled }: Props) {
  const count = Math.min(24, Math.max(1, p.maxHp));
  const valid = p.maxHp > 0;
  const ratio = valid ? Math.max(0, Math.min(1, p.hp / p.maxHp)) : 0;
  return (
    <div className="gm-control">
      <button
        type="button"
        data-game-action="decrement"
        aria-label={'Decrease ' + p.title}
        disabled={disabled || p.hp <= 0}
        onClick={() => act('hurt')}
      >
        −
      </button>
      <div className="gm-counter">
        <output data-game-value={p.hp} aria-label={p.title + ' value'}>
          {p.hp}
          {valid && <small> / {p.maxHp}</small>}
        </output>
        {valid && (
          <span className="gm-ticks" aria-hidden="true">
            {Array.from({ length: count }, (_, i) => i + 1).map((pip) => (
              <i key={pip} data-live={pip <= Math.round(count * ratio)} />
            ))}
          </span>
        )}
      </div>
      <button
        type="button"
        data-game-action="increment"
        aria-label={'Increase ' + p.title}
        disabled={disabled || p.hp >= (valid ? p.maxHp : 200)}
        onClick={() => act('heal')}
      >
        +
      </button>
    </div>
  );
}
function Fortune({ part: p, disabled, rollStamp, act }: Props) {
  const sides = p.sides || 20;
  return (
    <div className="gm-dice">
      <button
        type="button"
        className="gm-die"
        disabled={disabled}
        aria-label={'Toss d' + sides}
        onClick={() => act('roll')}
      >
        <span className="gm-poly" key={rollStamp || p.roll} data-rolled={!!p.roll}>
          <svg
            viewBox="0 0 112 112"
            aria-hidden="true"
            stroke="#ffe298"
            strokeWidth="1.5"
            strokeLinejoin="round"
          >
            <path d="M56 4 103 31 102 82 56 108 9 85 7 31Z" fill="var(--gm-dark)" />
            <path d="M56 4 32 25 79 25Z" fill="var(--gm-mid)" />
            <path
              d="M56 4 7 31 32 25 14 75 7 31M56 4 103 31 79 25 98 76 103 31"
              fill="#ffebaf"
              fillOpacity=".24"
            />
            <path d="M14 75 9 85 56 108 102 82 98 76 56 94Z" fill="var(--gm-ink)" />
            <path d="M14 75 32 25 79 25 98 76 56 94Z" fill="var(--gm-ink)" />
            <path
              d="M56 94 56 108M7 31 9 85M103 31 102 82M32 25 56 4 79 25M14 75 7 31M98 76 103 31"
              fill="none"
            />
            <path d="M19 74 35 29 77 29 93 74 56 90Z" strokeWidth=".75" fill="none" opacity=".5" />
          </svg>
          <strong data-game-value={p.roll} data-wide={p.roll > 99}>
            {p.roll || '?'}
          </strong>
        </span>
      </button>
      <div className="gm-dice-copy">
        <h3>{p.title}</h3>
        <button
          type="button"
          disabled={disabled}
          className="gm-press"
          aria-label={'Roll d' + sides}
          data-game-action="roll"
          onClick={() => act('roll')}
        >
          {p.roll ? 'Roll again' : 'Roll d' + sides}
        </button>
      </div>
    </div>
  );
}
function Toggle({ part: p, act, disabled }: Props) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={p.done}
      data-game-action="toggle"
      className="gm-toggle"
      aria-label={(p.done ? 'Reopen ' : p.kind === 'goal' ? 'Complete ' : 'Use ') + p.title}
      onClick={() => act('toggle')}
    >
      <span aria-hidden="true">{p.done ? '✓' : ''}</span>
      {p.done ? (p.kind === 'goal' ? 'Complete' : 'Used') : p.kind === 'goal' ? 'Complete' : 'Use'}
    </button>
  );
}
function Board({ part: p, nodes, full, select }: Props) {
  const [failed, setFailed] = useState('');
  const showArt = isGameArt(p.art) && p.art !== failed;
  const peers = nodes.filter((n) => n.key !== p.key);
  return (
    <div className="gm-table">
      <Panorama seed={hash(p.key)} />
      {showArt && (
        <img
          className="gm-original"
          draggable={false}
          alt=""
          src={p.art}
          onError={() => setFailed(p.art ?? '')}
        />
      )}
      <div className="gm-title">
        <h3>{p.title}</h3>
        {p.body && <p>{p.body}</p>}
        {peers.length > 0 && (
          <Links
            links={peers.filter((n) => (n.kind === 'goal' && !n.done) || n.kind === 'zone')}
            full={full}
            select={select}
            limit={4}
          />
        )}
      </div>
    </div>
  );
}
export function Game(props: Props) {
  const { part: p, nodes, full, select } = props;
  const links = nodes.filter(
    (n) =>
      n.key !== p.key &&
      (p.links.includes(n.key) ||
        n.links.includes(p.key) ||
        (p.owner && p.owner === n.title) ||
        (n.owner && n.owner === p.title)),
  );
  const priority = (q: Part) =>
    q.kind === 'motion'
      ? 4
      : p.owner === q.title || (p.kind === 'zone' && q.kind === 'hero')
        ? 0
        : p.links.includes(q.key)
          ? 1
          : 2;
  links.sort((a, b) => priority(a) - priority(b));
  const info = [
    ...new Set(
      [p.owner, p.state, p.label].filter(
        (x) => x && unique(x, p.title) && unique(x, p.body) && !links.some((n) => n.title === x),
      ),
    ),
  ];
  const zone = p.kind === 'zone',
    hero = p.kind === 'hero',
    meter = p.kind === 'meter',
    toggle = p.kind === 'item' || p.kind === 'goal';
  return (
    <div
      className="gm-face"
      data-testid="game-piece"
      data-game-kind={p.kind}
      data-game-key={p.key}
      data-tint={tintOf(p)}
      data-full={full}
    >
      {p.kind === 'motion' ? (
        <Board {...props} />
      ) : p.kind === 'roll' ? (
        <>
          <Fortune {...props} />
          {full && (
            <footer>
              {p.body && <p>{p.body}</p>}
              <Links links={links} select={select} full />
            </footer>
          )}
        </>
      ) : (
        <>
          {zone && <Panorama seed={hash(p.key)} />}
          <div className="gm-main">
            {!zone && !meter && <Emblem part={p} />}
            <div className="gm-copy">
              <h3>
                {zone || meter ? symbolOf(p) + ' ' : ''}
                {p.title}
              </h3>
              {p.body && (!meter || full) && <p>{p.body}</p>}
              {info.length > 0 && <small>{info.join(' · ')}</small>}
            </div>
          </div>
          {(hero || meter) && <Counter {...props} />}
          {(toggle || links.length > 0) && (
            <footer>
              {toggle && <Toggle {...props} />}
              {(!hero || full) && <Links links={links} full={full} select={select} limit={zone ? 2 : 1} />}
            </footer>
          )}
        </>
      )}
    </div>
  );
}
