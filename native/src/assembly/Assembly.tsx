import { useEffect, useLayoutEffect, useRef } from 'react';
import { HTMLContainer, stopEventPropagation, useEditor, useValue, type Editor } from 'tldraw';
import { collection, asPart, placement, type Part, type Frame } from '../../shared/assembly';
import type { PresentWidgetShape } from '../../shared/tldraw-schema';
import { Team } from './Team';
import { Game, gameNames, tintOf } from './Game';
import { Quest } from './Quest';
import { DungeonMap } from './Map';
import type { FaceProps } from './types';
import './assembly.css';

const items = (ed: Editor, scene: Part['scene']) =>
  collection(ed.getCurrentPageShapes()).filter((row) => row.part.scene === scene);
const box = (s: PresentWidgetShape): Frame => ({ x: s.x, y: s.y, w: s.props.w, h: s.props.h });
const followers = new WeakMap<Editor, { x: number; y: number; z: number }>();
function fit(ed: Editor, scene: Part['scene'], force = false) {
  const cards = items(ed, scene);
  if (!cards.length) return;
  const full = cards.find((c) => c.shape.meta.closeup);
  const screen = ed.getViewportScreenBounds();
  const frames = (full && screen.w < 740 ? [full] : cards).map((c) => box(c.shape));
  const left = Math.min(...frames.map((f) => f.x)),
    top = Math.min(...frames.map((f) => f.y));
  const w = Math.max(...frames.map((f) => f.x + f.w)) - left,
    h = Math.max(...frames.map((f) => f.y + f.h)) - top;
  const prior = followers.get(ed),
    cur = ed.getCamera();
  if (
    !force &&
    prior &&
    (Math.abs(prior.x - cur.x) > 1 || Math.abs(prior.y - cur.y) > 1 || Math.abs(prior.z - cur.z) > 0.005)
  )
    return;
  const z = Math.max(0.09, Math.min(1.12, (screen.w - 128) / w, (screen.h - 316) / h));
  const target = { x: screen.w / 2 / z - left - w / 2, y: (screen.h / 2 - 29) / z - top - h / 2, z };
  followers.set(ed, target);
  ed.setCamera(target, {
    animation: { duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 290 },
  });
}
function frameView(ed: Editor, scene: Part['scene'], id?: string) {
  if (ed.getIsReadonly()) return;
  const cards = items(ed, scene);
  let i = 0;
  const zoom = cards.some((c) => c.part.key === id && !c.shape.meta.closeup);
  const focus = cards.find((c) => c.part.key === id);
  // Reserve a clear area when a neighboring scene also has a focus layout.
  const other = ed
    .getCurrentPageShapes()
    .flatMap((s) => (asPart(s)?.scene === scene ? [] : [ed.getShapePageBounds(s.id)]))
    .filter((b) => !!b);
  const occupied = other.some(
    (b) =>
      b.x < 1800 && b.x + b.w > 0 && b.y < Math.max(752, Math.ceil(cards.length / 2) * 111) && b.y + b.h > 0,
  );
  const origin = occupied ? Math.max(0, ...other.map((b) => b.x + b.w)) + 64 : 0;
  const locked = cards.some((c) => ed.isShapeOrAncestorLocked(c.shape.id));
  if (locked) {
    if (focus) ed.zoomToBounds(ed.getShapePageBounds(focus.shape.id)!, { animation: { duration: 260 } });
    return;
  }
  ed.markHistoryStoppingPoint('Focus linked canvas pieces');
  ed.run(() => {
    ed.updateShapes(
      cards.map(({ shape: s, part }) => {
        const home = (s.meta.beforeFocus as Frame | undefined) ?? box(s);
        const featured = zoom && part.key === id;
        const j = i;
        if (!featured) i++;
        const pos = !zoom
          ? home
          : featured
            ? { x: origin, y: 0, w: 1070, h: 752 }
            : { x: origin + 1098 + (j % 2) * 346, y: Math.floor(j / 2) * 111, w: 330, h: 97 };
        return {
          id: s.id,
          type: s.type,
          x: pos.x,
          y: pos.y,
          props: { w: pos.w, h: pos.h },
          meta: { ...s.meta, closeup: featured, summary: zoom && !featured, beforeFocus: zoom ? home : null },
        };
      }),
    );
    ed.selectNone();
  });
  fit(ed, scene, true);
}
function gather(ed: Editor, scene: Part['scene']) {
  if (ed.getIsReadonly()) return;
  const seen: Part[] = [],
    occupied: Frame[] = [];
  const cards = items(ed, scene);
  const leadGoal = cards.find((c) => c.part.kind === (scene === 'game' ? 'motion' : 'goal'));
  const rank = (c: (typeof cards)[number]) =>
    c === leadGoal
      ? 0
      : ['motion', 'hero', 'room', 'npc', 'roll', 'map', 'person', 'decision', 'blocker', 'issue'].includes(
            c.part.kind,
          )
        ? 1
        : c.part.kind === 'item'
          ? 2
          : 3;
  const fixed = ed
    .getCurrentPageShapes()
    .filter((s) => asPart(s)?.scene !== scene || ed.isShapeOrAncestorLocked(s.id));
  for (const s of fixed) {
    const bounds = ed.getShapePageBounds(s.id);
    if (bounds) occupied.push({ x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h });
  }
  const updates = cards
    .sort((a, b) => rank(a) - rank(b))
    .flatMap(({ shape: s, part }) => {
      if (ed.isShapeOrAncestorLocked(s.id)) {
        return [];
      }
      const pos = placement(part, seen, occupied);
      seen.push(part);
      occupied.push({ ...pos, key: part.key });
      return [
        {
          id: s.id,
          type: s.type,
          x: pos.x,
          y: pos.y,
          props: { w: pos.w, h: pos.h },
          meta: { ...s.meta, closeup: false, summary: false, beforeFocus: null },
        },
      ];
    });
  ed.markHistoryStoppingPoint('Arrange the family');
  ed.updateShapes(updates);
  ed.selectNone();
  fit(ed, scene, true);
}
function sample(sides: number) {
  const n = Math.min(100, Math.max(2, sides || 20));
  const bytes = new Uint32Array(1);
  do {
    crypto.getRandomValues(bytes);
  } while (bytes[0] >= Math.floor(4294967296 / n) * n);
  return 1 + (bytes[0] % n);
}
const names: Record<string, string> = {
  person: 'Check-in',
  motion: 'Live',
  blocker: 'Blocker',
  hero: 'Party',
  issue: 'Linear',
  map: 'Expedition',
  roll: 'Chance',
  room: 'Location',
  npc: 'Encounter',
};
export function Assembly({ shape, part }: { shape: PresentWidgetShape; part: Part }) {
  const ed = useEditor();
  const nodes = useValue('Linked scene', () => items(ed, part.scene).map((t) => t.part), [ed, part.scene]);
  const game = part.scene === 'game';
  const disabled = useValue(
    'Game authority',
    () => ed.getIsReadonly() || ed.isShapeOrAncestorLocked(shape.id),
    [ed, shape.id],
  );
  const full = !!shape.meta.closeup;
  const tiny = !!shape.meta.summary;
  const select = (key: string) => frameView(ed, part.scene, key);
  const act: FaceProps['act'] = (action) => {
    const current = ed.getShape(shape.id);
    if (
      !current ||
      current.type !== 'present-widget' ||
      ed.getIsReadonly() ||
      ed.isShapeOrAncestorLocked(shape.id)
    )
      return;
    const old = asPart(current);
    if (!old) return;
    const change =
      action === 'toggle'
        ? { done: !old.done, state: old.done ? 'Open' : old.kind === 'item' ? 'Used' : 'Done' }
        : action === 'roll'
          ? { roll: sample(old.sides) }
          : {
              hp: Math.max(0, Math.min(old.maxHp || (game ? 200 : 0), old.hp + (action === 'heal' ? 1 : -1))),
            };
    ed.markHistoryStoppingPoint('Update ' + old.kind);
    ed.updateShape({
      id: current.id,
      type: current.type,
      ...(game && action === 'roll' ? { meta: { ...current.meta, gameRoll: crypto.randomUUID() } } : {}),
      props: { data: { ...current.props.data, part: { ...old, ...change } } },
    });
  };
  const ref = useRef<HTMLDivElement>(null);
  const prior = useRef(box(shape));
  useLayoutEffect(() => {
    const from = prior.current,
      to = box(shape);
    prior.current = to;
    if (
      !ref.current ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      (from.w === to.w && from.h === to.h)
    )
      return;
    const a = ref.current.animate(
      [
        {
          transformOrigin: 'top left',
          transform:
            'translate(' +
            (from.x - to.x) +
            'px,' +
            (from.y - to.y) +
            'px) scale(' +
            from.w / to.w +
            ',' +
            from.h / to.h +
            ')',
          opacity: 0.52,
        },
        { transformOrigin: 'top left', transform: 'none', opacity: 1 },
      ],
      { duration: 250, easing: 'ease-out' },
    );
    return () => a.cancel();
  }, [shape]);
  const lead = nodes[0]?.key === part.key;
  useEffect(() => {
    if (!lead || !nodes.length) return;
    const id = window.setTimeout(() => fit(ed, part.scene), 95);
    return () => window.clearTimeout(id);
  }, [ed, lead, nodes.length, part.scene]);
  const face = { part, nodes, full, select, act };
  return (
    <HTMLContainer
      id={shape.id}
      style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}
    >
      <div
        ref={ref}
        className="as-piece"
        data-assembly={part.kind}
        data-key={part.key}
        data-changed={part.source}
        data-scene={part.scene}
        data-tint={game ? tintOf(part) : undefined}
        data-step={part.step}
        data-done={part.done}
        data-full={full}
        data-mini={tiny}
      >
        <div className="as-grip">
          <span className="as-mark">⠿</span>
          <span>
            {game
              ? gameNames[part.kind]
              : part.kind === 'motion'
                ? part.scene === 'standup'
                  ? 'Team standup'
                  : 'Dungeon crawl'
                : (names[part.kind] ?? part.kind)}
          </span>
          <b>{String(part.step).padStart(2, '0')}</b>
          {part.state === 'Here' && <span className="as-here">● Here</span>}
          <fieldset
            aria-label="Shape options"
            onPointerDown={stopEventPropagation}
            onDoubleClick={stopEventPropagation}
          >
            {part.kind === 'motion' && !tiny && !full && (
              <button type="button" onClick={() => gather(ed, part.scene)}>
                Gather
              </button>
            )}
            <button
              type="button"
              data-action="focus"
              aria-label={(full ? 'Collapse ' : 'Expand ') + part.title}
              onClick={() => select(part.key)}
            >
              {full ? '↙ Back' : '↗'}
            </button>
          </fieldset>
        </div>
        <fieldset
          className="as-panel"
          aria-label={part.title}
          onPointerDown={stopEventPropagation}
          onPointerUp={stopEventPropagation}
          onDoubleClick={stopEventPropagation}
          onWheel={stopEventPropagation}
          onTouchStart={(e) => ed.markEventAsHandled(e)}
          onTouchEnd={(e) => ed.markEventAsHandled(e)}
        >
          {tiny ? (
            <button type="button" className="as-mini" onClick={() => select(part.key)}>
              {part.done ? '✓ ' : ''}
              {part.title}
              <small>
                {part.kind === 'roll'
                  ? 'd' + part.sides + ' · ' + (part.roll || 'Roll')
                  : part.kind === 'hero'
                    ? part.hp + ' / ' + part.maxHp + ' HP'
                    : [part.owner, part.state].filter(Boolean).join(' · ')}
              </small>
            </button>
          ) : game ? (
            <Game
              {...face}
              disabled={disabled}
              rollStamp={typeof shape.meta.gameRoll === 'string' ? shape.meta.gameRoll : undefined}
            />
          ) : part.kind === 'map' ? (
            <DungeonMap nodes={nodes} full={full} select={select} />
          ) : part.scene === 'crawl' ? (
            <Quest {...face} />
          ) : (
            <Team {...face} />
          )}
        </fieldset>
      </div>
    </HTMLContainer>
  );
}
