import { deadlineScale, datedBriefSummary } from '../shared/debate-brief';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { RoomStore } from '../server/room-store';
import { ActivityEngine } from '../server/activities/engine';
import { voiceModels } from '../shared/agent-models';
import { bindLayout } from '../server/activities/debate-web';
const sources = [0, 1, 2, 3].map((i) => ({
  title: 'Public source ' + i,
  ref: i,
  kind: (i < 2 ? 'primary' : 'news') as 'primary' | 'news',
  publisher: 'Paper ' + i,
  date: '2026',
}));
const comparisons = [0, 1].map((i) => ({
  heading: 'Region ' + i,
  status: 'Proposed',
  scope: 'Night routes',
  mechanism: 'Pilot',
  tradeoff: 'Reduced service elsewhere',
  ref: i,
}));
const layout = { title: 'Two bus plans', summary: 'Different ways to run late buses', sources, comparisons };
test('the visual cannot introduce model-authored URLs, unlisted references or reclassify reporting', () => {
  const pool = sources.map((s) => ({
    url: 'https://example.org/doc/' + s.ref,
    title: s.title,
    lane: s.kind,
  }));
  const meta = { claimId: 'id', activityId: 'a', started: Date.now(), query: 'late buses' };
  assert.throws(() => bindLayout({ ...layout, comparisons: [{ ...comparisons[0], ref: 8 }] }, pool, meta));
  assert.throws(() => bindLayout({ ...layout, sources: [{ ...sources[0], kind: 'news' }] }, pool, meta));
  assert.equal(bindLayout(layout, pool, meta).sources[0].url, pool[0].url);
});
for (const stale of [false, true])
  test(
    'voice extraction triggers one native visual and guards stale research, stale = ' + stale,
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'present-brief-')),
        store = new RoomStore({ directory: dir, debounceMs: 30000 }),
        engine = new ActivityEngine(store);
      const old = [process.env.OPENAI_API_KEY, process.env.PRESENT_DEBATE_MODEL];
      process.env.OPENAI_API_KEY = 'fixture';
      process.env.PRESENT_DEBATE_MODEL = voiceModels.toolModel;
      t.after(async () => {
        engine.close();
        await engine.settled();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        ['OPENAI_API_KEY', 'PRESENT_DEBATE_MODEL'].forEach((k, i) => {
          if (old[i]) process.env[k] = old[i];
          else delete process.env[k];
        });
      });
      const roomId = '10'.repeat(16),
        actor = 'studio',
        topic = 'Should the bus run later?';
      const { activityId } = engine.launch({ roomId, actor, kind: 'debate', topic, requestId: randomUUID() });
      const configure = (ambient: boolean) =>
        engine.act({
          roomId,
          actor,
          activityId,
          requestId: randomUUID(),
          command: { type: 'configure', ambient, autoResearch: ambient, topic },
        });
      configure(true);
      let searches = 0;
      t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const req = JSON.parse(String(init?.body)),
          name = req.text?.format?.name,
          primary = req.instructions.includes('original records');
        let data: unknown;
        const events = [];
        if (name === 'debate_arguments') {
          const { latest } = JSON.parse(req.input);
          data = {
            arguments: [{ text: latest, quote: latest, side: 1 }],
            researchQuery: 'Late routes in two cities',
          };
        } else if (name === 'debate_visual') {
          data = layout;
          if (stale) configure(false);
        } else {
          searches++;
          events.push({ type: 'web_search_call', status: 'completed' });
        }
        const annotations = data
          ? []
          : [0, 1].map((i) => ({
              type: 'url_citation',
              title: 'Evidence ' + i,
              url: 'https://example.org/doc/' + (i + (primary ? 0 : 2)),
              start_index: i,
              end_index: i + 1,
            }));
        return Response.json({
          status: 'completed',
          model: 'fixture',
          id: randomUUID(),
          output: [
            ...events,
            {
              type: 'message',
              content: [
                { type: 'output_text', text: data ? JSON.stringify(data) : 'Some evidence.', annotations },
              ],
            },
          ],
        });
      });
      for (const text of ['Later trains help workers.', 'More routes reach hospitals.'])
        engine.ingestVoice(
          roomId,
          'fixture',
          { id: randomUUID(), role: 'user', text },
          { actor, name: 'Studio', capture: 'shared' },
        );
      await engine.settled();
      const briefs = store
        .getCanvasRecords(roomId)
        .flatMap((s) =>
          s.typeName === 'shape' &&
          s.type === 'present-widget' &&
          s.props.data.capability === 'debate-research'
            ? [s.props.data.state]
            : [],
        );
      assert.equal(searches, 2);
      assert.equal(briefs.length, stale ? 0 : 1);
      if (!stale) {
        const b = briefs[0] as Record<string, unknown>;
        assert.equal(b.phase, 'ready');
        assert.equal(engine.read(roomId).activities[0].claims[0].evidence?.sources.length, 4);
        assert.equal(engine.read(roomId).activities[0].claims.length, 2);
      }
    },
  );
test('future dates take precedence over conflicting present-tense summary copy', () => {
  const row = { ...comparisons[0], source: 0 };
  for (const status of ['Starts 2030-01-01', 'Amendment starts Jan. 1, 2030']) {
    const summary = datedBriefSummary({
      comparisons: [{ ...row, status }],
      summary: 'This rule applies now',
      createdAt: Date.UTC(2029, 11, 31),
    });
    assert.ok(summary.includes(status));
  }
  assert.equal(
    datedBriefSummary({
      comparisons: [{ ...row, status: 'Starts 2030-01-01' }],
      summary: 'Current',
      createdAt: Date.UTC(2030, 0, 1),
    }),
    'Current',
  );
});

test('elapsed windows share one scale but ambiguous, uncited or business dates do not', () => {
  const b = bindLayout(
    layout,
    sources.map((s) => ({ title: s.title, url: 'https://example.org/doc/' + s.ref, lane: s.kind })),
    { query: 'transit', claimId: 'a', activityId: 'e', started: 0 },
  );
  b.comparisons[0].mechanism = 'File within 48h of discovery';
  b.comparisons[1].mechanism = 'Report within 8 days of determination.';
  assert.deepEqual(deadlineScale(b), [
    { label: '48 hours', percent: 25 },
    { label: '8 days', percent: 100 },
  ]);
  for (const mechanism of [
    'Within 2 business days',
    'Within 24 hours or within 4 hours',
    'Within 24 to 36 hours',
    'Within 3.5 days',
  ]) {
    b.comparisons[1].mechanism = mechanism;
    assert.equal(deadlineScale(b), null);
  }
  b.comparisons[1].mechanism = 'Within 2 days';
  b.comparisons[1].source = 3;
  assert.equal(deadlineScale(b), null);
});
