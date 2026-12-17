import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DebateResearch } from '../src/widgets/debate-research';
import type { DebateBrief } from '../shared/debate-brief';

const show = (state: unknown) => renderToStaticMarkup(createElement(DebateResearch, { state }));
const sample: DebateBrief = {
  title: 'One route or two?',
  summary: 'The measures use different ways of scheduling trams.',
  sources: [
    {
      kind: 'primary',
      title: 'Service frequency rules',
      publisher: 'Transit authority',
      date: '2026-12-11',
      url: 'https://example.org/plan',
    },
    {
      kind: 'primary',
      title: 'Tram frequency proposal',
      publisher: 'City',
      date: '2026-12-10',
      url: 'https://example.org/trams',
    },
    {
      kind: 'news',
      title: 'New proposal could shorten waits',
      publisher: 'Town paper',
      date: '2026-12-11',
      url: 'https://example.com/article',
    },
  ],
  comparisons: [
    {
      heading: 'Local timetable',
      status: 'Adopted',
      scope: 'Local services',
      mechanism: 'More frequent trams',
      tradeoff: 'Extra staff',
      source: 0,
    },
    {
      heading: 'Regional timetable',
      status: 'Draft',
      scope: 'Intercity traffic',
      mechanism: 'Add a late tram',
      tradeoff: 'Runs fewer hours',
      source: 1,
    },
  ],
  query: 'Compare local and regional tram schedules',
  createdAt: Date.now(),
  elapsedMs: 4267,
  activityId: 'debate-open',
  claimId: 'claim-open',
};

test('the live explainer compares independent policies and exposes original text and news links', () => {
  const html = show(sample);
  assert.match(html, /data-phase="ready"/);
  assert.match(html, /data-comparisons="2"/);
  assert.match(html, /data-sources="3"/);
  assert.equal((html.match(/rel="noopener noreferrer"/g) || []).length, 5);
  assert.match(html, /Original 01/);
  assert.match(html, /Original 02/);
  assert.match(html, /News/);
  assert.match(html, /Draft/);
  assert.match(html, /How it works/);
  assert.match(html, /Extra staff/);
  assert.match(html, /4\.3 s/);
  assert.match(html, /Read in full/);
});
test('pending and unavailable states do not pretend success or trust generated markup', () => {
  const html = show({ pending: true, query: '<img src=x>' });
  assert.match(html, /data-phase="loading"/);
  assert.doesNotMatch(html, /<img/);
  assert.match(show({ pending: true, error: 'Could not verify sources.' }), /data-phase="error"/);
  assert.match(show(null), /data-phase="error"/);
  const risky = show({
    ...sample,
    sources: [{ ...sample.sources[0], url: 'javascript:alert(1)' }, ...sample.sources.slice(1)],
  });
  assert.doesNotMatch(risky, /javascript:/i);
  const text = show({ ...sample, title: '<script>alert(1)<\/script>' });
  assert.doesNotMatch(text, /<script>/);
});
