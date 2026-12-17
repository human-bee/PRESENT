import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observe, monitor } from './observe.mjs';
import { grade } from './grade.mjs';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const app = resolve(process.env.PRESENT_BENCH_WORKSPACE || process.env.APP || '../..');
const { chromium, expect } = createRequire(app + '/package.json')('@playwright/test');
const { installSyntheticMicrophone } = await import(app + '/tests/live/context-audio-fixture.mjs');
const edition = process.argv[2];
if (!['standup', 'crawl'].includes(edition) || process.env.PRESENT_LIVE_ROOMOS !== '1')
  throw Error('Live trial only');
const now = () => performance.timeOrigin + performance.now();
const log = (...args) => console.log(new Date().toISOString().slice(11, 23), ...args);
const stories = JSON.parse(fs.readFileSync('stories.json'));
const script = stories[edition],
  data = process.env.PRESENT_BENCH_DATA || '../data',
  dir = 'runs/' + edition;
const roomId = fs.readFileSync(data + '/' + edition + '.txt', 'utf8').trim();
if (!/^[a-f0-9]{32}$/.test(roomId)) throw Error('Need a new random room');
const host = 'http://127.0.0.1:4385/r/' + roomId + '?view=classic';
for (const [i, s] of script.entries())
  if (s[1] !== '@roll' && fs.readFileSync('audio/' + edition + '-' + (i + 1) + '.txt', 'utf8') !== s[1])
    throw Error('wrong clip');
fs.mkdirSync('runs', { recursive: true, mode: 0o700 });
fs.mkdirSync(dir, { mode: 0o700 });
const run = {
  status: 'recording',
  roomId,
  edition,
  steps: [],
  scenes: [],
  errors: [],
  actions: [],
  recordTime: 0,
};
const save = () => {
  fs.writeFileSync(dir + '/result.tmp', JSON.stringify(run, null, 2));
  fs.renameSync(dir + '/result.tmp', dir + '/result.json');
};
const browser = await chromium.launch({
  args: [
    '--disable-gpu',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const cs = [],
  pages = [];
let video;
const button = (p, name) => p.getByRole('button', { name, exact: true });
const labelOf = (p, name) => p.getByLabel(name, { exact: true });
const both = (f) => Promise.all(pages.map(f));
const read = (p) => p.evaluate(() => window.proof.snap());
const snapshot = () => both(read);
const shot = async (tag, p = pages[0]) => p.screenshot({ path: dir + '/' + tag + '.png', timeout: 6000 });
const records = () => {
  const f = data + '/room/events.jsonl';
  return fs.existsSync(f)
    ? fs
        .readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .flatMap((s) => {
          try {
            return [JSON.parse(s)];
          } catch {
            return [];
          }
        })
        .filter((r) => r.room === roomId)
    : [];
};
const view = async (p) => {
  await p.waitForFunction(
    () => window.__presentEditor && document.querySelector('.room-status .online'),
    null,
    { timeout: 22000 },
  );
  if (await button(p, 'Hide drawing tools').isVisible()) await button(p, 'Hide drawing tools').click();
  await p.evaluate(monitor);
  await p.mouse.move(51, 110);
};
const launch = async (i) => {
  const c = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    ...(i === 0 ? { recordVideo: { dir, size: { width: 1440, height: 960 } } } : {}),
  });
  cs.push(c);
  await c.addInitScript(installSyntheticMicrophone);
  await c.addInitScript(observe, { name: i ? 'Guest' : 'Host' });
  await c.exposeFunction('savePCM', () => {});
  let used = false;
  await c.route('**/api/voice/session?**', async (r) => {
    if (i || used) return r.abort();
    used = true;
    fs.writeFileSync(data + '/' + edition + '.reserved', JSON.stringify({ at: now(), roomId }), {
      flag: 'wx',
      mode: 0o600,
    });
    await r.continue();
  });
  if (!i) run.recordTime = now();
  const p = await c.newPage();
  pages.push(p);
  if (!i) video = p.video();
  p.setDefaultTimeout(4700);
  p.on('pageerror', (e) => run.errors.push(e.message.slice(0, 140)));
  await p.goto(host);
  await view(p);
};
async function startVoice() {
  const p = pages[0];
  await button(p, 'Start listening').click({ button: 'right' });
  await button(p, 'Microphone device').click();
  await button(p, 'PRESENT synthetic microphone').click();
  await labelOf(p, 'Microphone identity').selectOption('shared');
  await expect(labelOf(p, 'Microphone identity')).toHaveValue('shared');
  await expect(labelOf(p, 'Visualize conversation')).not.toBeChecked();
  await expect(button(p, 'Listen quietly')).toHaveClass(/chosen/);
  await button(p, 'Close transcript').click();
  run.voiceStart = now();
  await button(p, 'Start listening').click();
  await p.waitForFunction(
    () =>
      window.proof.events.some((m) => m.what === 'session.started') || document.querySelector('.voice-error'),
    null,
    { timeout: 34000 },
  );
  run.ready = now();
  run.session = await p.evaluate(() => window.proof.events.find((m) => m.what === 'session.started'));
  if (!run.session)
    throw Error('Voice setup failed ' + (await p.locator('.voice-error').textContent()).slice(0, 140));
  if (await button(p, 'Close transcript').isVisible()) await button(p, 'Close transcript').click();
  log('voice', run.session.model, run.session.agent);
  await sleep(1050);
}
async function scene(tag, title, hold = 2200) {
  const p = pages[0];
  await p.mouse.move(50, 92);
  await sleep(450);
  run.scenes.push({ shot: tag, title, at: now() });
  await shot(tag);
  save();
  await sleep(hold);
}
async function inspect(kind, match, tag, title) {
  const p = pages[0],
    s = await read(p);
  const node = s.nodes.find((n) => n.kind === kind && match.test(n.title + ' ' + n.owner + ' ' + n.body));
  if (!node) return;
  const trigger = p.locator('[data-key="' + node.key + '"] [data-action=focus]');
  try {
    await trigger.click();
    await scene(tag, title, 2770);
    await trigger.click();
    await sleep(620);
  } catch (e) {
    run.errors.push(tag + ' ' + e.message.slice(0, 130));
    await p
      .locator('[data-full=true][data-assembly] [data-action=focus]')
      .first()
      .click({ timeout: 1000 })
      .catch(() => {});
  }
}
async function interact(type) {
  const peer = pages[1],
    a = await read(peer);
  const node = a.nodes.find((n) =>
    type === 'roll'
      ? n.kind === 'roll'
      : n.kind === 'task' && n.owner.toLowerCase() === 'sam' && /camera|crash/i.test(n.title) && !n.done,
  );
  if (!node) {
    log('missing peer control', type);
    return;
  }
  const at = now();
  await peer
    .locator(
      '[data-key="' +
        node.key +
        '"] ' +
        (type === 'roll' ? '[data-action=roll]' : '[data-testid=team-toggle]'),
    )
    .click();
  await peer.mouse.move(32, 95);
  const samples = await both(async (p) => {
    await p.waitForFunction(
      ({ k, type }) => {
        const n = window.proof.snap().nodes.find((x) => x.key === k);
        return type === 'roll' ? n?.roll > 0 : n?.done;
      },
      { k: node.key, type },
      { timeout: 3200 },
    );
    return { at: now(), state: await read(p) };
  });
  const changed = samples[0].state.nodes.find((n) => n.key === node.key);
  run.actions.push({
    type,
    at,
    key: node.key,
    roll: changed.roll,
    done: changed.done,
    ms: Math.round(Math.max(...samples.map((s) => s.at)) - at),
    synced: same(samples[0].state.nodes, samples[1].state.nodes),
  });
  await scene(
    'peer-' + type,
    type === 'roll'
      ? 'A second browser rolls the die. The result chooses the next line.'
      : 'The second browser marks a task complete.',
    2300,
  );
}
async function play(n) {
  const p = pages[0],
    before = (await read(p)).nodes;
  if (!(await button(p, 'Stop listening').isVisible())) throw Error('Mic ended before ' + n);
  let [speaker, text, goal] = script[n - 1],
    file = 'audio/' + edition + '-' + n + '.wav';
  if (text === '@roll') {
    const r = before.find((s) => s.kind === 'roll')?.roll;
    if (!r) throw Error('Missing dice result. Do not narrate a fabricated outcome.');
    const key = r >= 11 ? 'high' : 'low';
    [speaker, text] = stories[key];
    file = 'audio/' + key + '-1.wav';
  }
  const wav = fs.readFileSync(file),
    sha256 = createHash('sha256').update(wav).digest('hex');
  const row = { n, speaker, text, goal, before, file, sha256, begin: now() };
  log('speaking', n, speaker);
  const span = await p.evaluate(
    async (b) => ({
      playedAt: performance.timeOrigin + performance.now(),
      ...(await window.__contextAudio.play(b)),
    }),
    wav.toString('base64'),
  );
  Object.assign(row, span);
  if (!span.lastAudible) throw Error('No test audio');
  const delta = (t) => (t ? Math.round(t - row.lastAudible) : null);
  while (now() < row.lastAudible + 21000) {
    const entries = records().filter((x) => x.t >= row.begin || (x.error && x.end >= row.begin));
    const contact = await p.evaluate((begin) => {
      const es = window.proof.events.filter((x) => x.at >= begin);
      return [
        es.filter((e) => e.what === 'http-send' && e.role === 'user').length,
        es.filter((x) => x.what === 'caption').at(-1)?.at,
      ];
    }, row.begin);
    if (
      entries.length &&
      entries.length >= contact[0] &&
      now() - row.lastAudible > 1600 &&
      now() - entries.at(-1).end > 650 &&
      now() - (contact[1] || 0) > 1400
    )
      break;
    if (!contact[1] && now() - row.lastAudible > 4800) break;
    await sleep(115);
  }
  const recs = records().filter((e) => e.t >= row.begin || (e.error && e.end >= row.begin));
  const trace = await p.evaluate((begin) => window.proof.events.filter((e) => e.at >= begin), row.begin);
  const caption = trace.filter((e) => e.what === 'caption');
  const speech = trace.filter((e) => e.what === 'http-send' && e.role === 'user');
  const [main, peer] = await snapshot(),
    after = main.nodes;
  const matched = grade(edition, n, before, after);
  const rendered = await both((p) =>
    p.evaluate(
      ({ begin, nodes }) =>
        window.proof.frames.find(
          (f) => f.store >= begin && JSON.stringify(f.nodes) === JSON.stringify(nodes),
        ),
      { begin: row.begin, nodes: after },
    ),
  );
  const synced = same(after, peer.nodes) && same(main.ids, peer.ids);
  const held = same(after, before);
  const verified =
    matched.ids.every((k) => main.visible.includes(k) && peer.visible.includes(k)) &&
    main.drawn === main.locations &&
    peer.drawn === peer.locations;
  const visible = held || rendered.every((f) => f && matched.ids.every((k) => f.visible.includes(k)));
  const end = now(),
    t = recs.at(-1);
  const ms = {
    firstCaption: delta(caption[0]?.at),
    lastCaption: delta(caption.at(-1)?.at),
    submitted: delta(speech[0]?.at),
    planning: delta(recs[0]?.t),
    model: delta(t?.model),
    provider: t?.model ? t.model - t.t : null,
    connector: t?.ticket ? t.begin - t.model : null,
    commit: delta(t?.end),
    store: delta(rendered[0]?.store),
    frame: delta(rendered[0]?.at),
    peerFrame: delta(rendered[1]?.at),
    both: rendered.every(Boolean) ? delta(Math.max(...rendered.map((f) => f.at))) : null,
  };
  const passed = !!(
    matched.ok &&
    verified &&
    visible &&
    synced &&
    speech.length &&
    recs.length &&
    !recs.some((e) => e.error) &&
    (!held || matched.ids.length === 0)
  );
  const changed = after.filter((x) => x.source && recs.some((r) => r.id === x.source)).map((n) => n.key);
  const score = {
    ...row,
    end,
    after,
    matched,
    verified,
    synced,
    visible,
    held,
    passed,
    ms,
    changed,
    plans: recs,
    caption: speech.map((x) => x.text).join(' '),
    visibleKeys: main.visible,
  };
  run.steps.push(score);
  save();
  await shot('turn-' + n);
  log(n, passed ? 'PASS' : 'MISS', matched.why, ms.both, JSON.stringify(changed), score.caption.slice(0, 54));
  await sleep(400);
  if (edition === 'standup') {
    if (n === 4) await inspect('issue', /./, 'issue', 'Read-only issue details on the canvas.');
    if (n === 7)
      await inspect('person', /priya|pria/i, 'owner', 'Inspect a teammate and the work linked to them.');
    if (n === 10)
      await interact('toggle').catch((e) => run.errors.push('Peer action ' + e.message.slice(0, 130)));
    if (n === 12) await inspect('decision', /./, 'decision', 'Open the revised decision in place.');
  } else {
    if (n === 5) await interact('roll');
    if (n === 6) await inspect('item', /crystal/i, 'crystal', 'Read the item recovered by the party.');
    if (n === 8)
      await inspect('hero', /pip|fox|scout/i, 'health', 'Check the scout’s health after the crossing.');
    if (n === 11) await inspect('map', /./, 'map', 'Follow the route from the first location.');
  }
}
try {
  for (let i = 0; i < 2; i++) await launch(i);
  const [a, b] = await snapshot();
  run.initial = a;
  run.peerInitial = b;
  save();
  if ([a, b].some((s) => s.shapes || s.captions || s.activities || s.assets))
    throw Error('Room is not empty');
  await scene('empty', 'New room', 1250);
  await startVoice();
  run.start = now();
  run.beforeSpeech = await read(pages[0]);
  save();
  if (run.beforeSpeech.shapes || run.beforeSpeech.captions || run.beforeSpeech.activities)
    throw Error('Unexpected input');
  for (let i = 1; i <= script.length; i++) await play(i);
  run.end = now();
  await button(pages[0], 'Stop listening').click();
  await sleep(620);
  const final = await snapshot();
  run.final = final[0];
  run.finalMatch = same(final[0].nodes, final[1].nodes);
  await scene('final', 'Final shared canvas', 2800);
  await pages[1].reload();
  await view(pages[1]);
  await sleep(1000);
  const other = await read(pages[1]);
  run.reload =
    same(other.nodes, run.final.nodes) &&
    same(other.ids, run.final.ids) &&
    other.captions === run.final.captions;
  await shot('reload', pages[1]);
  run.status = 'complete';
  log('complete', run.final.shapes, run.finalMatch, run.reload);
} catch (e) {
  run.status = 'failed';
  run.error = e.message.slice(0, 450);
  await shot('failure').catch(() => {});
  log('FAILED', run.error);
  process.exitCode = 1;
} finally {
  run.videoEnd = now();
  save();
  for (const c of cs) await c.close().catch(() => {});
  if (video) fs.renameSync(await video.path(), dir + '/raw.webm');
  await browser.close();
}
