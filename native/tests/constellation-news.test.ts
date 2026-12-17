import assert from 'node:assert/strict';
import test from 'node:test';
import { researchDebate, retainRelatedCoverage } from '../server/activities/debate-web';
import { debateBriefSchema, type DebateBrief } from '../shared/debate-brief';

const primary = ['https://city.gov/ordinance/1', 'https://records.example/ordinance/2'];
const news = [
  'https://daily.example/2026/07/21/two-transit-plans/?utm_source=query',
  'https://wire.example/article/9d3b26',
];
const meta = {
  activityId: 'discussion',
  claimId: 'point',
  started: 0,
  query: 'Compare two plans for later trains',
};
const layout = {
  title: 'Night trains',
  summary: 'The two pilots use different schedules.',
  sources: primary.map((_, ref) => ({
    ref,
    title: 'Proposal',
    publisher: 'City',
    date: '',
    kind: 'primary',
  })),
  comparisons: [0, 1].map((ref) => ({
    ref,
    heading: 'Schedule',
    scope: 'Weekdays',
    status: 'Proposed',
    mechanism: 'Late trains',
    tradeoff: 'Staffing',
  })),
};
const seed: DebateBrief = debateBriefSchema.parse({
  ...layout,
  ...meta,
  createdAt: 1,
  elapsedMs: 1,
  sources: layout.sources.map((s) => ({ ...s, url: primary[s.ref] })),
  comparisons: layout.comparisons.map((c) => ({ ...c, source: c.ref })),
});
const ref = (url: string) => ({ lane: 'news' as const, title: 'Transit vote', url });

test('two valid partial syntheses retain only annotated related coverage alongside the primary comparison', async (t) => {
  const previous = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'fixture';
  t.after(() => {
    if (previous === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previous;
  });
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    requests++;
    const req = JSON.parse(String(init.body));
    const build = req.text?.format?.name === 'debate_visual';
    const list = req.instructions.includes('original records')
      ? primary
      : [primary[0], primary[0] + '?utm_source=test', ...news];
    return Response.json({
      status: 'completed',
      id: 'fixture',
      output: [
        {
          type: 'web_search_call',
          status: 'completed',
          action: { sources: [{ url: 'https://uncited.example/article/123' }] },
        },
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: build
                ? JSON.stringify(layout)
                : 'See transit plans https://invented.example/article/text',
              annotations: build
                ? []
                : list.map((url, i) => ({
                    url,
                    title: 'Plans',
                    type: 'url_citation',
                    start_index: i,
                    end_index: i + 1,
                  })),
            },
          ],
        },
      ],
    });
  });
  const result = await researchDebate(
    meta,
    new AbortController().signal,
    Promise.resolve([
      { url: 'https://discovery.example/article/uncited', title: 'Other reporting', description: 'Unbound' },
    ]),
  );
  assert.equal(requests, 4);
  assert.deepEqual(
    result.sources.map((s) => s.url),
    [...primary, ...news],
  );
  assert.deepEqual(result.comparisons, seed.comparisons);
  assert.equal(result.summary, seed.summary);
  for (const s of result.sources.slice(2)) {
    assert.equal(s.kind, 'news');
    assert.match(s.title, /Related coverage · Unreviewed/);
    assert.equal(s.date, '');
  }
  debateBriefSchema.parse(result);
});

test('skip non-article, duplicate, primary-domain, unsafe, opinion and unannotated leads', () => {
  const weak = [
    'https://news.city.gov/article/1',
    'https://other.gov/article/2',
    'https://records.example/article/2',
    'https://daily.example/',
    'https://paper.example/opinion/article/2',
    'https://paper.example/press-release/article/42',
    'https://publisher.example/news',
    'http://weak.example/article/13',
    'https://127.0.0.1/article/123',
    'https://user:secret@weak.example/article/story',
    'not a URL',
  ].map(ref);
  const extra = { ...ref('https://agency.example/item/2'), lane: 'primary' as const };
  assert.equal(retainRelatedCoverage(seed, [...weak, extra, ref('https://agency.example/article/2')]), seed);
  const one = retainRelatedCoverage(seed, [
    ref(news[0]),
    ref(news[0] + '#x'),
    ref('https://www.daily.example/article/alias'),
  ]);
  assert.equal(one.sources.length, 3);
  assert.equal(one.sources[2].url, news[0]);
});

test('rank direct articles above loose slugs, preserve completed coverage and respect the source cap', () => {
  const complete = retainRelatedCoverage(seed, [
    ref('https://weak.example/three-or-four-words'),
    ...news.map(ref),
  ]);
  assert.deepEqual(
    complete.sources.slice(2).map((s) => s.url),
    news,
  );
  const extra = ref('https://third.example/article/123');
  assert.equal(retainRelatedCoverage(complete, [extra]), complete);
  const full = {
    ...seed,
    sources: Array.from({ length: 6 }, (_, i) => ({ ...seed.sources[0], url: 'https://city.gov/p/' + i })),
  };
  assert.equal(retainRelatedCoverage(full, [extra]), full);
  assert.equal(
    retainRelatedCoverage({ ...full, sources: full.sources.slice(0, 5) }, news.map(ref)).sources.length,
    6,
  );
});
