import { heroDye } from './Quest';
import { useId } from 'react';
import type { Part } from '../../shared/assembly';
import './map.css';

// All landmarks use the same baseline. The surrounding geography is
// decoration only; every named place, connection and player comes from the room.
const ink = '#163f39',
  sand = '#f4e5bf',
  paper = '#fffaed',
  gold = '#efb24b',
  rust = '#b34d34',
  lake = '#69aab2',
  moss = '#79a984';
const path = (d: string, fill = 'none', w = 2.1, stroke = ink) => (
  <path d={d} fill={fill} stroke={stroke} strokeWidth={w} />
);
const star = 'M0 -9 Q1 -1 7 0 Q1 1 0 9 Q-1 1 -7 0 Q-1 -1 0 -9Z';
function Tree({ x, y, z = 1 }: { x: number; y: number; z?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${z})`}>
      {path('M0 9V-9', 'none', 2.8)}
      {path('M0 -34L-8 -18L-5 -19L-12 -7L-7 -9L-16 3Q-3 8 16 2L7 -10L12 -8L5 -19L9 -19Z', moss, 1.7)}
      {path('M0 -29L-2 -19L3 -21L-3 -10L3 -13L-5 4Q7 4 14 1L6 -12L10 -10L4 -20L7 -20Z', ink, 0)}
      {path('M-8 1L-5 -3M-5 -13L-4 -15', 'none', 1.5, paper)}
    </g>
  );
}

function Fort({ tower = false }: { tower?: boolean }) {
  return (
    <>
      {[-1, 1].map((dir) => (
        <g key={dir} transform={`scale(${dir} 1)`}>
          {path('M21 -47H48L50 7L22 10Z', '#cebd91')}
          {path('M35 -45H47L49 6L35 8Z', '#8e9f81', 0)}
          {path('M19 -44L17 -57H24V-52H31V-59H37V-52H44V-57H51L49 -44Z', sand)}
          {path('M33 -35V-27M33 -15V-8', 'none', 3.4)}
          {path(
            'M38 -40L43 -41M44 -34L47 -35M42 -21L47 -23M40 -16L47 -18M21 -8L28 -8M33 -5L44 -7',
            'none',
            1.4,
          )}
        </g>
      ))}
      {tower ? (
        <>
          {path('M-21 -57L-25 8Q-3 14 24 7L21 -57Z', paper)}
          {path('M6 -57L4 10L23 7L21 -57Z', '#99aa8e', 0)}
          {path('M0 -88V-108L24 -102L0 -96', rust)}
          {path('M-30 -54L-1 -93L31 -55Q-2 -47 -30 -54Z', rust)}
          {path('M2 -88L14 -54M-4 -82L-11 -53M-20 -48L17 -48M-8 -34V-27M1 -34V-27M10 -34V-27', 'none', 2)}
          {path('M-8 9V-5Q-2 -22 8 -6V9Z', ink)}
        </>
      ) : (
        <>
          {path('M-29 9L-30 -41L0 -64L29 -42L27 9Z', sand)}
          {path('M-32 -42L-1 -69L34 -42L28 -37L0 -59L-26 -37Z', rust)}
          {path('M-20 9V-16Q-18 -50 0 -52Q18 -44 19 -16V10Z', '#af9e7e')}
          {path('M-14 9V-15Q-13 -34 0 -41Q12 -34 14 -14V10Z', ink)}
          {path('M-15 -37L-9 -33M-20 -19L-14 -17M16 -36L10 -31M19 -21L13 -19M-4 -52V-42M5 -51V-41')}
          {path('M-2 -36L6 -40L6 -33L-1 -29Z', gold, 0)}
          {path('M-18 10L18 10L25 14L-23 15ZM-25 16L26 16L32 21L-31 22Z', paper)}
        </>
      )}
    </>
  );
}

function Landmark({ symbol: s }: { symbol: string }) {
  switch (s) {
    case 'gate':
      return <Fort />;
    case 'tower':
      return <Fort tower />;
    case 'forest':
    case 'leaf':
      return (
        <>
          {[
            [-44, -5, 1.4],
            [33, -19, 1.6],
            [-8, -9, 2.1],
            [-25, 2, 1.25],
            [18, 2, 1.3],
            [48, 5, 0.8],
          ].map(([x, y, z]) => (
            <Tree key={x} x={x} y={y} z={z} />
          ))}
        </>
      );
    case 'water':
    case 'bridge':
      return (
        <>
          {path('M-65 1C-44 -12 -21 -6 -8 -14Q-5 -19 26 -11T62 -10Q67 4 27 11T-65 1Z', '#82c7c5', 0)}
          {s === 'bridge' ? (
            <>
              {path('M-55 4V-18Q-10 -63 54 -20V5L31 4Q20 -35 -1 -27Q-25 -29 -33 5Z', sand)}
              {path('M-57 -23Q-8 -69 60 -26L55 -19Q-7 -59 -54 -17Z', '#d89d64')}
              {path(
                'M-48 -13L-44 3M-33 -25L-27 -14M-20 -33L-16 -24M-2 -36L0 -28M17 -35L14 -24M33 -28L27 -16M44 -20L40 3M-54 -27V-43M53 -28V-42M-54 -39Q-16 -81 53 -39',
                'none',
                1.8,
              )}
            </>
          ) : (
            <>
              {path('M-45 -4L-42 -40L-25 -65L-16 -56L4 -82L31 -54L38 -30L50 -5L28 -9L-28 -4Z', '#78947f')}
              {path('M-39 -28L-25 -53L-16 -47L4 -66L8 -61L26 -52L34 -23L9 -30L-16 -21Z', '#426757', 0)}
              {path('M-17 -39L16 -40Q12 -15 22 -3L23 3L-26 2Q-9 -23 -17 -39Z', lake)}
              {path(
                'M-11 -36Q-7 -23 -16 -9M0 -35V-8M7 -34Q6 -9 12 -7M-27 -3Q-26 -10 -20 -4Q-12 -10 -9 -3M9 -3Q19 -13 23 -4Q32 -12 32 -2',
                'none',
                3,
                paper,
              )}
            </>
          )}
          {path('M-44 8Q-23 4 -3 9M4 7Q18 3 38 6M-11 12L12 13M55 -6l11 -1M-67 -4h9', 'none', 2, '#236e76')}
        </>
      );
    case 'crystal':
      return (
        <>
          {[-44, 0, 45].map((r, i) => (
            <g key={r} transform={`translate(${(i - 1) * 11} 1) rotate(${r}) scale(${i === 1 ? 1 : 0.71})`}>
              {path('M-10 5L-18 -45L0 -83L17 -49L14 2L0 12Z', i === 1 ? '#a19adc' : '#76c6c7')}
              {path('M0 -83L3 -43L17 -49L0 11Z', i === 1 ? '#736da7' : '#428e9a', 1.1)}
              {path('M-18 -45L3 -43L0 -82Z', paper, 1.4)}
              {path('M-13 -37L-10 -14', 'none', 3, paper)}
            </g>
          ))}
        </>
      );
    case 'fire':
      return (
        <>
          {path(
            'M-12 6Q-39 -5 -25 -43Q-19 -32 -17 -31Q-4 -49 -8 -83Q27 -58 13 -39Q27 -40 30 -55Q49 -11 16 6Z',
            '#e87535',
          )}
          {path('M-14 2Q-11 -14 -4 -19Q-3 -10 2 -20Q9 -33 3 -42Q28 -26 14 4Z', '#ffdd6b', 1.6)}
          {path(
            'M-39 7L-32 -4L-19 -1L-12 10L-33 12ZM-11 10L-7 0L8 -4L17 8L8 14ZM20 9L25 -4L37 -3L43 5L33 10Z',
            '#bcab89',
          )}
        </>
      );
    case 'key':
      return (
        <g transform="translate(3 -24) rotate(22)">
          {path('M-33 -6H39V9H34V17H25V8H18V17H9V5H-33Z', gold)}
          <circle cx="-33" cy="-1" r="24" fill={gold} stroke={ink} strokeWidth="3" />
          {path('M-45 -3L-31 -16L-19 -1L-33 11Z', ink)}
          {path('M-5 -2H34', 'none', 2, paper)}
        </g>
      );
    case 'chest':
      return (
        <>
          {path('M-42 -30L-33 -59L31 -63L41 -34Z', '#a46040')}
          {path('M-34 -30L-30 -50L26 -54L31 -32Z', '#613926')}
          {path('M-43 -26L-30 -42L-21 -40L-11 -46L2 -43L15 -50L23 -43L36 -44L41 -28Z', gold)}
          {path('M-44 -30L30 -28L42 -34L37 1L26 7L-41 4Z', '#ab5a34')}
          {path('M-43 -30L-30 -29L-27 4H-40ZM14 -29H28L26 7L14 6ZM-12 -27H4V-11H-12Z', gold)}
          {path('M-41 -23L28 -21L42 -28M-27 -5L13 -3M-4 -21v4')}
        </>
      );
    case 'eye':
    case 'beast':
      return (
        <>
          {path('M-42 5L-47 -23L-31 -59L-4 -82L29 -59L52 -20L47 7Z', '#6c867d')}
          {path('M-34 6L-36 -18Q-2 -84 34 -22L37 8Z', ink)}
          {s === 'eye' ? (
            <>
              {path('M-30 -20Q-5 -47 28 -20Q-5 5 -30 -20Z', gold, 2, paper)}
              {path('M-7 -20L0 -31L3 -18L-2 -10Z', ink)}
            </>
          ) : (
            <>
              {path('M-20 -17L-7 -12Q-20 -5 -20 -17M18 -17L6 -12Q17 -5 18 -17', 'gold', 2, gold)}
              {path('M-25 -38L-16 -28L-14 -42M17 -41L14 -29L28 -37', sand, 1.7)}
            </>
          )}
          {path('M-39 -27L-33 -42L-29 -39M-24 -55L-4 -74L2 -70M13 -62L27 -47', 'none', 2, sand)}
        </>
      );
    case 'stairs':
      return (
        <>
          {path('M-12 -14L-14 -64Q3 -95 30 -67L34 -13Z', '#bfb591')}
          {path('M-2 -25V-59Q8 -79 22 -60V-26Z', ink)}
          {Array.from({ length: 7 }, (_, i) => (
            <g
              key={String(i + 1)}
              transform={`translate(${9 - i * 3} ${-48 + i * 9}) scale(${0.4 + i * 0.12} 1)`}
            >
              {path('M-37 -1L-30 -7L34 -7L39 -1V7H-37Z', sand)}
              {path('M-37 -1H39V7H-37Z', '#a89678', 1.5)}
            </g>
          ))}
        </>
      );
    case 'lantern':
      return (
        <>
          <circle
            cx="0"
            cy="-34"
            r="16"
            stroke={ink}
            strokeWidth="3"
            fill="none"
            transform="translate(0 -36)"
          />
          {path('M-29 -50L-9 -66H9L29 -50L17 -3H-17Z', gold)}
          {path('M-29 -50H29L8 -68H-8ZM-23 9V3L-15 -5H15L23 3V9Z', '#773f30')}
          {path('M0 -49V-8M-24 -43H24M-19 -11H19')}
          {path('M-15 -19L-9 -34L-6 -20Z', paper, 2, paper)}
        </>
      );
    case 'moon':
      return <>{path('M14 -80C-54 -72 -30 25 39 -20Q-27 -14 14 -80Z', '#f7c85c', 2.5)}</>;
    case 'rope':
      return (
        <>
          {path('M-62 1L-31 -57L-8 -42L14 -60L57 6Z', '#90a58a')}
          {path('M-39 -41C16 -8 30 -66 10 -50C-7 -32 16 -11 1 10', 'none', 9, ink)}
          {path('M-39 -41C16 -8 30 -66 10 -50C-7 -32 16 -11 1 10', 'none', 5, gold)}
        </>
      );
    case 'stone':
      return (
        <>
          {path('M-31 4L-27 -65L0 -84L24 -61L32 4Z', '#789086')}
          {path('M-28 -65L-1 -76L8 -4L-28 4Z', '#b4b694', 1.4)}
          {path('M-16 -48L-3 -55L3 -39L-12 -32L-17 -48L-8 -21', 'none', 3, paper)}
        </>
      );
    default:
      return (
        <>
          {path('M-50 -42L0 -80L50 -42V-36H-50Z', '#cca578')}
          {path('M-29 -48L0 -69L29 -48Z', rust)}
          {[-35, -16, 16, 35].map((x) => (
            <g key={x} transform={`translate(${x} 0)`}>
              {path('M-5 -36H6L8 0H-7Z', sand)}
              {path('M-6 -32H6M-7 -4H6')}
            </g>
          ))}
          {path('M-46 0H46L53 6L55 12H-55L-53 5Z', sand)}
          {path('M-53 6H53')}
        </>
      );
  }
}

type Point = [number, number];
const layouts: Point[][] = [
  [],
  [[461, 280]],
  [
    [241, 318],
    [677, 186],
  ],
  [
    [159, 316],
    [456, 151],
    [751, 304],
  ],
  [
    [156, 306],
    [374, 137],
    [578, 336],
    [785, 163],
  ],
  [
    [141, 310],
    [301, 139],
    [464, 347],
    [609, 149],
    [790, 312],
  ],
];
const groves: Point[] = [
  [95, 99],
  [233, 189],
  [800, 255],
  [568, 435],
  [364, 308],
  [713, 103],
  [283, 416],
  [603, 74],
  [847, 401],
  [463, 229],
  [101, 399],
  [697, 394],
];
const ridge = 'M-66 20L-47 -4L-34 1L-5 -43L10 -27L15 -31L41 7L51 3L69 22';
function Compass() {
  return (
    <g transform="translate(895 52) scale(.75)" fill="none" stroke={ink}>
      <circle r="32" strokeWidth="1.4" />
      <circle r="28" strokeDasharray="1 4" />
      {[0, 90, 180, 270].map((a) => (
        <g key={a} transform={`rotate(${a})`}>
          {path('M-6 0L0 -41L6 0Z', paper, 1)}
          {path('M0 0L0 -41L6 0Z', a === 0 ? rust : ink, 0.6)}
        </g>
      ))}
      <circle r="6" fill={gold} />
      <text y="-48" fill={ink} fontSize="17" textAnchor="middle" stroke="none" fontWeight="700">
        N
      </text>
    </g>
  );
}
function AtlasPaper({ id, places, water }: { id: string; places: Point[]; water: Point[] }) {
  // Let discovered geography steer the river. Keep dry maps dry.
  const bends = [...water].sort((a, b) => a[1] - b[1]);
  let bank = bends[0]?.[0] ?? 0;
  let last = -80;
  const banks: [number, number, number, number][] = [];
  let river = 'M' + (bank - 82) + ' -80';
  for (const [x, y] of bends) {
    banks.push([Math.min(bank - 82, x - 55), Math.max(bank + 95, x), last, y]);
    const half = (last + y) / 2;
    river += ' C' + (bank + 95) + ' ' + half + ' ' + (x - 55) + ' ' + half + ' ' + x + ' ' + y;
    bank = x;
    last = y;
  }
  banks.push([bank - 175, bank + 78, last, 596]);
  river += ' C' + (bank + 78) + ' ' + (last + 102) + ' ' + (bank - 175) + ' 411 ' + (bank - 89) + ' 596';
  return (
    <>
      <defs>
        <pattern id={id} width="142" height="97" patternUnits="userSpaceOnUse">
          {Array.from({ length: 94 }, (_, i) => (
            <circle
              key={String(i + 1)}
              cx={(i + 131) ** 3.75 % 142}
              cy={(i * 89.525) % 97}
              r={0.2 + (i % 9) * 0.09}
              fill={ink}
              opacity={0.06 + (i % 4) * 0.02}
            />
          ))}
          {path('M23 56L26 60L26 54M26 60L30 57M110 84Q119 87 126 82M110 17L112 14', 'none', 1, '#829b78')}
        </pattern>
      </defs>
      <rect x="-50" y="-70" width="1044" height="665" fill="#f7eac7" />
      <g opacity=".57">
        {path('M-30 345Q129 402 172 346T327 339Q386 414 238 539H-15Z', '#e0deae', 0)}
        {path('M350 -20Q424 131 576 81T941 293L1001 -20Z', '#e5daaa', 0)}
        {path('M-15 160Q71 216 153 195T286 3L287 -30H-20Z', '#e0deae', 0)}
        {path('M1010 302Q916 284 799 386T402 565L1035 548Z', '#d0d9a5', 0)}
      </g>
      {[-1, 1].map((dir) => (
        <g key={dir} transform={dir < 0 ? 'rotate(180 472 252)' : undefined} opacity=".39">
          {Array.from({ length: 9 }, (_, i) => (
            <path
              key={String(i + 1)}
              transform={`translate(${i * 6} ${i * 11})`}
              d="M-98 211 Q-20 170 138 183C310 193 209 32 346 3Q439 -14 444 -116"
              fill="none"
              stroke="#9b9869"
              strokeWidth="1.3"
            />
          ))}
        </g>
      ))}
      {Boolean(water.length) && (
        <g>
          <path d={river} stroke="#629894" strokeWidth="44" fill="none" opacity=".72" />
          <path d={river} stroke="#cce3cc" strokeWidth="40" fill="none" />
          <path d={river} stroke="#9ecfc0" strokeWidth="32" fill="none" />
          {[-7, 6].map((dx) => (
            <path
              key={dx}
              transform={`translate(${dx} 0)`}
              d={river}
              stroke="#fcf8df"
              strokeDasharray="3 34 22 32 6 65"
              strokeWidth="2.2"
              fill="none"
            />
          ))}
        </g>
      )}
      <g opacity=".72">
        {[
          [25, 90, 1.06],
          [107, 81, 1.2],
          [172, 75, 0.9],
          [848, 438, 1.1],
          [925, 386, 1.4],
          [922, 433, 1.5],
          [6, 409, 1.6],
          [93, 434, 0.96],
          [975, 197, 1.36],
          [672, 41, 0.9],
        ].map(([x, y, k]) => (
          <g key={x} transform={`translate(${x} ${y}) scale(${k})`}>
            {path(ridge, '#d2bd88', 1.5, '#675b46')}
            {path('M-5 -41L-8 -23L1 -15L-5 4L3 -1L17 10L14 -9L22 -5L11 -21Z', '#938d66', 0)}
            {path('M-21 -17L-4 -43L8 -28L12 -31L22 -19L2 -25L0 -18L-10 -26Z', paper, 1, '#766d50')}
            {path('M-25 -8L-35 7M-22 -4L-31 8M-20 0L-24 7M29 5L40 14M19 4L28 13', 'none', 1.3, '#867d59')}
          </g>
        ))}
      </g>
      <rect x="-50" y="-70" width="1044" height="665" opacity=".54" fill={`url(#${id})`} />
      {groves
        .filter(
          ([x, y]) =>
            !water.length ||
            banks.every(([l, r, t, b]) => x + 50 < l || x - 30 > r || y + 10 < t || y - 40 > b),
        )
        .filter(([x, y]) => places.every(([a, b]) => Math.abs(x - a) > 129 || Math.abs(y - b) > 114))
        .map(([x, y]) => (
          <g opacity=".67" key={x}>
            <Tree x={x - 15} y={y} z={0.76} />
            <Tree x={x} y={y - 7} z={1.18} />
            <Tree x={x + 21} y={y + 4} z={0.88} />
            <Tree x={x + 41} y={y - 4} z={0.57} />
          </g>
        ))}
      <Compass />
    </>
  );
}

function clip(text: string, count: number) {
  return text.length <= count ? text : text.slice(0, count - 1).trimEnd() + '…';
}
function Route({ from, to }: { from: Point; to: Point }) {
  const [x, y] = from,
    [u, v] = to;
  const route = `M${x} ${y} C${x + (u - x) * 0.24} ${y - 100},${x + (u - x) * 0.76} ${v + 70},${u} ${v}`;
  return (
    <>
      {path(route, 'none', 12, paper)}
      <path
        d={route}
        strokeWidth="4.5"
        stroke={rust}
        fill="none"
        strokeDasharray="7 11"
        className="dm-trail"
      />
    </>
  );
}

export function DungeonMap({
  nodes,
  full,
  select,
}: {
  nodes: Part[];
  full: boolean;
  select: (key: string) => void;
}) {
  const id = 'paper' + useId().replace(/[^A-Za-z0-9]/g, '');
  const places = nodes.filter((p) => p.kind === 'room').sort((a, b) => a.step - b.step);
  const players = nodes.filter((p) => p.kind === 'hero');
  const n = places.length;
  if (!n) return <div className="dungeon-chart-empty">Listening for the first location…</div>;
  const index = new Map(places.map((r, i) => [r.key, i]));
  const playersAt = players.map(
    (p) => p.links.map((k) => index.get(k)).find((i) => i !== undefined) ?? n - 1,
  );
  const cols = Math.max(3, Math.ceil(n / 2));
  const points: Point[] =
    layouts[n] ??
    places.map((_, i) => [135 + (674 * (i < cols ? i : n - 1 - i)) / (cols - 1), i < cols ? 149 : 357]);
  const routes = new Set<string>();
  const paths: Point[][] = [];
  for (const [i, p] of places.entries()) {
    const links = p.links.flatMap((k) => {
      const j = index.get(k);
      return j === undefined || j === i ? [] : [j];
    });
    if (i && !links.length && !places.slice(0, i).some((r) => r.links.includes(p.key))) links.push(i - 1);
    for (const j of links) {
      const key = [i, j].sort((l, r) => l - r).join('-');
      if (!routes.has(key)) {
        paths.push([points[i], points[j]]);
        routes.add(key);
      }
    }
  }
  return (
    <svg
      className="dungeon-chart"
      viewBox={full ? '0 -30 944 565' : '0 0 944 505'}
      aria-label={n + ' mapped locations'}
      data-testid="dungeon-map"
      data-locations={n}
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <title>{n} explored locations, select a landmark to inspect it</title>
      <AtlasPaper
        id={id}
        places={points}
        water={points.filter((_, i) => ['bridge', 'water'].includes(places[i].symbol))}
      />
      {paths.map(([from, to]) => (
        <Route key={[...from, ...to].join(',')} from={from} to={to} />
      ))}
      {places.map((room, i) => {
        const guests = players.filter((_, j) => playersAt[j] === i);
        const active = guests.length > 0 || (!players.length && i === n - 1);
        const [x, y] = points[i];
        const width = Math.min(256, Math.max(153, room.title.length * 11 + 64));
        return (
          // biome-ignore lint/a11y/useSemanticElements: HTML buttons cannot wrap a shared SVG coordinate group.
          <g
            className="dm-location"
            transform={`translate(${x} ${y})`}
            key={room.key}
            role="button"
            aria-label={'Inspect ' + room.title}
            tabIndex={0}
            data-room={room.key}
            data-heroes={guests.map((h) => h.key).join(',')}
            onClick={(e) => {
              e.stopPropagation();
              select(room.key);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                e.stopPropagation();
                select(room.key);
              }
            }}
          >
            <title>{room.title + (guests.length ? ' · ' + guests.map((p) => p.title).join(', ') : '')}</title>
            <g className="dm-building">
              <ellipse
                cy="-2"
                rx="81"
                ry="29"
                fill={active ? '#edca76' : '#e6d6ab'}
                stroke={active ? rust : '#867b59'}
                strokeWidth={active ? 2 : 1.2}
              />
              <ellipse
                cy="-6"
                rx="80"
                ry="28"
                fill={active ? '#ffedb3' : '#fff4ce'}
                stroke={ink}
                strokeWidth="1.5"
              />
              <ellipse cy="1" rx="58" ry="14" fill="#614d2f" opacity=".16" />
              {path('M-61 6L-57 7M-56 10L-43 10M48 11L53 8L57 9M56 5H63', 'none', 1.5, '#7a7157')}
              <Landmark symbol={room.symbol} />
              {active && (
                <>
                  <path d={star} transform="translate(-60 -39)" fill={rust} />
                  <path d={star} transform="translate(61 -66) scale(.72)" fill={rust} />
                </>
              )}
            </g>
            <g transform={`translate(${-width / 2} 28)`}>
              <rect
                className="dm-label"
                width={width}
                height="39"
                rx="5"
                stroke={ink}
                strokeWidth="1.8"
                fill={active ? ink : paper}
              />
              <circle cx="20" cy="19" r="13" fill={active ? gold : '#e2d4ad'} />
              <text x="20" y="25" textAnchor="middle" fill={ink} fontSize="16" fontWeight="700">
                {i + 1}
              </text>
              <text
                x={width / 2 + 14}
                y="26"
                textAnchor="middle"
                fill={active ? paper : ink}
                className="dm-name"
              >
                {clip(room.title, 18)}
              </text>
            </g>
            {guests.slice(0, 4).map((p, j) => {
              const px = (j % 2 ? -1 : 1) * 72,
                py = -23 - 43 * Math.floor(j / 2);
              return (
                <g key={p.key} transform={`translate(${px} ${py})`} className="dm-token">
                  <circle r="22" fill={paper} stroke={ink} strokeWidth="2" />
                  <circle r="18" fill={heroDye(p.symbol)} />
                  <text textAnchor="middle" y="7" fontSize="20" fontWeight="700" fill={paper}>
                    {p.title.trim().charAt(0).toUpperCase()}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}
      <g transform="translate(24 453)">
        <rect width="214" height="34" rx="17" fill={paper} stroke="#8f8963" />
        <path stroke={rust} strokeWidth="3.5" fill="none" strokeDasharray="4 5" d="M14 20Q27 7 45 19" />
        <text x="58" y="23" fontSize="16" fontWeight="700" fill={ink}>
          {n} {n === 1 ? 'location' : 'locations'} found
        </text>
      </g>
      {!!players.length && (
        <g transform="translate(903 478)" textAnchor="end">
          {players
            .slice(0, 4)
            .reverse()
            .map((hero, i) => (
              // biome-ignore lint/a11y/useSemanticElements: SVG text and a token share a transformed group.
              <g
                className="dm-player"
                key={hero.key}
                transform={`translate(${-158 * i} 0)`}
                role="button"
                tabIndex={0}
                aria-label={'Inspect ' + hero.title}
                onClick={(e) => {
                  e.stopPropagation();
                  select(hero.key);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    select(hero.key);
                  }
                }}
              >
                <rect x="-148" y="-25" height="38" width="151" rx="19" fill={paper} fillOpacity=".72" />
                <circle cx="-129" cy="-5" r="12" fill={heroDye(hero.symbol)} stroke={paper} strokeWidth="2" />
                <text
                  x="-110"
                  y="1"
                  fontSize="18"
                  textAnchor="start"
                  strokeWidth="3"
                  stroke={paper}
                  fill={ink}
                  paintOrder="stroke"
                  fontWeight="700"
                >
                  {clip(hero.title, 11)}
                </text>
              </g>
            ))}
        </g>
      )}
    </svg>
  );
}
