import { openResearch } from '../connections/debate-firecrawl';
import { enrichSources } from './source-strip';
import { getIndexAbove, type JsonObject } from '@tldraw/utils';
import type { TLShape } from '@tldraw/tlschema';
import { makeObject } from '../../shared/room';
import { objectToShape, shapeIdForObject } from '../../shared/tldraw-adapter';
import { findActivityStage } from './debate-desk';
import { activityEvent, hashId } from './activity-mutations';
import type { NativeActivities } from './activity-store';
import type { DebateInquiry } from './debate-capture';
import { researchDebate } from './debate-web';

// A single comparison belongs to the motion. It should never displace another
// canvas item, be regenerated on each caption, or restore a removed widget.
export async function publishDebateBrief(
  native: NativeActivities,
  room: string,
  activityId: string,
  epoch: number,
  inquiry: DebateInquiry,
  signal: AbortSignal,
  research = researchDebate,
) {
  const actor = 'room:enrichment',
    id = 'brief-' + hashId([activityId, epoch]),
    shapeId = shapeIdForObject(id);
  const { quote, query, utteranceId } = inquiry;
  const start = Date.now();
  let claimId = '',
    version = 0;
  native.commit(room, actor, { reserve: id }, (os, records) => {
    const a = os.activities.find((x) => x.id === activityId);
    const stage = findActivityStage(records, activityId);
    if (
      !a ||
      !stage ||
      !stage.parentId.startsWith('page:') ||
      stage.isLocked ||
      !a.autoResearch ||
      !a.ambient ||
      os.activeId !== activityId ||
      a.epoch !== epoch ||
      a.kind !== 'debate' ||
      records.some((x) => x.id === shapeId) ||
      a.events.some((e) => e.id === id)
    )
      return;
    const c = a.claims.find(
      (c) =>
        c.epoch === epoch && c.utteranceId === utteranceId && c.quote === quote && c.review !== 'withdrawn',
    );
    if (
      !c ||
      !a.utterances.some((u) => u.id === utteranceId && u.source === 'room-voice' && u.text.includes(quote))
    )
      return;
    const shapes = records.filter(
      (r): r is TLShape => r.typeName === 'shape' && r.parentId === stage.parentId,
    );
    const w = 1970,
      h = 600,
      x = stage.x;
    let y = stage.y + stage.props.h + 220;
    for (const s of [...shapes].sort((a, b) => a.y - b.y)) {
      const width = 'w' in s.props ? Number(s.props.w) : 300,
        height = 'h' in s.props ? Number(s.props.h) : 300;
      if (s.x < x + w && s.x + width > x && s.y < y + h && s.y + height > y) y = s.y + height + 30;
    }
    claimId = c.id;
    version = c.version;
    const object = makeObject(
      'widget',
      actor,
      { x, y },
      {
        capability: 'debate-research',
        state: { pending: true, activityId, claimId, query, phase: 'loading' },
      },
    );
    activityEvent(a, actor, 'Checking public records and independent reporting', id);
    return {
      creates: [
        objectToShape(
          { ...object, id, w, h, title: 'Research · Live comparison' },
          {
            parentId: stage.parentId,
            index: getIndexAbove(
              shapes
                .map((s) => s.index)
                .sort()
                .at(-1),
            ),
          },
        ),
      ],
    };
  });
  if (!claimId) return;
  const enabled = process.env.PRESENT_SOURCE_CLIPS === '1';
  const connection = enabled ? openResearch(signal).catch(() => undefined) : Promise.resolve(undefined);
  const discovery = connection
    .then((desk) => desk?.find(query))
    .catch(() => undefined)
    .then((hits) => hits ?? []);
  let published = false;
  try {
    let data: Awaited<ReturnType<typeof research>> | undefined;
    try {
      data = await research({ activityId, claimId, query, started: start }, signal, discovery);
    } catch {
      /* keep a visible failure on the original tile */
    }
    native.commit(room, actor, { resolve: id }, (os, records) => {
      const a = os.activities.find((x) => x.id === activityId);
      const c = a?.claims.find((x) => x.id === claimId);
      const shape = records.find((r) => r.id === shapeId);
      if (
        shape?.typeName !== 'shape' ||
        shape.type !== 'present-widget' ||
        shape.isLocked ||
        shape.props.data.capability !== 'debate-research'
      )
        return;
      const state = shape.props.data.state;
      if (
        typeof state !== 'object' ||
        !state ||
        Array.isArray(state) ||
        state.claimId !== claimId ||
        !state.pending ||
        state.query !== query
      )
        return;
      const stage = findActivityStage(records, activityId);
      if (
        signal.aborted ||
        !a ||
        !a.autoResearch ||
        !a.ambient ||
        a.epoch !== epoch ||
        os.activeId !== activityId ||
        !stage ||
        stage.parentId !== shape.parentId ||
        !c ||
        c.version !== version ||
        c.review === 'withdrawn' ||
        c.quote !== quote
      ) {
        return { deletes: [shapeId] };
      }
      if (data && !c.evidence && c.research.status === 'idle') {
        c.evidence = {
          question: c.text,
          status: 'model-assessment',
          coverage: 'cited-sources',
          model: 'gpt-6.2-sol',
          responseId: id,
          retrievedAt: data.createdAt,
          modelAssessment: { text: data.summary, citations: [] },
          sources: data.sources.map((s, i) => ({ id: String(i + 1), url: s.url, title: s.title })),
          consultedSources: [],
        };
        c.research = { version, status: 'done', elapsedMs: data.elapsedMs, error: null, token: id };
      }
      activityEvent(
        a,
        actor,
        data
          ? 'Added a comparison and ' + data.sources.length + ' sources'
          : 'Could not complete the source comparison',
      );
      published = !!data;
      const result = data
        ? { ...data, phase: 'ready' }
        : {
            activityId,
            claimId,
            query,
            pending: false,
            phase: 'error',
            error: 'No grounded comparison was available. Use Check sources on the original claim.',
          };
      return {
        updates: [
          {
            type: shape.type,
            id: shapeId,
            props: { data: { ...shape.props.data, state: result as JsonObject } },
          },
        ],
      };
    });
    if (enabled && data && published && !signal.aborted) {
      await enrichSources(native, room, id, data, epoch, await connection, signal);
    }
  } finally {
    (await connection)?.close();
  }
}
