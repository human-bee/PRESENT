import { audienceSupport } from '../activities/debate-audience';
import { useMemo, useLayoutEffect, useRef, useEffect, type ReactNode } from 'react';
import { TLDOCUMENT_ID, useEditor, useValue, stopEventPropagation, type Editor } from 'tldraw';
import { type Activity, readRoomOS } from '../../shared/activity';
import { type PresentWidgetShape as Widget } from '../../shared/tldraw-schema';
import { slot, family, freshFamily, layout } from '../../shared/constellation';
import { debateBriefSchema } from '../../shared/debate-brief';
import { useDebateAudience } from '../activities/use-debate-audience';
import { Controls } from './Controls';
import { Details } from './Details';
import type { FaceProps, Kind } from './types';
import './orbit.css';

function widgets(ed: Editor) {
  return ed.getCurrentPageShapes().filter((s): s is Widget => s.type === 'present-widget');
}
function organize(ed: Editor, a: Activity, intent: Parameters<typeof layout>[3], initial = false) {
  const page = ed.getCurrentPageShapes();
  const stage = widgets(ed).find(
    (s) => s.props.data.capability === 'activity-stage' && s.props.data.activityId === a.id,
  );
  if (!stage || ed.getIsReadonly() || ed.isShapeOrAncestorLocked(stage.id)) return;
  const plan = layout(page, stage, a, initial ? { activate: freshFamily(page, stage, a) } : intent);
  ed.markHistoryStoppingPoint(initial ? 'Arrange debate shapes' : 'Focus debate shapes');
  ed.run(() => {
    if (plan.creates.length) ed.createShapes(plan.creates);
    if (plan.updates.length) ed.updateShapes(plan.updates);
    ed.selectNone();
  });
  frameFamily(ed, a.id);
}
// Remember a local camera only after this person opts into this arrangement.
// Any manual pan or zoom releases follow. Never steer a different participant.
const following = new WeakMap<Editor, { activity: string; x: number; y: number; z: number }>();
function frameFamily(ed: Editor, id: string) {
  const bounds = widgets(ed)
    .filter((s) => slot(s)?.a === id)
    .map((s) => ed.getShapePageBounds(s.id))
    .filter((s) => !!s);
  if (!bounds.length) return;
  const x = Math.min(...bounds.map((b) => b.x)),
    y = Math.min(...bounds.map((b) => b.y));
  const w = Math.max(1900, ...bounds.map((b) => b.x + b.w - x)),
    h = Math.max(700, ...bounds.map((b) => b.y + b.h - y));
  const vp = ed.getViewportScreenBounds();
  const z = Math.max(0.12, Math.min(1, (vp.w - 170) / w, (vp.h - 333) / h));
  const camera = { x: (vp.w * 0.5) / z - x - w / 2, y: (vp.h * 0.5 - 33) / z - y - h / 2, z };
  following.set(ed, { activity: id, ...camera });
  ed.setCamera(camera, {
    animation: { duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 280 },
  });
}
export function LaunchConstellation({ activity }: { activity: Activity }) {
  const ed = useEditor();
  const enabled = useValue(
    'is assembled',
    () => widgets(ed).some((s) => family(s)?.activity === activity.id),
    [ed, activity.id],
  );
  return (
    <button
      type="button"
      className="orbit-launch"
      onClick={() => organize(ed, activity, { focus: '' }, !enabled)}
    >
      {enabled ? 'Back to shapes' : 'Constellation'}
    </button>
  );
}
type Props = Pick<FaceProps, 'patch' | 'object' | 'participantId'> & {
  shape: Widget;
  tile: NonNullable<ReturnType<typeof slot>>;
  children: ReactNode;
};
const roomCache = new WeakMap<object, ReturnType<typeof readRoomOS>>();
function liveRoom(ed: Editor) {
  const doc = ed.store.get(TLDOCUMENT_ID);
  if (!doc) return;
  if (!roomCache.has(doc)) roomCache.set(doc, readRoomOS([doc]));
  return roomCache.get(doc);
}
export function Orbit(p: Props) {
  const ed = useEditor();
  const a = useValue('debate piece', () => liveRoom(ed)?.activities.find((a) => a.id === p.tile.a), [
    ed,
    p.tile.a,
  ]);
  return a ? <Linked {...p} activity={a} /> : <div className="orbit-missing">Debate unavailable</div>;
}
function Linked({
  shape,
  tile,
  activity: a,
  object,
  participantId,
  patch,
  children,
}: Props & { activity: Activity }) {
  const ed = useEditor();
  const { kind, key, mode } = tile;
  const ballot = useDebateAudience(a)?.result;
  const audience = kind === 'poll' && ballot?.shapeId !== shape.id ? undefined : ballot;
  const count = useValue(
    'linked piece count',
    () => (kind === 'stage' ? widgets(ed).filter((s) => slot(s)?.a === a.id).length : 0),
    [ed, a.id, kind],
  );
  useEffect(() => {
    if (kind !== 'stage' || count === 0) return;
    const timeout = setTimeout(() => {
      const prev = following.get(ed),
        cur = ed.getCamera();
      if (!prev || prev.activity !== a.id) return;
      if (Math.abs(cur.x - prev.x) > 1 || Math.abs(cur.y - prev.y) > 1 || Math.abs(cur.z - prev.z) > 0.002) {
        following.delete(ed);
        return;
      }
      frameFamily(ed, a.id);
    }, 340);
    return () => clearTimeout(timeout);
  }, [ed, a.id, kind, count]);
  const stage = useValue('family root', () => widgets(ed).find((s) => family(s)?.activity === a.id), [
    ed,
    a.id,
  ]);
  const record = useValue(
    'live brief',
    () =>
      widgets(ed).find((s) => s.props.data.capability === 'debate-research' && slot(s)?.a === a.id)?.props
        .data.state,
    [ed, a.id],
  );
  const brief = useMemo(() => debateBriefSchema.safeParse(record).data, [record]);
  const f = stage && family(stage);
  const claims = a.claims.filter((c) => c.epoch === a.epoch),
    questions = (a.questions ?? []).filter((q) => q.epoch === a.epoch);
  const claim = claims.find((c) => c.id === key),
    question = questions.find((q) => q.id === key);
  const source = brief?.sources.find((s) => s.url === key);
  const side = a.sides.findIndex((s) => s.id === claim?.sideId);
  const index =
    kind === 'source'
      ? (brief?.sources.findIndex((t) => t.url === key) ?? -1) + 1
      : kind === 'claim'
        ? claims.findIndex((c) => c.id === key) + 1
        : questions.findIndex((q) => q.id === key) + 1;
  const score = audienceSupport(a, claim?.sideId, audience);
  const face = useRef<HTMLDivElement>(null);
  const previous = useRef(tile);
  useLayoutEffect(() => {
    const from = previous.current.box,
      b = tile.box;
    previous.current = tile;
    if (!face.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dx = from.x - b.x,
      dy = from.y - b.y;
    if (!dx && !dy && from.w === b.w && from.h === b.h) return;
    // Interpolate presentation only. The editor always sees final geometry.
    const animation = face.current.animate(
      [
        {
          transformOrigin: 'top left',
          transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + from.w / b.w + ',' + from.h / b.h + ')',
          opacity: 0.69,
        },
        { transformOrigin: 'top left', transform: 'none', opacity: 1 },
      ],
      { duration: 245, easing: 'cubic-bezier(.22,.72,.22,1)' },
    );
    return () => animation.cancel();
  }, [tile]);
  const open = (k: Kind, ref?: string) => {
    const s = widgets(ed).find((s) => {
      const part = slot(s);
      return (
        part?.a === a.id &&
        part.kind === k &&
        (!ref || part.key === ref) &&
        (k !== 'poll' || s.id === ballot?.shapeId)
      );
    });
    if (s) organize(ed, a, { focus: f?.focus === s.id ? '' : s.id });
  };
  const props: FaceProps = {
    kind,
    mode,
    w: object.w,
    h: object.h - 38,
    activity: a,
    object,
    participantId,
    patch,
    audience,
    brief,
    claim,
    question,
    source,
    score,
    index,
    open,
  };
  const expanded = mode === 'full';
  const label = {
    stage: 'Motion',
    claim: a.sides[side]?.name ?? 'Open point',
    question: 'Question',
    timer: 'Clock',
    poll: audience?.simulated ? 'Simulated audience' : 'Audience',
    diagram: 'Visual comparison',
    source: source?.kind === 'news' ? 'Reporting' : 'Primary text',
  }[kind];
  const disabled =
    ed.getIsReadonly() ||
    ed.isShapeOrAncestorLocked(shape.id) ||
    !stage ||
    ed.isShapeOrAncestorLocked(stage.id);
  function mapChoice(i: number, value: string) {
    if (!stage || !audience || !f || disabled) return;
    const options = [f.options[0] ?? '', f.options[1] ?? ''];
    if (value && options[1 - i] === value) options[1 - i] = options[i] ?? '';
    options[i] = value;
    ed.markHistoryStoppingPoint('Match poll to sides');
    ed.updateShape({
      id: stage.id,
      type: stage.type,
      meta: { ...stage.meta, family: { ...f, options, ballot: audience.shapeId } },
    });
  }
  return (
    <div
      ref={face}
      data-orbit={kind}
      data-mode={mode}
      data-key={key}
      data-stance={side}
      className="orbit-tile"
    >
      <div className="orbit-top" title="Drag this shape">
        <span className="orbit-grip" aria-hidden="true">
          ⠿
        </span>
        <span className="orbit-name">
          {label}
          {index > 0 ? '  ' + String(index).padStart(2, '0') : ''}
        </span>
        {kind === 'claim' && claim?.insight && object.w > 485 && (
          <span className="orbit-context">{claim.insight.reasoning}</span>
        )}
        {kind === 'stage' && <span className="orbit-state">{a.ambient ? 'Following live' : 'Manual'}</span>}
        <fieldset
          className="orbit-actions"
          aria-label="Shape controls"
          onPointerDown={stopEventPropagation}
          onDoubleClick={stopEventPropagation}
        >
          {kind === 'stage' && (
            <button
              type="button"
              disabled={disabled}
              data-action="gather"
              onClick={() => organize(ed, a, { reset: true, focus: '' })}
              title="Arrange all shapes again"
            >
              Gather
            </button>
          )}
          {kind === 'timer' && !expanded && !f?.focus && (
            <button
              type="button"
              disabled={disabled}
              data-action="mini"
              aria-label="Toggle compact clock"
              onClick={() => organize(ed, a, { toggle: shape.id })}
            >
              {mode === 'mini' ? '＋' : '−'}
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            data-action="expand"
            aria-label={(expanded ? 'Collapse ' : 'Expand ') + kind}
            aria-expanded={expanded}
            onClick={() => open(kind, key)}
          >
            {expanded ? '↙ Back' : '↗'}
          </button>
        </fieldset>
      </div>
      <fieldset
        className="orbit-content"
        aria-label={label}
        onPointerDown={stopEventPropagation}
        onPointerUp={stopEventPropagation}
        onDoubleClick={stopEventPropagation}
        onWheel={stopEventPropagation}
        onTouchStart={(e) => ed.markEventAsHandled(e)}
        onTouchEnd={(e) => ed.markEventAsHandled(e)}
      >
        {kind === 'timer' || kind === 'stage' || kind === 'poll' ? (
          <Controls {...props}>
            <div className="orbit-expanded">
              {expanded && kind === 'poll' && audience && (
                <div className="orbit-mapping">
                  Audience support by side{' '}
                  {a.sides.slice(0, 2).map((s, i) => (
                    <label key={s.id}>
                      {s.name}{' '}
                      <select
                        disabled={disabled}
                        value={f?.options[i] ?? ''}
                        onChange={(e) => mapChoice(i, e.target.value)}
                      >
                        <option value="">Unlinked</option>
                        {audience.options.map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              )}
              <div className="orbit-original">{children}</div>
            </div>
          </Controls>
        ) : kind === 'diagram' && !brief ? (
          <div className="orbit-loading">
            {record && typeof record === 'object' && !Array.isArray(record) && record.error
              ? 'Research unavailable'
              : 'Checking sources…'}
            <p>
              {record && typeof record === 'object' && !Array.isArray(record) && String(record.query ?? '')}
            </p>
          </div>
        ) : (
          <Details {...props} />
        )}
      </fieldset>
    </div>
  );
}
