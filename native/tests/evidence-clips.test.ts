import assert from 'node:assert/strict';
import test from 'node:test';
import { clipPassage, clipSource, publicClipURL, markdownPassage, stripMargins } from '../server/activities/evidence-clips';

test('source extraction quotes an actual short passage, excludes challenges and never quotes its own hint', () => {
  const lines = [
    'Please enable Javascript to view our news on high-speed rail.',
    'The metropolitan transit board is convening next week.',
    'Fares will rise by 12 percent following public hearings. The express trains will keep running throughout the month.',
  ];
  const phrase = clipPassage(lines, 'Rail fares rose by 12% in an imaginary scenario.');
  assert.equal(phrase, 'Fares will rise by 12 percent following public hearings.');
  assert.equal(clipPassage(lines, 'Snow runoff and tides'), '');
  const long =
    'The early morning publication described all the extensive preparation that went into the new plans for improved mobility and detailed a unique timetable for each town with night service.';
  const short = clipPassage([long], 'timetable');
  assert.ok(short.includes('timetable') && long.includes(short) && short.split(' ').length <= 20);
});
test('non-public address forms and source credentials are refused', async () => {
  for (const invalid of [
    'file:///private/tmp/notes',
    'https://localhost',
    'https://server.local/a',
    'https://100.100.100.100/',
    'https://[::1]/',
    'https://0177.0.0.1',
    'https://acct:secret@example.org',
    'https://site.example:8443',
  ]) {
    assert.throws(() => publicClipURL(invalid));
  }
  assert.equal(publicClipURL('https://news.example/story').hostname, 'news.example');
  await assert.rejects(
    clipSource(
      { url: 'https://news.example/story', title: 'news', excerpt: 'price' },
      AbortSignal.abort(),
      {},
    ),
  );
});
test('isolated caption capture produces legible pixels only for supplied source text', {
  skip: process.env.PRESENT_CLIP_TEST !== '1',
}, async () => {
  const p = 'Public hearings on overnight bus schedules begin on Friday.';
  const out = await clipSource(
    { url: 'https://example.org/route', title: 'Overnight bus guide', excerpt: 'bus schedules' },
    AbortSignal.timeout(10000),
    { html: '<article><script>document.body.innerHTML="fake hearings"</script><p>' + p + '</p></article>' },
  );
  assert.equal(out.snippet, p);
  assert.match(out.crop || '', /^data:image\/webp;base64,UklG/);
  assert.ok((out.crop?.length || 0) < 64000);
});
test('legal columns exclude broken word fragments and typeset line numbers', () => {
  const text =
    '22 Each licensed trans-\n23 port company must respond within five days.\n24 Each public authority shall answer questions within 72 hours\n25 after receipt of a formal request.';
  const clean = stripMargins(text);
  assert.equal(
    stripMargins('2001 Service opened.\n2002 Service extended.'),
    '2001 Service opened.\n2002 Service extended.',
  );
  const q = markdownPassage(text, 'answer questions within 72 hours', 'Public services').snippet;
  assert.ok(clean.replace(/\s+/g, ' ').includes(q));
  assert.match(q, /72 hours/);
  assert.doesNotMatch(q, /^port\b|\b2[2-5]\b/);
  assert.ok(q.split(' ').length >= 8 && q.split(' ').length <= 20);
  assert.ok(q.endsWith('.'));
});
test('a headline is labeled distinctly and only when present in the source', () => {
  const h = 'California Gov. Newsom signs bill addressing serious safety incidents';
  const m = markdownPassage('# ' + h, 'safety incidents', h);
  assert.deepEqual(m, { snippet: h, headline: true });
  const sentence = 'A new law requires reporting safety incidents within fifteen days.';
  assert.deepEqual(markdownPassage('# ' + h + '\n\n' + sentence, 'safety incidents', h), {
    snippet: sentence,
    headline: false,
  });
  assert.deepEqual(markdownPassage('Sign up for todays newsletter', 'safety incidents', h), {
    snippet: '',
    headline: false,
  });
});
test('choose coherent clause over 20 words ending mid-phrase', () => {
  const phrase =
    'Subject to review, a licensed transporter shall report a serious incident involving its fleet to the commission within 15 days of discovering the incident.';
  const q = clipPassage([phrase], 'report within 15 days of discovery');
  assert.ok(phrase.includes(q));
  assert.match(q, /15 days of discovering the incident\.$/);
  assert.ok(q.split(' ').length >= 8 && q.split(' ').length <= 20);
});
test('compact clipping keeps inline text order, source case and original emphasis', {
  skip: process.env.PRESENT_CLIP_TEST !== '1',
}, async () => {
  const src = {
    url: 'https://news.example/story',
    title: 'Rates in London',
    excerpt: 'increase overnight rates on Monday',
  };
  const q = await clipSource(src, AbortSignal.timeout(6000), {
    html: '<article><h1>Rates in London</h1><p>Transit authorities will <em>increase overnight rates</em> on Monday and Tuesday.</p></article>',
  });
  assert.equal(q.snippet, 'Transit authorities will increase overnight rates on Monday and Tuesday.');
  assert.match(q.locator || '', /reflowed/);
  assert.match(q.crop || '', /^data:image\/webp/);
});
