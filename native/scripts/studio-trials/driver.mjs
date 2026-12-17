import { grade, summarize } from './grade.mjs';
import { createRequire } from 'node:module';
import { randomBytes, createHash, randomUUID } from 'node:crypto';
import {
  readFileSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { observe, installPolicy } from './observe.mjs';

process.chdir(dirname(fileURLToPath(import.meta.url)));
const [edition, label = 'smoke'] = process.argv.slice(2),
  tool = 'policy',
  port = Number(process.env.PRESENT_PORT || 4381 + 'abc'.indexOf(edition));
if (
  !/^[abc]$/.test(edition) ||
  !/^[a-zA-Z0-9_-]+$/.test(label) ||
  port < 1024 ||
  port > 65535 ||
  !Number.isInteger(port)
)
  throw Error('node driver.mjs a|b|c <label>');
const workspace = resolve(process.env.PRESENT_BENCH_WORKSPACE || '../..');
const { chromium, expect } = createRequire(workspace + '/package.json')('@playwright/test');
const { installSyntheticMicrophone } = await import(
  pathToFileURL(resolve(workspace, 'tests/live/context-audio-fixture.mjs')).href
);
const now = () => performance.timeOrigin + performance.now();
const live = process.env.PRESENT_LIVE_ROOMOS === '1';
const base = 'http://127.0.0.1:' + port,
  roomId = randomBytes(16).toString('hex'),
  url = base + '/r/' + roomId;
const dir = './runs/' + label + '-' + edition;
mkdirSync('./runs', { recursive: true, mode: 0o700 });
mkdirSync(dir, { mode: 0o700 });
const log = (...msg) => console.log(new Date().toISOString().slice(11, 23), edition, tool, ...msg);
const json = (file, value) => {
  writeFileSync(dir + '/' + file + '.json.tmp', JSON.stringify(value, null, 2));
  renameSync(dir + '/' + file + '.json.tmp', dir + '/' + file + '.json');
};
const line = (file, value) => appendFileSync(dir + '/' + file + '.jsonl', JSON.stringify(value) + '\n');
const config = JSON.parse(readFileSync(process.env.SCRIPT_FILE || 'script.json')),
  agenda = config.turns;
const { topic, question, options } = config;
if (
  !topic ||
  !question ||
  !Array.isArray(options) ||
  options.length < 2 ||
  options.length > 6 ||
  !agenda.length
)
  throw Error('Check script.json');
for (const step of agenda) if (step.match) new RegExp(step.match, 'i');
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
  const path = 'session-budget/' + edition + '-1.json';
  let f;
  try {
    f = openSync(path, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('This edition has already reserved a live session');
    throw error;
  }
  try {
    writeFileSync(f, JSON.stringify({ dir, at: now() }));
    fsyncSync(f);
  } finally {
    closeSync(f);
  }
  return 1;
};
const selector = '[data-debate-edition]';
const run = {
  scenes: [],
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
  goal: agenda.map((s) => s.goal),
  view: 'classic',
  names: ['Studio', 'Riley'],
  topic,
  question,
  options,
  speakerMode: 'shared',
  declaredAudience: 8,
  audience: [],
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
const traces = (begin = 0) =>
  both((p) => p.evaluate((t) => window.proof.events.filter((x) => x.at >= t), begin));
const watch = async (p) => {
  await p.waitForFunction(
    () => window.__presentEditor && document.querySelector('.room-status .online'),
    null,
    { timeout: 22000 },
  );
  if (await button(p, 'Hide drawing tools').isVisible()) await button(p, 'Hide drawing tools').click();
  await p.evaluate(installPolicy);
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

const proof = (p) => p.evaluate(() => window.proof.visual());
const painted = (p) => p.evaluate(() => window.proof.matched(window.proof.state(), window.proof.visual()));
const camera = async (kind = 'main', hold = 0, shotName = kind) => {
  const p = pages[0];
  if (!(await p.evaluate((k) => window.proof.center(k, 360), kind))) return;
  await sleep(530);
  run.cuts ??= [];
  run.cuts.push({ kind, at: now(), shot: shotName });
  if (shotName) await shot(shotName);
  if (hold) await sleep(hold);
};
const people = ['Riley', 'Ari', 'Drew', 'Kim', 'Sasha', 'Remy', 'Sky', 'Inez'];
const actors = people.map(() => randomUUID());
const initialVote = options.length > 2 ? 2 : 1;
const neutral = options.length > 2 ? 2 : 0;
// Order of audience seats is fixed; missing seats have not yet registered a vote.
const waves = config.waves || [
  [initialVote, 0, 1, neutral],
  [initialVote, 0, 1, 0, 1, 1, neutral],
  [initialVote, 0, 1, 0, 1, 0, 0, 1],
];
const closeIndex = agenda.findIndex((s) => s.command === 'close' && s.kind === 'poll');
const lastVote = Math.max(
  1,
  Math.min(closeIndex > 0 ? closeIndex : agenda.length - 1, Math.ceil(agenda.length * 0.78)),
);
const wavesAfter = config.wavesAfter || [Math.ceil(lastVote * 0.27), Math.ceil(lastVote * 0.65), lastVote];
async function audience(n, index) {
  const [main, peer] = pages;
  const before = await state(main);
  const ballot = waves[index];
  if (!ballot || !before.poll || before.poll.closed) {
    run.audience.push({ n, index, passed: false, reason: 'Poll unavailable or closed' });
    return;
  }
  const at = now();
  const actions = [];
  const votes = { ...before.poll.votes };
  for (const [i, v] of ballot.entries()) {
    if (i === 0) continue;
    if (!Number.isInteger(v) || v < 0 || !options[v] || !actors[i]) throw Error('Bad audience plan');
    const key = 'vote:' + actors[i];
    if (votes[key] === v) continue;
    const payload = {
      actor: actors[i],
      requestId: randomUUID(),
      operation: {
        type: 'patch',
        id: before.poll.id,
        patch: {
          data: {
            state: {
              pollIntent: { action: 'vote', choice: options[v] },
              version: before.poll.version ?? 0,
              name: people[i],
            },
          },
        },
      },
    };
    const start = now();
    const res = await fetch(base + '/api/room/' + roomId + '/operation', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, prefer: 'return=minimal' },
      body: JSON.stringify(payload),
    });
    const receipt = await res.json();
    actions.push({
      seat: i,
      name: people[i],
      option: v,
      previous: votes[key],
      start,
      end: now(),
      status: res.status,
      requestId: payload.requestId,
      revision: receipt.receipt?.revision,
      error: receipt.error,
    });
    if (res.ok) votes[key] = v;
    await sleep(300);
  }
  const expected = options.map((_, i) => ballot.filter((v) => v === i).length);
  const success = await eventually(async () => {
    const [a, b] = await states();
    if (!same(a, b) || !same(a.poll.counts, expected) || !same(a.poll.votes, votes)) return false;
    return (await both(painted)).every(Boolean);
  }, 4100);
  const [after, other] = await states();
  const frames = (await traces()).map(
    (xs) => xs.find((e) => e.what === 'frame' && e.at >= at && same(e.state.poll, after.poll))?.at ?? null,
  );
  const record = {
    n,
    index,
    at,
    end: now(),
    actions,
    expected,
    counts: after.poll.counts,
    frames,
    passed: !!(
      success &&
      same(after, other) &&
      frames.every(Boolean) &&
      actions.every((x) => x.status === 200) &&
      same(after.debate.scores, before.debate.scores)
    ),
  };
  run.audience.push(record);
  save();
  log('audience', index, record.passed, after.poll.counts);
  await shot('audience-' + (index + 1));
  await sleep(450);
}
async function setup() {
  const [main, peer] = pages;
  const add = async (label) => {
    await button(main, 'Add to room').click();
    await button(main, label).first().click();
    await sleep(420);
  };
  await add(/^(A moment|Timer|Agenda timer)\b/);
  if (config.timerSeconds && config.timerSeconds !== 300)
    await labelOf(main, 'Timer duration').selectOption(String(config.timerSeconds * 1000));
  await matchBoth((s) => s.timer?.durationMs === (config.timerSeconds || 300) * 1000, 'timer');
  await add(/^(A question|Poll|Live poll)\b/);
  const poll = main.locator('[data-testid="poll"]');
  await button(poll, 'Edit poll').click();
  await labelOf(poll, 'Poll question').fill(question);
  if (options.length === 2) await button(poll, 'Remove option 3').click();
  for (let i = 3; i < options.length; i++) await button(poll, /Add option/).click();
  for (const [i, value] of options.entries()) await labelOf(poll, 'Option ' + (i + 1)).fill(value);
  await button(poll, 'Save poll').click();
  await matchBoth((s) => s.poll?.question === question && same(s.poll.options, options), 'custom poll');
  await add(/^Debate\b/);
  const shell = main.locator('.room-activity-debate').first();
  await button(shell, 'Adapt activity').click();
  await labelOf(shell, 'Room topic').fill(topic);
  await labelOf(shell, 'Follow the conversation').check();
  await labelOf(shell, 'Bring in sources automatically').check();
  await button(shell, 'Save adaptation').click();
  await matchBoth(
    (s) => s.debate?.topic === topic && s.debate.ambient && s.debate.autoResearch,
    'ambient debate',
  );
  const hearing = main.locator(selector);
  await labelOf(hearing, 'Audience poll').selectOption({ index: 1 });
  await labelOf(hearing, 'Simulated audience').check();
  await sleep(330);
  await main.evaluate(() => window.proof.arrange());
  await sleep(500);
  await both(center);
  await both(async (p) => {
    await p.mouse.move(35, 87);
    await p.keyboard.press('Escape');
  });
  await sleep(320);
  await matchBoth(
    (s) => s.debate.binding?.poll === s.poll.id && s.debate.binding?.simulated,
    'linked audience',
  );
  const before = await state(main);
  const other = peer.locator('[data-testid="poll"]');
  const at = now();
  await button(other, 'Vote for ' + options[initialVote]).click();
  if (edition === 'c') await button(other, 'Confirm vote').click();
  await matchBoth((s) => Object.values(s.poll.votes)[0] === initialVote, 'human vote');
  await peer.mouse.move(35, 87);
  await sleep(510);
  run.initial = await state(main);
  run.initialVisual = await both(proof);
  const source = (await traces()).map(
    (t) => t.find((e) => e.what === 'frame' && e.at >= at && same(e.state, run.initial))?.at ?? null,
  );
  run.human = {
    actor: 'Riley',
    action: 'Riley opens the simulated audience vote.',
    at,
    before,
    after: run.initial,
    frames: source,
    passed: source.every(Boolean) && !same(before, run.initial),
  };
  await shot('ready');
  await shot('peer-ready', peer);
  save();
  if (!run.human.passed)
    throw Error('Verify every widget was visible in both clients after the human action');
  log(
    'setup',
    run.human.passed,
    source.map((t) => Math.round(t - at)),
  );
}
// Local framing is separate from all generated content. Nothing in these
// controls writes a question, answer, chart, source URL or research query.
const desk = () => pages[0].getByTestId('live-desk');
const cleanPointer = async () => pages[0].mouse.move(36, 85);
const clickDesk = async (name) => {
  if (
    !(await desk().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    }))
  )
    await camera('debate', 0, null);
  const target = button(desk(), name);
  await target.click({ timeout: 2700 });
  await cleanPointer();
  await sleep(450);
};
async function scene(shotName, hold = 0) {
  const visual = (await proof(pages[0])).desk;
  const marker = { kind: 'desk', shot: shotName, at: now() };
  run.cuts ??= [];
  run.cuts.push(marker);
  run.scenes.push({ ...marker, ...visual });
  await shot(shotName);
  if (hold && live) await sleep(hold);
}
async function enterDesk() {
  const p = pages[0];
  await camera('main', live ? 1550 : 0, 'native-overview');
  await camera('debate', live ? 1150 : 0, 'native-debate');
  await button(p.locator('.room-activity-debate').first(), 'Live desk').click();
  await cleanPointer();
  await desk().waitFor({ state: 'visible' });
  await sleep(430);
  await camera('debate', 0, null);
  run.deskReady = await proof(p);
  await scene('desk-ready', live ? 1800 : 0);
  if (!(await painted(p))) throw Error('Timer, audience or claims missing in the live desk');
}
async function ensureLive() {
  if (!(await desk().isVisible())) throw Error('Live desk no longer visible');
  if ((await desk().getAttribute('data-mode')) !== 'live') await clickDesk('Live');
}
async function exitDesk() {
  await ensureLive();
  await clickDesk('The floor');
  await desk().waitFor({ state: 'hidden' });
  await pages[0].locator('.room-activity-debate').first().waitFor({ state: 'visible' });
}
async function showOverview(n) {
  // The timer and ballot have distinct designs per branch. After each real
  // vote wave, briefly take in the three native controls before returning.
  await exitDesk();
  await camera('main', 3000, 'native-vote-' + n);
  await button(pages[0].locator('.room-activity-debate').first(), 'Live desk').click();
  await cleanPointer();
  await desk().waitFor({ state: 'visible' });
  await camera('debate', 0, null);
  await scene('desk-vote-' + n, 650);
}
async function inspectClaim() {
  if (run.claimOpened) return;
  const root = desk();
  const claims = root.locator('.ld-claim[data-id]');
  if (!(await claims.count())) return;
  try {
    const s = await state(pages[0]);
    const q = s.debate.questions?.at(-1);
    const reply = q && s.debate.claims.find((c) => c.questionId === q.id);
    const pick = desk().getByLabel('Browse questions');
    if (reply && (await pick.isVisible())) {
      await pick.selectOption(q.id);
      await cleanPointer();
      await sleep(500);
      await scene('linked-question', 2300);
    } else await clickDesk('Arguments');
    await claims.first().click({ timeout: 2300 });
    await cleanPointer();
    await sleep(560);
    await scene('argument-detail', 4050);
    run.claimOpened = !!run.scenes.at(-1).claimDetail;
  } catch (e) {
    run.errors.push({ scope: 'claim detail', error: e.message.slice(0, 150) });
  } finally {
    await clickDesk('Live');
    await scene('return-from-claim', 650);
  }
}
const viewed = new Set();
async function inspectBoardClips(final = false) {
  if (run.clipTime && (!final || run.clippings?.some((v) => v.crop || v.excerpt))) return;
  const host = pages[0],
    s = await state(host);
  if (!s.kinds.includes('clippings')) return;
  const refs = s.research?.data?.state?.sources || [];
  if (!final && (!refs.length || !refs.every((ref) => ref.clip))) return;
  await camera('reference-wall', 2400, 'reference-wall');
  await camera('clippings', 0, 'clippings');
  const clips = async () => (await proof(host)).widgets.filter((v) => v.kind === 'clippings');
  await eventually(async () => (await clips()).some((v) => v.crop || v.excerpt), 2100);
  run.clippings = await clips();
  run.clipTime = now();
  await shot('clippings');
  await sleep(5200);
  await camera('debate', 0, null);
  await scene('desk-after-clips', 780);
  save();
}
async function inspectSources(final = false) {
  const item = (await state(pages[0])).research?.data?.state;
  if (!item) return;
  if (item.pending && !run.loadingSeen) {
    run.loadingSeen = now();
    await scene('desk-researching', 1100);
  }
  const sources = item.sources;
  if (!sources?.length) return;
  if (!final && !sources.some((s) => s.clip?.crop)) return;
  const options = sources.map((s, i) => ({
    n: i + 1,
    kind: s.kind,
    clip: !!s.clip?.crop,
    snippet: !!s.clip?.snippet,
  }));
  const ranked = options
    .filter((s) => !viewed.has(s.n))
    .sort((a, b) => Number(b.clip) - Number(a.clip) || Number(b.snippet) - Number(a.snippet));
  if (!final && run.researchSeen && !ranked.some((s) => s.clip) && !ranked.some((s) => s.snippet)) return;
  if (!final && viewed.size) return;
  if (!ranked.length) return;
  run.researchSeen ??= now();
  const selection = ranked.find((s) => final && s.kind === 'news' && s.clip) || ranked[0];
  try {
    await scene('desk-comparison-' + selection.n, 2250);
    await clickDesk('Sources');
    await scene('source-library-' + selection.n, 1500);
    const buttons = button(desk(), /^Open source [0-9]+/);
    const best = button(desk(), 'Open source ' + selection.n);
    const inspect = (await best.count()) ? best.first() : buttons.first();
    if (!(await inspect.count())) throw Error('Source controls did not appear');
    const n = Number((await inspect.getAttribute('aria-label'))?.match(/\d+/)?.[0]) || selection.n;
    await inspect.click({ timeout: 2400 });
    await cleanPointer();
    await sleep(650);
    if (options[n - 1]?.clip) {
      await eventually(async () => !!(await proof(pages[0])).desk?.crop, 2100);
    }
    await scene('source-detail-' + n, 5100);
    if (run.scenes.at(-1).sourceDetail && Number(run.scenes.at(-1).sourceIndex) === n - 1) viewed.add(n);
  } catch (e) {
    run.errors.push({ scope: 'source detail', error: e.message.slice(0, 180) });
  } finally {
    await clickDesk('Live');
    await scene('return-from-source-' + selection.n, 700);
  }
}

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
async function pendingResearch(final = false) {
  const p = pages[0];
  const phase = () =>
    p.evaluate(() => document.querySelector('[data-testid="debate-research"]')?.dataset.phase);
  const sub = (await state(p)).research?.data?.state;
  if (!sub) return;
  const status = await phase();
  if (status === 'loading' && !run.loadingSeen) {
    run.loadingSeen = now();
    await camera('research', 900, 'research-loading');
    await camera('main', 240, null);
  } else if ((status === 'ready' || sub.sources?.length) && (final || !run.researchSeen)) {
    await camera('research', live ? 6500 : 0, final ? 'research-final' : 'research');
    run.researchSeen ??= now();
    run.researchVisual = await both(proof);
    const full = button(p, 'Read in full');
    if (final && (await full.isVisible())) {
      await full.click();
      await p.mouse.move(40, 88);
      await sleep(410);
      await shot('research-details');
      run.fullBriefAt = now();
      await sleep(2900);
      if (await button(p, 'Show diagram').isVisible()) await button(p, 'Show diagram').click();
    }
    save();
    await camera('main', 250, null);
  } else if (final && status === 'error') {
    await camera('research', 2800, 'research-error');
    await camera('main', 280, null);
  }
}
async function turn(n) {
  const p = pages[0],
    entry = agenda[n - 1];
  if (!(await button(p, 'Stop listening').isVisible())) throw Error('Listener disconnected before ' + n);
  await ensureLive();
  const file = 'audio/' + tool + '-' + n + '.wav';
  const bytes = readFileSync(file);
  const before = await state(p);
  const row = {
    n,
    ...entry,
    ...(entry.kind === 'hold' && entry.speaker === 'Host'
      ? { kind: 'question', goal: 'Keep the host question separate from the claim ledger' }
      : {}),
    mode: 'ambient',
    file,
    sha256: hash(bytes),
    before,
    begin: now(),
  };
  log('speaking', n, row.kind, row.speaker);
  const span = await p.evaluate(async (wav) => {
    const playedAt = performance.timeOrigin + performance.now();
    return { playedAt, ...(await window.__contextAudio.play(wav)) };
  }, bytes.toString('base64'));
  Object.assign(row, span);
  if (!span.lastAudible) throw Error('No microphone samples at ' + n);
  const deadline = span.lastAudible + 14000;
  while (now() < deadline) {
    const info = await p.evaluate(
      ({ begin, prior }) => {
        const data = window.proof.events.filter((e) => e.at >= begin);
        const state = window.proof.state();
        const fresh = state.debate.utterances.filter((u) => !prior.includes(u.id));
        const caption = data.filter((e) => e.what === 'caption').at(-1);
        const transcript = data
          .filter(
            (e) => e.what === 'http-response' && e.role === 'user' && e.route === '/api/voice/transcript',
          )
          .at(-1);
        const last = data
          .filter((e) =>
            ['caption', 'function', 'tool-return', 'store', 'response.completed'].includes(e.what),
          )
          .at(-1);
        return {
          last: last?.at || begin,
          heard: !!caption,
          age: caption?.at ?? begin,
          saved: !!transcript,
          seen: fresh.length,
          settled: fresh.every((u) => ['done', 'failed', 'off'].includes(u.extraction)),
          act: data.some((e) => e.what === 'tool-return' || e.what === 'function'),
          state,
        };
      },
      { begin: row.begin, prior: before.debate.utterances.map((u) => u.id) },
    );
    const elapsed = now() - span.lastAudible;
    const quiet = now() - info.last > 740 && now() - info.age >= 1520;
    const capture = info.heard && info.saved && info.settled;
    const command = ['timer', 'score', 'poll'].includes(row.kind);
    if (capture && quiet && elapsed > 2400) {
      if (command && grade(row, info.state).ok) break;
      if (!command && info.seen && elapsed > 3000) break;
      if (elapsed > 7750) break;
    }
    await sleep(110);
  }
  await sleep(210);
  await shot('turn-' + n);
  const [after, peer] = await states();
  row.paint = await both(painted);
  row.visual = await both(proof);
  const end = now();
  const trace = await traces(row.begin);
  const result = summarize({ ...row, after, peer, end }, trace);
  run.steps.push(result);
  line('events', result);
  save();
  log(
    'turn',
    n,
    result.passed ? 'PASS' : 'MISS',
    result.ms.frame,
    result.ms.peerFrame,
    result.result.delta?.map((c) => [c.side, c.text?.slice(0, 72)]),
    result.caption.slice(0, 65),
  );
  for (const [index, when] of wavesAfter.entries()) if (n === when) await audience(n, index);
  if (n === 9) await scene('host-question', 2900);
  if (n === 10) await inspectClaim();
  await inspectSources();
  await inspectBoardClips();
  if (n === 3 || n === 8 || n === 12) await showOverview(n);
}
async function verify() {
  const [main, peer] = pages;
  if (live) {
    await eventually(
      async () => {
        const s = await state(main),
          stateNow = s.research?.data?.state;
        return !!stateNow?.error || stateNow?.sources?.length > 0;
      },
      (await state(main)).research ? 62000 : 10000,
    );
    await inspectSources(true);
    await inspectBoardClips(true);
    await inspectClaim();
    await scene('desk-final', 3100);
    run.deskFinal = await proof(main);
    await exitDesk();
    await pendingResearch(true);
  }
  await both(center);
  const root = main.locator('.room-activity-debate').first();
  await camera('debate', 450, 'hearing');
  await button(root, 'Claims & scores').click();
  await sleep(600);
  await main.mouse.move(33, 100);
  const panel = root.getByTestId('scorecard-audience');
  await panel.waitFor({ state: 'visible' });
  await shot('scorecard');
  run.scorecardAt = now();
  const receipt = main.waitForEvent('download', { timeout: 6500 });
  await button(root, 'Export scorecard').click();
  const dl = await receipt;
  await dl.saveAs(dir + '/scorecard.json');
  const raw = JSON.parse(readFileSync(dir + '/scorecard.json'));
  const s = await state(main),
    publicPoll = raw.audiencePoll;
  run.scorecard = {
    at: run.scorecardAt,
    displayed: await panel.innerText(),
    audiencePoll: publicPoll,
    claimCount: raw.claims.length,
    passed:
      publicPoll.simulated === true &&
      same(publicPoll.counts, s.poll.counts) &&
      publicPoll.closed === s.poll.closed &&
      publicPoll.total === Object.values(s.poll.votes).length &&
      publicPoll.shapeId === s.poll.id &&
      same(publicPoll.options, s.poll.options) &&
      raw.claims.length === s.debate.claims.length &&
      raw.claims.every((c) => s.debate.claims.some((item) => item.id === c.id && item.text === c.text)) &&
      same(
        raw.scores.map((x) => x.manualScore),
        s.debate.scores,
      ),
  };
  if (live) await sleep(5800);
  await button(root, 'The floor').click();
  await sleep(320);
  await camera('debate', live ? 2650 : 0, 'rounds');
  await both(center);
  await sleep(390);
  run.final = await states();
  run.finalVisual = await both(proof);
  run.finalMatch = same(run.final[0], run.final[1]) && (await both(painted)).every(Boolean);
  await shot('main-final');
  await shot('peer-final', peer);
  const trace = await traces();
  json('trace', trace);
  const researchMarks = trace.map((events) => ({
    first: events.find((e) => e.state?.research)?.at,
    diagram: events.find((e) => e.what === 'desk-media' && e.tag === 'live-diagram')?.at,
    crop: events.find((e) => e.what === 'desk-media' && e.tag === 'source-crop')?.at,
    snippet: events.find((e) => e.what === 'desk-media' && e.tag === 'source-snippet')?.at,
    media: events.filter((e) => e.what === 'desk-media'),
    ready: events.find((e) => e.state?.research?.data?.state?.sources?.length > 0)?.at,
    mounted: events.find((e) => e.visual?.widgets.some((v) => v.kind === 'research' && v.phase === 'ready'))
      ?.at,
    rendered: events.find((e) =>
      e.visual?.widgets.some((v) => v.kind === 'research' && v.visible && v.phase === 'ready'),
    )?.at,
  }));
  const a = run.final[0];
  const rv = await both(async (p) => {
    await p.evaluate(() => window.proof.center('all', 300));
    await sleep(660);
    return (await proof(p)).widgets.find((w) => w.kind === 'research');
  });
  const saved = a.research?.data?.state ?? {},
    sources = saved.sources ?? [],
    pairs = saved.comparisons ?? [];
  const counts = {
    primary: sources.filter((s) => s.kind === 'primary').length,
    news: sources.filter((s) => s.kind === 'news').length,
    comparisons: pairs.length,
    clips: sources.filter((s) => s.clip?.crop).length,
    snippets: sources.filter((s) => s.clip?.snippet?.trim()).length,
  };
  const urls = sources.map((s) => new URL(s.url).href);
  const matches = rv.every(
    (w) =>
      w?.phase === 'ready' &&
      w.visible &&
      +w.sources === sources.length &&
      +w.comparisons === pairs.length &&
      urls.every((u) => w.links.some((v) => v.href === u)),
  );
  const backing =
    saved.activityId === a.debate.activityId && a.debate.claims.some((c) => c.id === saved.claimId);
  const distinct = new Set(urls).size === urls.length;
  run.research = {
    id: a.research?.id,
    marks: researchMarks,
    visible: rv,
    firstSeen: run.researchSeen,
    counts,
    backing,
    distinct,
    matches,
    passed:
      !!a.research &&
      matches &&
      backing &&
      distinct &&
      counts.primary >= 2 &&
      counts.news >= 2 &&
      pairs.length >= 2 &&
      same(a.research, run.final[1].research),
  };
  run.deskChecks = {
    activated: !!run.deskReady?.desk,
    completeDiagram: run.scenes.some((o) => o.diagram),
    observedSourceDetail: run.scenes.some((o) => o.sourceDetail),
    observedSnippet: run.scenes.some((o) => o.sourceDetail && o.snippet),
    observedImage: run.scenes.some((o) => o.sourceDetail && o.crop),
    observedClaim: run.scenes.some((o) => o.claimDetail),
    questions: s.debate.questions.length,
    claims: s.debate.claims.length,
    insights: s.debate.claims.filter(
      (c) => c.insight?.implication?.trim() && c.insight.evidenceNeed?.trim() && c.insight.reasoning?.trim(),
    ).length,
    linked: s.debate.claims.filter(
      (c) => c.questionId && s.debate.questions.some((q) => q.id === c.questionId),
    ).length,
    finalQuestionVisible: !!run.deskFinal?.desk?.questionVisible,
  };
  run.clippingViews = rv.length
    ? (await both(proof)).map((v) => v.widgets.filter((w) => w.kind === 'clippings'))
    : [];
  await shot('final');
  if (live) await sleep(2800);
  await peer.reload();
  await watch(peer);
  const retained = await eventually(async () => same(a, await state(peer)));
  await peer.evaluate(() => window.proof.center('all'));
  await sleep(540);
  run.reloaded = await state(peer);
  run.reloadVisual = await proof(peer);
  run.reload = retained && (await painted(peer)) && same(a, run.reloaded) && same(a, await state(main));
  await shot('reloaded', peer);
  log('scorecard', run.scorecard.passed, 'research', run.research.passed, 'reload', run.reload);
}
try {
  const timeout = setTimeout(() => void browser.close(), 950000);
  timeout.unref();
  for (let i = 0; i < 2; i++) await startPage(i);
  await setup();
  if (live) {
    await enterDesk();
    await startVoice();
    run.start = now();
    for (let n = 1; n <= agenda.length; n++) await turn(n);
    await sleep(1250);
    run.end = now();
    if (await button(pages[0], 'Stop listening').isVisible())
      await button(pages[0], 'Stop listening').click();
    await sleep(1250);
    run.stopped = await pages[0].evaluate(() =>
      window.__contextAudio.tracks.every((t) => t.readyState === 'ended'),
    );
  } else {
    await enterDesk();
    for (const i of [0, 1, 2]) {
      await audience(0, i);
      if (i === 0) await showOverview('smoke');
    }
    await scene('desk-final', 100);
    run.deskFinal = await proof(pages[0]);
    await exitDesk();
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
