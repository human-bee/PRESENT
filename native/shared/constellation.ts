import type { TLRecord, TLShapePartial } from '@tldraw/tlschema';
import { getIndexAbove, type JsonObject } from '@tldraw/utils';
import type { Activity } from './activity';
import type { PresentWidgetShape as Widget } from './tldraw-schema';
import { objectToShape, shapeIdForObject } from './tldraw-adapter';
import { makeObject } from './room';
import { isPollState } from './poll';

export type Piece = 'stage' | 'claim' | 'question' | 'timer' | 'poll' | 'source' | 'diagram';
type Mode = 'normal' | 'full' | 'mini';
type Box = { x: number; y: number; w: number; h: number };
export type Family = {
  activity: string;
  epoch: number;
  x: number;
  y: number;
  timer: string;
  focus: string;
  ballot: string;
  options: string[];
};
type Slot = {
  a: string;
  kind: Piece;
  key: string;
  mode: Mode;
  box: Box;
  home: Box;
  manual: boolean;
  small: boolean;
};
const rect = (s: Widget) => ({ x: s.x, y: s.y, w: s.props.w, h: s.props.h });
const valid = (b?: Box) =>
  !!b && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 80 && b.h >= 60 && b.w <= 4000 && b.h <= 4000;
const eq = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) < 0.01 &&
  Math.abs(a.y - b.y) < 0.01 &&
  Math.abs(a.w - b.w) < 0.01 &&
  Math.abs(a.h - b.h) < 0.01;
const isWidget = (r: TLRecord): r is Widget => r.typeName === 'shape' && r.type === 'present-widget';
const obj = (raw: unknown) =>
  raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as JsonObject) : {};
export function slot(s: Widget) {
  const t = s.meta.orbit as Slot | undefined;
  if (
    t &&
    typeof t.a === 'string' &&
    typeof t.key === 'string' &&
    ['stage', 'timer', 'poll', 'question', 'claim', 'diagram', 'source'].includes(t.kind) &&
    ['normal', 'full', 'mini'].includes(t.mode) &&
    valid(t.box) &&
    valid(t.home)
  )
    return t;
}
export function family(s: Widget) {
  const f = s.meta.family as Family | undefined;
  if (
    f &&
    s.props.data.capability === 'activity-stage' &&
    s.props.data.activityId === f.activity &&
    typeof f.timer === 'string' &&
    Number.isFinite(f.x) &&
    Number.isFinite(f.y) &&
    typeof f.focus === 'string' &&
    Array.isArray(f.options) &&
    f.options.every((v) => typeof v === 'string')
  )
    return f;
}
export function freshFamily(items: TLRecord[], stage: Widget, a: Activity): Family {
  const peers = items
    .filter(isWidget)
    .filter((w) => w.parentId === stage.parentId && !w.isLocked && !slot(w));
  const timer = peers.filter((w) => w.props.kind === 'timer');
  const link = obj(stage.meta.debateAudience);
  const poll = peers.find((s) => s.id === link.poll && link.epoch === a.epoch);
  const state = poll?.props.data.state;
  return {
    activity: a.id,
    epoch: a.epoch,
    x: stage.x,
    y: stage.y,
    timer: timer.length === 1 ? timer[0].id : '',
    focus: '',
    ballot: poll?.id ?? '',
    options: isPollState(state) ? state.options.slice(0, 2) : [],
  };
}

type Node = { s: Widget; kind: Piece; key: string; right: boolean; order: number };
type Intent = { focus?: string; toggle?: string; reset?: boolean; activate?: Family };
export type Plan = { creates: Widget[]; updates: TLShapePartial<Widget>[] };
export function layout(items: TLRecord[], stage: Widget, a: Activity, intent: Intent = {}): Plan {
  const plan: Plan = { creates: [], updates: [] };
  const old = intent.activate ?? family(stage);
  if (
    !old ||
    stage.isLocked ||
    a.id !== old.activity ||
    a.kind !== 'debate' ||
    !stage.parentId.startsWith('page:')
  )
    return plan;
  const f = { ...old, epoch: a.epoch, focus: intent.focus ?? old.focus };
  const peers = items.filter(isWidget).filter((w) => w.parentId === stage.parentId);
  const link = obj(stage.meta.debateAudience);
  const poll = peers.find(
    (s) => s.id === link.poll && link.epoch === a.epoch && isPollState(s.props.data.state),
  );
  if ((poll?.id ?? '') !== f.ballot) {
    f.ballot = poll?.id ?? '';
    f.options = [];
  }
  const nodes: Node[] = [];
  const add = (s: Widget | undefined, kind: Piece, key = '', order = 0, right = false) => {
    if (s && !s.isLocked && (!slot(s) || slot(s)?.a === a.id)) nodes.push({ s, kind, key, order, right });
  };
  add(stage, 'stage');
  add(
    peers.find((s) => s.id === f.timer && s.props.kind === 'timer'),
    'timer',
  );
  add(poll, 'poll');
  const claims = a.claims.filter((c) => c.epoch === a.epoch);
  const questions = (a.questions ?? []).filter((q) => q.epoch === a.epoch);
  let idx = items
    .flatMap((s) => (s.typeName === 'shape' && s.parentId === stage.parentId ? [s.index] : []))
    .sort()
    .at(-1);
  // Logical data lives in RoomOS. A piece holds a reference, never a second copy of the transcript.
  const make = (kind: 'question' | 'claim', ref: { id: string; text: string }, i: number, right = false) => {
    const id = 'tile-' + ref.id.slice(0, 95);
    const current = peers.find((s) => s.id === shapeIdForObject(id));
    if (current) {
      if (current.props.data.activityId === a.id && current.props.data.ref === ref.id)
        add(current, kind, ref.id, i, right);
      return;
    }
    if (items.some((r) => r.id === shapeIdForObject(id))) return;
    // Suppress resurrection when the user explicitly removes a piece.
    if (
      !intent.activate &&
      !intent.reset &&
      Array.isArray(stage.meta.emitted) &&
      stage.meta.emitted.includes(ref.id)
    )
      return;
    const o = makeObject('widget', 'room:enrichment', stage, {
      capability: 'activity-piece',
      activityId: a.id,
      ref: ref.id,
      piece: kind,
    });
    idx = getIndexAbove(idx);
    const s = objectToShape(
      { ...o, id, title: ref.text.slice(0, 175) },
      { index: idx, parentId: stage.parentId },
    ) as Widget;
    plan.creates.push(s);
    add(s, kind, ref.id, i, right);
  };
  claims.forEach((c, i) => {
    make('claim', c, i, c.sideId === a.sides[1]?.id);
  });
  questions.forEach((q, i) => {
    make('question', q, i);
  });
  const brief = peers.find((s) => {
    const b = obj(s.props.data.state);
    return (
      s.props.data.capability === 'debate-research' &&
      b.activityId === a.id &&
      claims.some((c) => c.id === b.claimId)
    );
  });
  if (brief) {
    add(brief, 'diagram');
    for (const s of peers)
      if (s.props.data.capability === 'debate-source' && s.props.data.briefId === brief.id) {
        add(s, 'source', String(obj(s.props.data.source).url), Number(s.props.data.order) - 1);
      }
  }
  if (!nodes.some((n) => n.s.id === f.focus)) f.focus = '';
  const focus = !!f.focus;
  const by = (k: Piece) => nodes.filter((n) => n.kind === k).sort((x, y) => y.order - x.order);
  const qs = by('question'),
    cs = by('claim'),
    sources = by('source').reverse();
  type Destination = Box & { mode: Mode };
  const targets = new Map<string, Destination>();
  const small = (n: Node) => !!slot(n.s)?.small !== (intent.toggle === n.s.id);
  const place = (n: Node | undefined, x: number, y: number, w: number, h: number, mode: Mode = 'normal') => {
    if (!n) return;
    targets.set(n.s.id, { x: f.x + x, y: f.y + y, w, h, mode });
  };
  const top = by('stage')[0],
    clock = by('timer')[0],
    vote = by('poll')[0];
  place(top, 0, 0, clock ? 1070 : 1340, 136);
  place(clock, 1090, 0, 250, clock && small(clock) ? 94 : 136, clock && small(clock) ? 'mini' : 'normal');
  place(vote, 1360, 0, 540, 136);
  let cy = 156;
  if (qs.length) {
    place(qs[0], 0, cy, qs.length > 1 ? 862 : 1210, 122);
    if (qs[1]) place(qs[1], 880, cy, 330, 122, 'mini');
    cy += 140;
    qs.slice(2).forEach((q, i) => {
      place(q, 0, 1180 + i * 100, 1210, 86, 'mini');
    });
  }
  for (const right of [false, true]) {
    let y = cy;
    cs.filter((c) => c.right === right).forEach((c, i) => {
      const mini = small(c) || i > 1;
      const h = mini ? 105 : 178;
      place(c, right ? 614 : 0, y, 596, h, mini ? 'mini' : 'normal');
      y += h + 14;
    });
  }
  place(by('diagram')[0], 1230, 156, 670, 338);
  sources.forEach((s, i) => {
    place(s, 1230 + (i % 2) * 344, 512 + Math.floor(i / 2) * 259, 326, 243);
  });
  // In focus the other pieces become a live, linked index. No temporary copies or overlays.
  if (focus) {
    const pick = nodes.find((n) => n.s.id === f.focus)!;
    const topRow = [top, clock, vote].filter((n) => n && n !== pick);
    let pos = 0;
    topRow.forEach((n, i) => {
      const width =
        i === topRow.length - 1 ? 1900 - pos : n.kind === 'timer' ? 250 : topRow.length === 2 ? 1190 : 1070;
      place(n, pos, 0, width, n.kind === 'timer' ? 94 : 126, n.kind === 'timer' ? 'mini' : 'normal');
      pos += width + 20;
    });
    place(pick, 0, 146, 1050, 814, 'full');
    const rest = [...qs, ...cs, ...by('diagram'), ...sources].filter((n) => n !== pick);
    rest.forEach((n, i) => {
      place(n, 1070 + 420 * (i % 2), 146 + 116 * Math.floor(i / 2), 410, 104, 'mini');
    });
  }
  const blocked: Box[] = [];
  const emitted = [...claims, ...questions].map((c) => c.id);
  const pending = nodes.map((n) => {
    const prev = slot(n.s),
      now = rect(n.s),
      dest = targets.get(n.s.id)!;
    const changed = prev && !eq(prev.box, now);
    const manual = !intent.reset && !!(prev?.manual || changed);
    const home = changed ? now : (prev?.home ?? now);
    const anchored = manual && !focus;
    const { mode, ...coords } = dest;
    const box = anchored ? home : coords;
    if (anchored) blocked.push(box);
    return { n, prev, now, box, home, manual, mode, anchored };
  });
  const occupied: Box[] = [...blocked];
  for (const { n, prev, now, box, home, manual, mode, anchored } of pending) {
    if (!anchored) {
      for (const b of occupied.slice().sort((a, b) => a.y - b.y))
        if (b.x < box.x + box.w && b.x + b.w > box.x && b.y < box.y + box.h && b.y + b.h > box.y)
          box.y = b.y + b.h + 12;
      occupied.push(box);
    }
    const s = n.s;
    const orbit: Slot = {
      a: a.id,
      kind: n.kind,
      key: n.key,
      mode,
      box,
      home: manual ? home : box,
      manual,
      small: small(n),
    };
    const meta: JsonObject = { orbit };
    if (s.id === stage.id) {
      meta.family = f;
      meta.emitted = emitted;
    }
    if (
      eq(now, box) &&
      JSON.stringify(prev) === JSON.stringify(orbit) &&
      (!meta.family ||
        (JSON.stringify(s.meta.family) === JSON.stringify(f) &&
          JSON.stringify(s.meta.emitted) === JSON.stringify(emitted)))
    )
      continue;
    const update = { id: s.id, type: s.type, x: box.x, y: box.y, props: { w: box.w, h: box.h }, meta };
    if (plan.creates.includes(s)) {
      s.x = box.x;
      s.y = box.y;
      Object.assign(s.props, update.props);
      Object.assign(s.meta, meta);
    } else plan.updates.push(update);
  }
  return plan;
}
