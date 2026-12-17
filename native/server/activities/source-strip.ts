import type { TLRecord, TLShape } from '@tldraw/tlschema';
import { getIndexAbove, type JsonObject } from '@tldraw/utils';
import { makeObject } from '../../shared/room';
import { objectToShape, shapeIdForObject } from '../../shared/tldraw-adapter';
import { type DebateBrief, debateBriefSchema } from '../../shared/debate-brief';
import { openResearch, researchEvents } from '../connections/debate-firecrawl';
import { storeClip } from '../asset-routes';
import { clipSource, type Clip } from './evidence-clips';
import type { NativeActivities } from './activity-store';
import { findActivityStage } from './debate-desk';
import { hashId } from './activity-mutations';

type Desk = NonNullable<Awaited<ReturnType<typeof openResearch>>>;
const actor = 'room:enrichment';
type Ref = DebateBrief['sources'][number];
export function placeClipping(
  records: TLRecord[],
  briefShape: Extract<TLShape, { type: 'present-widget' }>,
  entry: Ref,
  offset: number,
  count: number,
) {
  const id = 'excerpt-' + hashId([briefShape.id, entry.url]);
  if (records.some((r) => r.id === shapeIdForObject(id))) return [];
  const siblings = records.filter(
    (r): r is TLShape => r.typeName === 'shape' && r.parentId === briefShape.parentId,
  );
  const n = Math.min(4, count),
    stride = 1990 / n;
  const w = stride - 20,
    h = 410,
    x = briefShape.x + stride * (offset % n);
  let y = briefShape.y + briefShape.props.h + 100 + Math.floor(offset / n) * 520;
  for (const s of [...siblings].sort((a, b) => a.y - b.y)) {
    const sw = 'w' in s.props ? Number(s.props.w) : 300,
      sh = 'h' in s.props ? Number(s.props.h) : 300;
    if (s.x < x + w && s.x + sw > x && s.y < y + h && s.y + sh > y - 56) y = s.y + sh + 80;
  }
  const idx = getIndexAbove(
    siblings
      .map((s) => s.index)
      .sort()
      .at(-1),
  );
  const o = makeObject(
    'widget',
    actor,
    { x, y },
    { capability: 'debate-source', source: entry, order: offset + 1, briefId: briefShape.id },
  );
  const sheet = objectToShape(
    {
      ...o,
      id,
      w,
      h,
      title: entry.publisher + ' · ' + (entry.kind === 'news' ? 'Reporting' : 'Primary text'),
    },
    { parentId: briefShape.parentId, index: idx },
  );
  if (
    briefShape.meta.orbit ||
    !entry.clip?.crop ||
    y !== briefShape.y + briefShape.props.h + 100 ||
    records.some((r) => r.id === shapeIdForObject(id + '-cue'))
  )
    return [sheet];
  // A native, editable ink leader points to the selected clipping. Only mark
  // the clear margin directly below the brief, never reach across other work.
  const points = [
    [5, 4],
    [14, 6],
    [23, 10],
    [32, 16],
    [38, 24],
    [41, 34],
    [42, 47],
    [40, 58],
    [30, 47],
    [40, 58],
    [53, 45],
  ];
  const pen = makeObject(
    'ink',
    actor,
    { x: x + w * 0.5 - 40, y: y - 80 },
    { points, color: entry.kind === 'primary' ? 'green' : 'blue' },
  );
  const cue = objectToShape(
    { ...pen, id: id + '-cue', title: 'Evidence mark', w: 80, h: 65 },
    { parentId: briefShape.parentId, index: getIndexAbove(idx) },
  );
  return [sheet, cue];
}

export async function enrichSources(
  native: NativeActivities,
  room: string,
  briefId: string,
  brief: DebateBrief,
  epoch: number,
  desk: Desk | undefined,
  signal: AbortSignal,
) {
  const items = brief.sources.slice(0, 6);
  const { activityId, claimId } = brief;
  // Start a small bounded fetch window. Browser capture stays serialized.
  const reads = items.map((ref) =>
    desk && !/\.pdf(?:$|[?#])/i.test(ref.url) ? desk.read(ref.url).catch(() => undefined) : undefined,
  );
  for (const [i, source] of items.entries()) {
    signal.throwIfAborted();
    const current = native.read(room);
    const a = current.activities.find((a) => a.id === activityId);
    if (!a || current.activeId !== activityId || a.epoch !== epoch || !a.autoResearch || !a.ambient) break;
    const started = Date.now();
    const summary = brief.comparisons.find((c) => c.source === i);
    const excerpt = summary?.mechanism || brief.query;
    let clip: Clip;
    try {
      clip = await clipSource({ url: source.url, title: source.title, excerpt }, signal, await reads[i]);
      if (clip.crop) clip.crop = storeClip(clip.crop, room);
    } catch {
      clip = { method: 'unavailable', snippet: '' };
    }
    signal.throwIfAborted();
    const entry = { ...source, clip };
    native.commit(room, actor, { clip: i, briefId }, (os, records) => {
      const live = os.activities.find((it) => it.id === activityId),
        c = live?.claims.find((it) => it.id === claimId);
      const stage = findActivityStage(records, activityId);
      const shape = records.find((s) => s.id === shapeIdForObject(briefId));
      if (
        !live ||
        !live.ambient ||
        !live.autoResearch ||
        live.epoch !== epoch ||
        os.activeId !== activityId ||
        !c ||
        c.review === 'withdrawn' ||
        c.research.token !== briefId ||
        !stage ||
        stage.isLocked ||
        shape?.typeName !== 'shape' ||
        shape.type !== 'present-widget' ||
        shape.isLocked ||
        shape.parentId !== stage.parentId ||
        shape.props.data.capability !== 'debate-research'
      )
        return;
      const saved = debateBriefSchema.safeParse(shape.props.data.state);
      if (
        !saved.success ||
        saved.data.claimId !== brief.claimId ||
        saved.data.createdAt !== brief.createdAt ||
        saved.data.sources[i]?.url !== source.url ||
        saved.data.sources[i].clip
      )
        return;
      const state = saved.data;
      state.sources[i] = entry;
      const creates = placeClipping(records, shape, entry, i, items.length);
      return {
        creates,
        updates: [
          {
            id: shape.id,
            type: shape.type,
            props: { data: { ...shape.props.data, state: { ...state, phase: 'ready' } as JsonObject } },
          },
        ],
      };
    });
    researchEvents.publish({
      phase: 'clip',
      method: clip.method,
      index: i,
      characters: clip.snippet.length,
      hasImage: !!clip.crop,
      start: started,
      end: Date.now(),
    });
  }
}
