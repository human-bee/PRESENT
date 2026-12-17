import type { CSSProperties } from 'react';
import type { FaceProps } from './types';
import './quest.css';

const ink = '#173e37',
  gold = '#e6b95d',
  paper = '#fff6db',
  brick = '#b34d34',
  sage = '#79a984',
  blue = '#69aab2';
export const heroDye = (symbol: string) =>
  ['scout', 'leaf', 'healer'].includes(symbol)
    ? '#2b7057'
    : ['bard', 'fox', 'fire'].includes(symbol)
      ? brick
      : ['mage', 'moon', 'owl'].includes(symbol)
        ? '#555884'
        : ['fighter', 'lantern'].includes(symbol)
          ? '#cb8d3c'
          : '#296878';

function Spark({ x, y, r = 8 }: { x: number; y: number; r?: number }) {
  return (
    <path
      transform={'translate(' + x + ' ' + y + ') scale(' + r / 10 + ')'}
      fill={gold}
      strokeWidth="1.4"
      d="M0-10Q1-1 8 0Q1 1 0 10Q-1 1-8 0Q-1-1 0-10Z"
    />
  );
}
function Portrait({ symbol }: { symbol: string }) {
  const fox = symbol === 'fox',
    owl = symbol === 'owl',
    frog = symbol === 'frog',
    animal = fox || owl || frog;
  const accent = heroDye(symbol),
    witch = ['mage', 'moon', 'crystal'].includes(symbol),
    bard = ['bard', 'fire'].includes(symbol);
  return (
    <>
      <path fill={ink} d="M46 87Q26 46 52 30Q84 15 99 48Q110 83 118 102Q83 118 36 100Z" />
      <path fill={accent} d="M20 127Q25 94 55 88Q66 86 81 86Q111 85 124 125Q84 143 20 127Z" />
      <path fill={paper} d="M48 97Q70 111 94 95L85 133L63 134Z" />
      <path
        d="M36 112L30 124M42 115L37 128M48 120L44 129M102 111L109 127M109 112L117 124"
        strokeWidth="1.5"
      />
      {animal ? (
        <g>
          <path
            fill={fox ? '#e88342' : owl ? '#b38460' : sage}
            d={
              frog
                ? 'M35 68Q28 46 46 42Q59 37 66 48L81 48Q92 32 108 47Q116 52 111 71Q122 97 73 105Q21 100 35 68Z'
                : 'M38 62Q26 44 28 20Q51 26 59 40Q70 34 85 40Q105 22 118 21Q119 46 108 63L117 84Q99 86 86 99L72 104Q61 102 44 91L28 85Z'
            }
          />
          {!frog && <path fill="#683c33" d="M40 51L35 32L51 45M94 44L111 31L106 51" />}
          {[-1, 1].map((k) => (
            <g key={k} transform={'translate(72 0) scale(' + k + ' 1)'}>
              <path fill={paper} strokeWidth="1.5" d="M0 91Q11 75 30 76L37 83Q27 84 20 94Q13 101 0 103" />
              <circle cx="20" cy={frog ? 59 : 66} r={owl ? 20 : 11} fill={owl ? paper : gold} />
              <circle cx="18" cy={frog ? 60 : 67} r={owl ? 11 : 6} fill={ink} />
              <circle cx="16" cy={frog ? 58 : 64} r="2" stroke="none" fill="white" />
              <path d="M8 54L17 49M25 82L30 84" strokeWidth="1.6" />
            </g>
          ))}
          {frog ? (
            <path fill="none" d="M51 83Q70 94 95 81" />
          ) : (
            <path
              fill={owl ? gold : ink}
              d={owl ? 'M63 77L72 73L81 77L72 89Z' : 'M65 85Q71 82 80 85L73 92Z'}
            />
          )}
        </g>
      ) : (
        <>
          <path fill="#ecb484" d="M41 69Q18 50 32 76Q35 86 46 84M98 72Q123 43 108 80L96 87" />
          <path
            fill={bard ? '#bc794c' : witch ? '#eeb68b' : '#df995e'}
            d="M40 66Q41 37 73 44Q101 44 101 66L97 85Q89 103 71 102Q50 101 43 86Z"
          />
          <path
            fill={witch ? '#efe7c7' : bard ? '#60342c' : '#8d542e'}
            d="M33 65Q33 26 73 31Q108 39 106 74L89 53L78 62L81 48Q61 66 42 67L40 78Z"
          />
          <path
            fill="none"
            d="M51 67Q56 64 62 66M80 65L89 64M72 75L69 82L73 83M63 90Q69 94 81 89"
            strokeWidth="2"
          />
          <ellipse fill={ink} cx="58" cy="74" rx="2.2" ry="4" />
          <ellipse fill={ink} cx="86" cy="73" rx="2.2" ry="4" />
          <path d="M49 81L47 84M53 81L51 84M93 80L91 83M97 80L95 83" stroke="#ba5d41" strokeWidth="1.8" />
          {witch ? (
            <g>
              <path
                fill={accent}
                d="M30 47Q42 39 53 21Q71 3 113 10L92 21Q106 37 104 44L130 58Q97 58 81 50Q55 43 16 57Z"
              />
              <path fill={gold} d="M38 39Q72 27 101 39L104 45Q76 37 29 48Z" />
              <Spark x={68} y={29} r={8} />
              <Spark x={83} y={19} r={5} />
            </g>
          ) : bard ? (
            <g>
              <path fill={accent} d="M34 53Q14 40 33 29Q49 20 64 31Q103 25 110 49L99 56Q82 41 34 53Z" />
              <path fill={gold} d="M83 38Q92 6 124 8L111 22L120 21Q109 35 83 38Z" />
              <path d="M79 42L106 21" />
            </g>
          ) : (
            <g>
              <path fill={accent} d="M26 53Q31 25 68 16Q110 19 113 64L93 45Q65 53 26 53Z" />
              <path fill={sage} d="M69 34Q48 37 41 12Q62 11 69 34ZM68 33Q74 10 95 10Q87 32 68 33Z" />
              <path d="M69 31L69 46M40 40L57 33" fill="none" />
              <circle cx="69" cy="42" r="5" fill={gold} />
            </g>
          )}
        </>
      )}
      <path fill={accent} d="M36 88Q62 109 105 89L113 104L81 112L99 131L74 119L52 133L58 115L32 104Z" />
      <path d="M39 99Q67 115 105 99" fill="none" stroke={gold} />
      <circle cx="72" cy="111" r="9" fill={gold} />
      <path fill={ink} d="M72 106L76 111L72 116L68 111Z" />
    </>
  );
}

function Landmark({ symbol: s }: { symbol: string }) {
  switch (s) {
    case 'bell':
      return (
        <>
          <circle cx="72" cy="21" r="10" fill={gold} />
          <circle cx="72" cy="106" r="14" fill="#c46e26" />
          <path fill={gold} d="M27 97C47 80 27 29 71 26C115 29 96 79 117 97L123 105H21Z" />
          <path d="M42 81H103M38 91H107M53 44Q69 32 92 44" fill="none" />
          <path stroke={paper} d="M60 51Q52 61 53 75" strokeWidth="5" />
          <path d="M31 38L21 29M113 38L125 29M26 57L11 54M118 57L133 54" />
        </>
      );
    case 'key':
      return (
        <g transform="rotate(40 72 72)">
          <path fill={gold} d="M65 55L79 55V100H97V114H88V107H79V124H65Z" />
          <path
            fill={gold}
            d="M72 14Q87 15 88 29C112 33 100 64 81 57L72 66L63 57C36 65 36 29 55 29Q57 15 72 14Z"
          />
          <circle cx="72" cy="39" r="12" fill={paper} />
          <path stroke={paper} d="M69 68V110" />
        </g>
      );
    case 'gate':
    case 'stairs':
    case 'shrine':
    case 'tower':
      return (
        <>
          <path
            fill="#b9ba9a"
            d={
              s === 'tower'
                ? 'M29 118L43 51L32 43V17H49V29H63V17H80V29H94V17H112V44L100 52L113 118Z'
                : 'M25 116V60Q33 14 73 16Q114 20 119 61V116Z'
            }
          />
          <path fill={ink} d="M47 118V70Q49 50 73 40Q98 51 98 70V118Z" />
          <path
            strokeWidth="2"
            d="M25 68H47M23 86H45M102 69H119M102 86H119M40 34L52 47M70 18V35M92 46L108 34M101 98L118 98"
          />
          <path fill={paper} d="M45 98H100V108H110V117H121V126H24V117H35V108H45Z" />
          <path d="M45 108H100M36 117H111" />
          <Spark x={72} y={73} r={16} />
        </>
      );
    case 'chest':
      return (
        <>
          <path fill="#c67a43" d="M17 65Q17 35 45 33H102Q126 37 126 65L119 110H24Z" />
          <path fill={gold} d="M18 59H126V73H18ZM34 36L42 34L45 110H33ZM99 34L109 36L109 110H98Z" />
          <path fill={gold} d="M56 58H88V84L72 92L56 84Z" />
          <path fill={ink} d="M72 65Q81 65 75 74L76 81H68L69 74Q63 65 72 65" />
          <path d="M45 48L97 48M46 99H95" strokeWidth="1.5" />
        </>
      );
    case 'forest':
    case 'leaf':
      return (
        <>
          <path fill={sage} d="M27 113Q14 48 111 17L119 53L106 54L117 61Q97 116 27 113Z" />
          <path
            fill="none"
            d="M18 126Q43 84 100 37M40 97L38 72M54 83L54 53M72 62L72 44M47 90L86 87M67 71L101 65M86 50H99"
          />
        </>
      );
    case 'rope':
      return (
        <g fill="none">
          <path
            d="M109 124Q131 74 97 41C39-14-4 90 55 104C109 120 118 49 74 45C23 41 52 97 69 85Q104 62 84 20"
            strokeWidth="14"
          />
          <path
            d="M109 124Q131 74 97 41C39-14-4 90 55 104C109 120 118 49 74 45C23 41 52 97 69 85Q104 62 84 20"
            stroke={gold}
            strokeWidth="8"
            strokeDasharray="4 6"
          />
        </g>
      );
    case 'bridge':
    case 'water':
      return (
        <>
          <path fill={blue} d="M10 95Q29 80 46 95Q67 108 84 95Q100 81 131 97L118 111Q69 136 24 111Z" />
          <path fill="none" stroke={paper} d="M34 99Q58 116 73 105M84 109Q104 93 119 102" />
          {s === 'bridge' ? (
            <>
              <path fill="#bc814c" d="M10 69Q68 13 133 69L125 83Q73 39 19 82Z" />
              <path strokeWidth="5" d="M23 45V94M119 45V94M40 40V62M101 39V62M64 29V51M37 43Q65 18 111 45" />
            </>
          ) : (
            <path fill={blue} d="M72 10Q120 77 72 79Q21 77 72 10Z" />
          )}
        </>
      );
    case 'lantern':
      return (
        <>
          <path fill="none" d="M57 41C23 3 120 1 87 41" />
          <path fill={gold} d="M34 54L59 31H85L111 54Z M50 99H95L104 117H40Z" />
          <path fill="#ffdf74" d="M40 54H105L94 101H50Z" />
          <path fill={paper} d="M64 99Q50 84 73 64Q71 76 81 81Q93 94 79 99Z" />
          <path fill="none" d="M54 55L60 99M90 55L84 99M52 40H93" />
        </>
      );
    case 'fire':
      return (
        <>
          <path
            fill="#e27244"
            d="M63 123Q5 102 50 42L56 61Q75 42 65 17Q105 36 96 76L112 61Q128 111 82 123Z"
          />
          <path fill={gold} d="M72 122Q37 105 74 72Q87 98 93 104Q93 118 72 122" />
        </>
      );
    case 'eye':
    case 'beast':
      return (
        <>
          <path fill={paper} d="M10 76Q70 4 134 76Q70 139 10 76Z" />
          <circle fill={blue} cx="72" cy="73" r="29" />
          <path fill={ink} d="M72 50Q95 75 72 96Q51 72 72 50" />
          <path d="M28 41L18 28M52 30L47 16M72 25L72 9M93 29L100 15M116 41L128 29M46 114L42 123M93 113L99 123" />
          <circle fill={paper} cx="83" cy="68" r="5" stroke="none" />
        </>
      );
    case 'moon':
      return (
        <>
          <path fill={gold} d="M85 18C42 47 77 109 124 73Q107 136 54 115C1 97 16 14 85 18Z" />
          <Spark x={97} y={47} r={18} />
          <Spark x={116} y={27} r={9} />
        </>
      );
    default:
      return (
        <>
          <path fill={s === 'stone' ? '#869589' : '#75b6b1'} d="M25 95L37 46L84 13L114 52L99 105L57 126Z" />
          <path fill={s === 'stone' ? '#c3c7b5' : '#c4f1cf'} d="M37 46L84 13L73 63L57 126L46 78Z" />
          <path fill={s === 'stone' ? '#62716b' : '#438584'} d="M73 63L114 52L99 105L57 126Z" />
          <path d="M84 13L87 62L73 110M94 74L100 68M91 84L100 76" fill="none" />
          <Spark x={50} y={55} r={13} />
        </>
      );
  }
}

function Crest({ part }: Pick<FaceProps, 'part'>) {
  const person = ['hero', 'npc'].includes(part.kind);
  // A role symbol (e.g. scout) can coexist with a species in the character name.
  const species = /\b(fox|owl|frog)\b/i.exec(part.title + ' ' + part.label)?.[0].toLowerCase();
  return (
    <svg
      viewBox="0 0 144 144"
      aria-hidden="true"
      className="qst-crest"
      stroke={ink}
      strokeWidth="3.2"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path
        d="M15 86Q-2 23 65 12C113 4 149 68 119 105Q87 148 36 119Z"
        fill={person ? '#f4dfaa' : '#f2ebd3'}
        stroke="none"
      />
      <path d="M23 107Q-5 62 26 32M96 13Q129 25 131 64M32 118Q56 139 96 126" strokeWidth="1.5" />
      {person ? <Portrait symbol={species ?? part.symbol} /> : <Landmark symbol={part.symbol} />}
      <Spark x={19} y={35} r={8} />
      <Spark x={122} y={98} r={10} />
      <Spark x={13} y={83} r={5} />
    </svg>
  );
}

function Die({ part }: Pick<FaceProps, 'part'>) {
  const value = part.roll > 0 ? String(part.roll) : '–';
  return (
    <div
      className="qst-die"
      data-roll={part.roll}
      role="img"
      aria-label={part.roll > 0 ? 'Rolled ' + value : 'Ready to roll'}
    >
      <svg
        viewBox="0 0 140 140"
        stroke={ink}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2.4"
        aria-hidden="true"
      >
        <path fill="#1f6453" d="M70 6L126 35L133 94L70 134L8 97L14 34Z" />
        <path fill="#a7d6bb" d="M14 34L70 6L127 35L70 24Z" />
        <path fill={sage} d="M14 34L70 24L33 101ZM127 35L70 24L107 101Z" />
        <path fill="#234f4a" d="M14 34L9 97L33 101ZM127 35L133 94L107 101Z" />
        <path fill="#376e65" d="M33 101L70 134L107 101Z" />
        <path fill="#0e3935" d="M70 24L107 101H33Z" />
        <path
          fill="none"
          stroke={gold}
          strokeWidth="1.4"
          d="M72 13L100 27M44 26L62 16M23 50L34 82M118 50L108 82M57 109L70 121L83 109"
        />
        <Spark x={72} y={43} r={6} />
        <Spark x={121} y={75} r={6} />
        <Spark x={21} y={73} r={6} />
      </svg>
      <strong key={value}>{value}</strong>
    </div>
  );
}
function Life({ part, act }: Pick<FaceProps, 'part' | 'act'>) {
  const percent = Math.min(100, Math.max(0, (part.hp * 100) / part.maxHp));
  return (
    <div className="qst-life" data-hp={part.hp}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path
          fill="#bb5038"
          stroke="#783522"
          strokeWidth="1.5"
          d="M12 21C6 16 1 12 2 7C3 2 10 2 12 7C14 2 21 2 22 7C23 12 17 17 12 21Z"
        />
      </svg>
      <span>
        {part.hp} / {part.maxHp}
      </span>
      <div className="qst-rail">
        <i style={{ width: percent + '%' }} />
      </div>
      <button
        type="button"
        aria-label="Lose one health"
        data-action="hurt"
        disabled={part.hp <= 0}
        onClick={() => act('hurt')}
      >
        −
      </button>
      <button
        type="button"
        aria-label="Restore one health"
        data-action="heal"
        disabled={part.hp >= part.maxHp}
        onClick={() => act('heal')}
      >
        +
      </button>
    </div>
  );
}
function Pennant({ nodes }: Pick<FaceProps, 'nodes'>) {
  const rooms = nodes.filter((n) => n.kind === 'room');
  const markers = rooms.slice(-7);
  return (
    <div className="qst-route">
      <svg viewBox="0 0 110 28" aria-hidden="true">
        {markers.length > 1 && (
          <path
            stroke={gold}
            fill="none"
            strokeDasharray="3 3"
            strokeWidth="1.6"
            d={'M' + markers.map((_, i) => i * 16 + 8 + ' ' + (i % 2 === 0 ? 19 : 9)).join('L')}
          />
        )}
        {markers.map((r, i) =>
          i === markers.length - 1 ? (
            <Spark key={r.key} x={8 + i * 16} y={i % 2 === 0 ? 19 : 9} r={9} />
          ) : (
            <circle
              key={r.key}
              cx={8 + i * 16}
              cy={i % 2 === 0 ? 19 : 9}
              r="4"
              stroke={gold}
              fill={ink}
              strokeWidth="2"
            />
          ),
        )}
      </svg>
      <span>
        {rooms.length} {rooms.length === 1 ? 'room' : 'rooms'}
      </span>
    </div>
  );
}

export function Quest({ part, nodes, full, select, act }: FaceProps) {
  const { kind, title, body, label, owner, state, done } = part;
  const banner = kind === 'motion',
    hero = kind === 'hero',
    die = kind === 'roll',
    toggle = kind === 'goal' || kind === 'item';
  const related = nodes.filter(
    (n) => n.key !== part.key && (part.links.includes(n.key) || n.links.includes(part.key)),
  );
  const sub = [
    ...new Set(
      (kind === 'item' ? [owner, state, label] : [label, owner, state]).filter(
        (x) => x && x !== title && x !== body && x !== kind,
      ),
    ),
  ].join(' · ');
  return (
    <div
      className="qst"
      data-quest-kind={kind}
      data-full={full}
      data-done={done}
      style={{ '--dye': heroDye(part.symbol) } as CSSProperties}
    >
      <div className="qst-row">
        <div className="qst-art">
          {die ? (
            <Die part={part} />
          ) : banner ? (
            <svg
              viewBox="0 0 144 144"
              aria-hidden="true"
              fill="none"
              stroke={ink}
              strokeLinejoin="round"
              strokeLinecap="round"
              strokeWidth="3"
            >
              <circle cx="72" cy="72" r="66" fill="#f7e8bf" />
              <circle cx="72" cy="72" r="58" stroke={gold} strokeDasharray="3 9" strokeWidth="6" />
              <g transform="translate(16,16) scale(.78)">
                <Landmark symbol={part.symbol} />
              </g>
            </svg>
          ) : (
            <Crest part={part} />
          )}
        </div>
        <div className="qst-copy">
          {sub && (
            <div title={sub} className="qst-sub">
              {sub}
            </div>
          )}
          <h3 data-quest-title="" title={title}>
            {title}
          </h3>
          {body && body !== title && <p>{body}</p>}
          {die && (
            <button className="qst-reroll" type="button" data-action="roll" onClick={() => act('roll')}>
              Roll d{part.sides || 20}
            </button>
          )}
        </div>
        {banner && <Pennant nodes={nodes} />}
      </div>
      {hero && part.maxHp > 0 && <Life part={part} act={act} />}
      {toggle && (
        <button
          type="button"
          data-action="toggle"
          className="qst-check"
          aria-label={
            (kind === 'goal' ? (done ? 'Reopen ' : 'Complete ') : done ? 'Restore ' : 'Use ') + title
          }
          aria-pressed={done}
          onClick={() => act('toggle')}
        >
          {done ? '✓' : '○'}
        </button>
      )}
      {full && related.length > 0 && (
        <div className="qst-links">
          {related.map((n) => (
            <button type="button" key={n.key} onClick={() => select(n.key)}>
              {n.title} ↗
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
