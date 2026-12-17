import { createRequire } from 'node:module';
import { randomBytes, createHash } from 'node:crypto';
import {
  readFileSync,
  existsSync,
  writeFileSync,
  mkdirSync,
  appendFileSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
} from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual as same } from 'node:util';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { observe } from './observe.mjs';
import { summarize, goals } from './grade.mjs';
process.chdir(dirname(fileURLToPath(import.meta.url)));
const [edition, tool, port, label = 'run1'] = process.argv.slice(2);
if (
  !/^[abc]$/.test(edition) ||
  !['poll', 'timer', 'debate'].includes(tool) ||
  !/^\d{4,5}$/.test(port) ||
  !/^[a-zA-Z0-9_-]+$/.test(label)
)
  throw Error('node driver.mjs a|b|c timer|poll|debate <port> <label>');
const workspace = resolve(process.env.PRESENT_BENCH_WORKSPACE || '../..');
const { chromium, expect } = createRequire(workspace + '/package.json')('@playwright/test');
const { installSyntheticMicrophone } = await import(workspace + '/tests/live/context-audio-fixture.mjs');
const now = () => performance.timeOrigin + performance.now();
const live = process.env.PRESENT_LIVE_ROOMOS === '1';
const base = 'http://127.0.0.1:' + port,
  roomId = randomBytes(16).toString('hex'),
  url = base + '/r/' + roomId;
const dir = './runs/' + label + '-' + edition + '-' + tool;
mkdirSync('./runs', { recursive: true, mode: 0o700 });
mkdirSync(dir, { mode: 0o700 });
const log = (...msg) => console.log(new Date().toISOString().slice(11, 23), edition, tool, ...msg);
const json = (file, value) => {
  writeFileSync(dir + '/' + file + '.json.tmp', JSON.stringify(value, null, 2));
  renameSync(dir + '/' + file + '.json.tmp', dir + '/' + file + '.json');
};
const line = (file, value) => appendFileSync(dir + '/' + file + '.jsonl', JSON.stringify(value) + '\n');
const agenda = JSON.parse(readFileSync('script.json'))[tool];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
if (live)
  for (const [i, row] of agenda.entries()) {
    if (readFileSync('audio/' + tool + '-' + (i + 1) + '.txt', 'utf8').trim() !== row.text.trim())
      throw Error('TTS transcript mismatch at ' + i);
    const buf = readFileSync('audio/' + tool + '-' + (i + 1) + '.wav');
    if (buf.toString('ascii', 0, 4) !== 'RIFF') throw Error('Invalid WAV at ' + i);
  }
const reserve = () => {
  if (!live) throw Error('Missing explicit voice opt-in');
  mkdirSync('session-budget', { recursive: true, mode: 0o700 });
  for (let n = 1; n <= 12; n++) {
    let f;
    try {
      f = openSync('session-budget/' + n + '.json', 'wx', 0o600);
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      throw e;
    }
    try {
      writeFileSync(f, JSON.stringify({ dir, at: now() }));
      fsyncSync(f);
    } finally {
      closeSync(f);
    }
    return n;
  }
  throw Error('Live session safety ceiling reached');
};
const selector = {
  timer: '[data-testid="agenda-timer"]',
  poll: '[data-testid="poll"]',
  debate: '[data-debate-edition]',
}[tool];
const run = {
  edition,
  tool,
  roomId,
  live,
  port,
  dir,
  steps: [],
  errors: [],
  status: 'in progress',
  createdAt: now(),
  goal: goals[tool],
  view: 'classic',
  names: ['Morgan', 'Riley'],
};
const save = () => json('result', run);
save();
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
const clients = [],
  pages = [];
let video,
  starts = 0;
const shot = async (tag, p = pages[0]) =>
  p?.screenshot({ path: dir + '/' + tag + '.png', timeout: 5500 }).catch(() => {});
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const labelOf = (page, name) => page.getByLabel(name, { exact: true });
const state = (p) => p.evaluate(() => window.proof.state());
const center = async (p) => p.evaluate(() => window.proof.center());
const states = () => Promise.all(pages.map(state));
const both = async (fn) => Promise.all(pages.map(fn));
const traces = () => both((p) => p.evaluate(() => window.proof.events));
const watch = async (p) => {
  await p.waitForFunction(
    () => window.__presentEditor && document.querySelector('.room-status .online'),
    null,
    { timeout: 22000 },
  );
  await p.evaluate(() => window.proof.install());
};
const startPage = async (i) => {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    ...(i === 0 && (live || process.env.PRESENT_BENCH_SMOKE_RECORD === '1')
      ? { recordVideo: { dir, size: { width: 1440, height: 960 } } }
      : {}),
  });
  clients.push(ctx);
  if (i === 0) await ctx.exposeFunction('savePCM', (x) => line('agent', x));
  await ctx.addInitScript(installSyntheticMicrophone);
  await ctx.addInitScript(observe, { name: run.names[i], kind: tool, selector });
  await ctx.route('**/api/voice/session?**', async (r) => {
    if (!live || i !== 0 || starts > 0) return r.abort();
    try {
      run.booking = reserve();
      starts++;
      save();
      return r.continue();
    } catch (e) {
      run.errors.push(e.message);
      return r.abort();
    }
  });
  if (i === 0) run.recordTime = now();
  const p = await ctx.newPage();
  pages.push(p);
  if (i === 0) video = p.video();
  p.setDefaultTimeout(5500);
  p.on('pageerror', (e) => run.errors.push({ at: now(), i, error: e.message.slice(0, 150) }));
  await p.goto(url + '?view=classic');
  await watch(p);
};
const eventually = async (test, timeout = 7000) => {
  const start = now();
  do {
    const ok = await test();
    if (ok) return ok;
    await sleep(75);
  } while (now() - start < timeout);
  return false;
};
const matchBoth = async (check, tag) => {
  const found = await eventually(async () => {
    const [a, b] = await states();
    return a && same(a, b) && check(a) ? a : false;
  });
  if (!found)
    throw Error(
      'Initial state did not sync for ' + tag + ': ' + JSON.stringify(await states()).slice(0, 750),
    );
  return found;
};
async function setup() {
  const [main, peer] = pages;
  await button(main, 'Add to room').click();
  const label =
    tool === 'timer'
      ? /^(A moment|Timer|Agenda timer)\b/
      : tool === 'poll'
        ? /^(A question|Poll|Live poll)\b/
        : /^Debate\b/;
  await button(main, label).first().click();
  if (!(await eventually(async () => (await states()).every((s) => s))))
    throw Error('Widget creation failed');
  await sleep(470);
  await both(center);
  await both((p) => p.locator(selector).first().waitFor({ state: 'visible' }));
  const widget = main.locator(selector).first(),
    other = peer.locator(selector).first();
  await sleep(350);
  const before = await state(main);
  let at,
    action,
    actor = 'Riley';
  if (tool === 'timer') {
    await button(other, 'Edit agenda').click();
    await labelOf(other, 'Agenda item 1').fill('Introductions');
    await labelOf(other, 'Speaker 1').fill('Morgan');
    await labelOf(other, 'Seconds 1').fill('180');
    await button(other, /Add item/).click();
    await labelOf(other, 'Agenda item 2').fill('Wrap-up');
    await labelOf(other, 'Speaker 2').fill('Riley');
    await labelOf(other, 'Seconds 2').fill('120');
    action = 'Riley saves the two-part agenda';
    at = now();
    await button(other, 'Save agenda').click();
    await matchBoth((s) => s.agenda?.[1]?.speaker === 'Riley' && s.durationMs === 300000, 'agenda');
  } else if (tool === 'poll') {
    await button(widget, 'Edit poll').click();
    await button(widget, 'River crossing').click();
    await button(widget, 'Save poll').click();
    await matchBoth((s) => s.options?.[1] === 'Electric ferry', 'crossing preset');
    action = 'Riley votes for the bicycle bridge';
    at = now();
    await button(other, 'Vote for Bicycle bridge').click();
    if (edition === 'c') await button(other, 'Confirm vote').click();
    await matchBoth((s) => Object.values(s.votes)[0] === 2, 'human vote');
  } else {
    const topic = 'How should we cross the river?';
    const shell = main.locator('.room-activity-debate').first();
    await button(shell, 'Adapt activity').click();
    await labelOf(shell, 'Room topic').fill(topic);
    await labelOf(shell, 'Follow the conversation').uncheck();
    await labelOf(shell, 'Bring in sources automatically').uncheck();
    await button(shell, 'Save adaptation').click();
    await matchBoth(
      (s) => s.topic === topic && s.ambient === false && s.autoResearch === false,
      'debate setup',
    );
    if (await button(widget, 'Join For').isVisible()) await button(widget, 'Join For').click();
    if (await button(other, 'Join Against').isVisible()) await button(other, 'Join Against').click();
    action = 'Riley gives Against the first point';
    at = now();
    await button(other, 'Add a point to Against').click();
    await matchBoth((s) => s.scores[1] === 1, 'human score');
  }
  await sleep(390);
  await both(center);
  run.initial = await state(main);
  const source = (await traces()).map(
    (t) => t.find((e) => e.what === 'frame' && e.at >= at && same(e.state, run.initial))?.at ?? null,
  );
  run.human = {
    actor,
    action,
    at,
    before,
    after: run.initial,
    frames: source,
    passed: source.every(Boolean) && !same(before, run.initial),
  };
  run.initialVisual = await both((p) => p.evaluate(() => window.proof.visual()));
  await shot('ready');
  await shot('peer-ready', peer);
  log('ready', run.human.passed, JSON.stringify(run.initial).slice(0, 520));
  save();
}
async function startVoice() {
  const p = pages[0];
  await button(p, 'Start listening').click({ button: 'right' });
  await button(p, 'Microphone device').click();
  await button(p, 'PRESENT synthetic microphone').click();
  await expect(labelOf(p, 'Microphone identity')).toHaveValue('personal');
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
  await sleep(1150);
}
async function setMode(on) {
  const p = pages[0];
  await button(p, 'Stop listening').click({ button: 'right' });
  await button(p, on ? 'Talk with me' : 'Listen quietly').click();
  await button(p, 'Close transcript').click();
  await sleep(450);
}
async function turn(n) {
  const p = pages[0],
    lineText = agenda[n - 1];
  if (n === 5 || n === 8) await setMode(n === 5);
  if (!(await button(p, 'Stop listening').isVisible())) throw Error('Listener disconnected before ' + n);
  const file = 'audio/' + tool + '-' + n + '.wav';
  const bytes = readFileSync(file);
  const before = await state(p);
  const row = {
    n,
    ...lineText,
    mode: n >= 5 && n <= 7 ? 'conversation' : 'ambient',
    file,
    sha256: hash(bytes),
    before,
    begin: now(),
  };
  log('speaking', n);
  const span = await p.evaluate(async (wav) => {
    const playedAt = performance.timeOrigin + performance.now();
    return { playedAt, ...(await window.__contextAudio.play(wav)) };
  }, bytes.toString('base64'));
  Object.assign(row, span);
  if (!span.lastAudible) throw Error('No microphone samples at ' + n);
  const deadline = span.lastAudible + (n === 8 ? 7200 : n === 9 ? 14000 : 11200);
  // Let caption settling, remote delivery and any spoken follow-up complete.
  while (now() < deadline) {
    const info = await p.evaluate((begin) => {
      const data = window.proof.events.filter((e) => e.at >= begin);
      const last = data
        .filter((e) =>
          [
            'agent-audio',
            'caption',
            'reply',
            'function',
            'session.delegation.created',
            'response.created',
            'tool-return',
            'response.completed',
            'store',
          ].includes(e.what),
        )
        .at(-1);
      return {
        last: last?.at || begin,
        change: data.some((e) => e.what === 'store'),
        reply: data.some((e) => e.what === 'agent-audio' && e.enabled),
        busy: document.querySelector('.voice-caption')?.innerText.includes('Following'),
      };
    }, row.begin);
    const since = now() - span.lastAudible;
    if (
      n !== 8 &&
      info.change &&
      !info.busy &&
      since >= 2100 &&
      now() - info.last > 1350 &&
      (row.mode === 'ambient' || info.reply || since > 5200)
    )
      break;
    await sleep(140);
  }
  await shot('turn-' + n);
  const [after, peer] = await states();
  const end = now();
  const trace = await traces();
  const result = summarize(run, { ...row, after, peer, end }, trace);
  run.steps.push(result);
  line('events', result);
  json('trace', trace);
  save();
  log(
    'turn',
    n,
    result.passed ? 'PASS' : 'MISS',
    result.ms.frame,
    result.ms.peerFrame,
    result.requests.map((r) => r.command || r.tool).join(','),
    result.caption.slice(0, 65),
  );
}
async function verify() {
  const [main, peer] = pages;
  run.final = await states();
  run.finalVisual = await both((p) => p.evaluate(() => window.proof.visual()));
  await shot('final');
  await shot('peer-final', peer);
  json('trace', await traces());
  const old = await state(main);
  await peer.reload();
  await watch(peer);
  const retained = await eventually(async () => same(old, await state(peer)));
  await center(peer);
  await sleep(530);
  run.reloaded = await state(peer);
  run.reloadVisual = await peer.evaluate(() => window.proof.visual());
  run.reload =
    retained && run.reloadVisual?.visible && same(old, run.reloaded) && same(old, await state(main));
  await shot('reloaded', peer);
  log('reload', run.reload);
}
try {
  const timeout = setTimeout(() => void browser.close(), 330000);
  timeout.unref();
  for (let i = 0; i < 2; i++) await startPage(i);
  await setup();
  if (live) {
    await startVoice();
    run.start = now();
    for (let n = 1; n <= agenda.length; n++) await turn(n);
    await sleep(1250);
    run.end = now();
    if (await button(pages[0], 'Stop listening').isVisible())
      await button(pages[0], 'Stop listening').click();
    await sleep(1150);
    run.stopped = await pages[0].evaluate(() =>
      window.__contextAudio.tracks.every((t) => t.readyState === 'ended'),
    );
  }
  await verify();
  run.status = live ? 'complete' : 'offline smoke';
  save();
} catch (e) {
  run.status = 'failed';
  run.error = String(e.stack || e).slice(0, 1400);
  log('FAILED', run.error);
  process.exitCode = 1;
  await shot('failure');
  await shot('failure-peer', pages[1]);
  await traces()
    .then((xs) => json('trace', xs))
    .catch(() => {});
} finally {
  run.videoEnd = now();
  save();
  for (const c of clients) await c.close().catch(() => {});
  if (video) renameSync(await video.path(), dir + '/raw.webm');
  await browser.close();
  save();
}
