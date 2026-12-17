// Operator only. The only story content sent to the app is one microphone
// recording at a time. The observer and grader cannot mutate board state.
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
const edition = process.argv[2];
if (!['ocean', 'trucks', 'museum'].includes(edition) || process.env.PRESENT_LIVE_ROOMOS !== '1')
  throw Error('Explicit live trial opt-in required');
const app = resolve(process.env.PRESENT_BENCH_WORKSPACE || process.env.APP || '../../..');
const { chromium, expect } = createRequire(app + '/package.json')('@playwright/test');
const { installSyntheticMicrophone } = await import(app + '/tests/live/context-audio-fixture.mjs');
const now = () => performance.timeOrigin + performance.now();
const log = (...args) => console.log(new Date().toISOString().slice(11, 23), edition, ...args);
const stories = JSON.parse(fs.readFileSync('stories.json'));
const participants = ['Mia', 'Jules', 'Theo'];
const script = stories[edition],
  data = process.env.PRESENT_BENCH_DATA || '../data',
  dir = 'runs/' + edition;
const roomId = fs.readFileSync(data + '/' + edition + '.txt', 'utf8').trim();
if (!/^[a-f0-9]{32}$/.test(roomId)) throw Error('Need a new random room');
const host = 'http://127.0.0.1:4395/r/' + roomId + '?view=classic';
const audioFile = (name, n = 1) => 'audio/' + name + '-' + n + '.wav';
function validateClip(file, text) {
  const b = fs.readFileSync(file);
  if (
    fs.readFileSync(file.replace(/\.wav$/, '.txt'), 'utf8').trim() !== text.trim() ||
    b.length < 48 ||
    b.toString('ascii', 0, 4) !== 'RIFF' ||
    b.toString('ascii', 8, 12) !== 'WAVE' ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 24000 ||
    b.readUInt16LE(34) !== 16
  )
    throw Error('Incorrect audio fixture ' + file);
}
for (const [i, s] of script.entries()) {
  if (!participants.includes(s[0])) throw Error('Unexpected actor');
  if (s[1] !== '@roll') validateClip(audioFile(edition, i + 1), s[1]);
  else
    for (const branch of ['high', 'low', 'fallback'])
      if (branch !== 'fallback' || fs.existsSync(audioFile(branch)))
        validateClip(audioFile(branch), stories[branch][1]);
}
if (fs.existsSync(data + '/' + edition + '.reserved')) throw Error('Session budget already used');
fs.mkdirSync('runs', { recursive: true, mode: 0o700 });
fs.mkdirSync(dir, { mode: 0o700 });
const run = {
  status: 'recording',
  roomId,
  edition,
  participants,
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
const all = (f) => Promise.all(pages.map(f));
const read = (p) => p.evaluate(() => window.proof.snap());
const snapshot = () => all(read);
const shot = async (tag, p = pages[0]) => p.screenshot({ path: dir + '/' + tag + '.png', timeout: 6500 });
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
  if (!i) await c.addInitScript(installSyntheticMicrophone);
  await c.addInitScript(observe, { name: participants[i] });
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
  p.on('pageerror', (e) => run.errors.push(participants[i] + ': ' + e.message.slice(0, 140)));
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
const face = (p, key) => p.locator('[data-assembly][data-key="' + key + '"]');
const saveError = (tag, e) => {
  log(tag, e.message.slice(0, 130));
  run.errors.push(tag + ': ' + e.message.slice(0, 150));
};
const words = (n) => [n.key, n.title, n.body, n.label, n.owner].join(' ');
const noArt = (nodes) => nodes.map(({ art, ...p }) => p);
const sameScene = (a, b) => same(noArt(a.nodes), noArt(b.nodes)) && same(a.ids, b.ids);
const clean = (s) => !s.shapes && !s.activities && !s.captions && !s.assets && !s.nodes.length;
const everyPeer = (states) => states.every((v) => sameScene(v, states[0]));

// Permit inspecting a real shape from a different client. This is independent
// from the semantic grade. Close it before any further microphone input.
async function inspect(kind, pattern, tag, index = 0) {
  const p = pages[index],
    s = await read(p);
  const node = s.nodes.find((n) => n.kind === kind && pattern.test(words(n)));
  if (!node) return;
  const trigger = face(p, node.key).locator('[data-action=focus]');
  if (!(await trigger.isVisible())) return;
  let opened = false;
  try {
    const at = now();
    await trigger.click({ timeout: 2200 });
    opened = true;
    await p.mouse.move(48, 115);
    await all((client) =>
      client.waitForFunction((k) => window.proof.snap().detail.includes(k), node.key, { timeout: 2300 }),
    );
    const ms = Math.round(now() - at);
    run.inspections ??= [];
    run.inspections.push({ at, key: node.key, actor: participants[index], ms, shot: tag });
    await scene(tag, participants[index] + ' opens ' + node.title + '.', 2300);
  } catch (e) {
    saveError(tag, e);
  } finally {
    if (opened) {
      const active = p.locator('[data-assembly][data-full="true"] [data-action=focus]');
      if (await active.count())
        await active
          .first()
          .click({ timeout: 2200 })
          .catch((e) => saveError(tag + ' close', e));
      await p.mouse.move(48, 115);
      await sleep(620);
    }
  }
}
function target(type, nodes) {
  const only = (xs) => (xs.length === 1 ? xs[0] : null);
  if (type === 'roll') return only(nodes.filter((n) => n.kind === 'roll' && n.sides === 20 && !n.roll));
  if (type === 'toggle') {
    const goals = nodes.filter((n) => n.kind === 'goal' && !n.done);
    return (
      only(goals.filter((n) => /audit|log[ -]?book/i.test(n.title + ' ' + n.key))) ||
      only(goals.filter((n) => /audit|log[ -]?book/i.test(words(n))))
    );
  }
  const meters = nodes.filter((n) => n.kind === 'meter' && n.hp === 3 && (n.maxHp === 0 || n.maxHp === 8));
  const tied = (n) =>
    nodes.some(
      (other) =>
        (n.links.includes(other.key) || other.links.includes(n.key)) &&
        /jules|taco/i.test(other.title + ' ' + other.owner),
    );
  return (
    only(meters.filter((n) => /taco|jules/i.test(n.title + ' ' + n.owner + ' ' + n.key))) ||
    only(meters.filter(tied))
  );
}
async function interact(type, index) {
  const peer = pages[index],
    a = await read(peer);
  const node = target(type, a.nodes);
  const attempt = {
    type,
    actor: participants[index],
    at: now(),
    key: node?.key || null,
    passed: false,
    synced: false,
    ms: null,
  };
  run.actions.push(attempt);
  try {
    if (!node) throw Error('Missing or ambiguous target for ' + type);
    const control = face(peer, node.key).locator('[data-game-action="' + type + '"]:visible');
    if (!(await control.count())) throw Error('No ' + type + ' control for ' + node.title);
    const at = now();
    attempt.at = at;
    await control.first().click({ timeout: 2400 });
    await peer.mouse.move(50, 100);
    const samples = await all(async (p) => {
      const receipt = await p.waitForFunction(
        ({ key, type, at, prior }) => {
          const ok = (n) =>
            n &&
            (type === 'roll'
              ? n.roll > 0 && n.roll <= n.sides
              : type === 'toggle'
                ? n.done
                : n.hp === prior + 1);
          const f = window.proof.frames.find(
            (v) => v.store >= at && v.visible.includes(key) && ok(v.nodes.find((s) => s.key === key)),
          );
          return f?.at ?? false;
        },
        { key: node.key, type, at, prior: node.hp },
        { timeout: 4600 },
      );
      const painted = await receipt.jsonValue();
      await receipt.dispose();
      return { painted, state: await read(p) };
    });
    const changed = samples[0].state.nodes.find((n) => n.key === node.key);
    const frames = samples.map((s) => Math.round(s.painted - at));
    const synced = everyPeer(samples.map((s) => s.state));
    Object.assign(attempt, {
      roll: changed?.roll,
      hp: changed?.hp,
      done: changed?.done,
      ms: Math.max(...frames),
      frames,
      synced,
      passed: synced,
    });
    const detail =
      type === 'roll'
        ? 'rolls a ' + changed.roll + ' on the d20'
        : type === 'toggle'
          ? 'checks off ' + node.title
          : 'adds one sale to ' + node.title;
    await scene('peer-' + type, attempt.actor + ' ' + detail + ' in a second browser.', 2200);
  } catch (e) {
    attempt.why = e.message.slice(0, 160);
    saveError('peer-' + type, e);
    await shot('peer-' + type).catch(() => {});
  } finally {
    log('peer', type, attempt.passed, attempt.ms);
    save();
  }
}
function selectLine(n, before) {
  let [speaker, text, goal] = script[n - 1],
    file = audioFile(edition, n),
    branch = null;
  if (text === '@roll') {
    const record = run.actions.find((a) => a.type === 'roll');
    const die = before.find((node) => node.kind === 'roll' && node.key === record?.key);
    const rolled = die?.roll;
    branch =
      record?.passed && record.roll === rolled && rolled > 0 ? (rolled >= 11 ? 'high' : 'low') : 'fallback';
    if (!stories[branch] || !fs.existsSync(audioFile(branch)))
      throw Error('Missing actual roll or fallback audio. No outcome will be fabricated.');
    [speaker, text] = stories[branch];
    file = audioFile(branch);
  }
  return { n, speaker, text, goal, file, branch };
}
async function play(n) {
  const p = pages[0],
    before = (await read(p)).nodes;
  if (!(await button(p, 'Stop listening').isVisible())) throw Error('Listener disconnected before ' + n);
  const choice = selectLine(n, before);
  const wav = fs.readFileSync(choice.file),
    sha256 = createHash('sha256').update(wav).digest('hex');
  const row = { ...choice, before, sha256, begin: now() };
  log('speaking', n, row.speaker, row.branch || '');
  // Only the chosen audio crosses the microphone boundary. Never send a
  // transcript, fixture, control target, next line or grade to PRESENT.
  const span = await p.evaluate(
    async (b) => ({
      playedAt: performance.timeOrigin + performance.now(),
      ...(await window.__contextAudio.play(b)),
    }),
    wav.toString('base64'),
  );
  Object.assign(row, span);
  if (!span.lastAudible) throw Error('No microphone samples at turn ' + n);
  const delta = (t) => (Number.isFinite(t) ? Math.round(t - row.lastAudible) : null);
  const trace = () =>
    p.evaluate(
      (begin) =>
        window.proof.events.filter(
          (e) => e.at >= begin && ['caption', 'http-send', 'http-response', 'error'].includes(e.what),
        ),
      row.begin,
    );
  const submitted = (es) => es.filter((e) => e.what === 'http-send' && e.role === 'user' && e.captionId);
  const receipts = (es) => records().filter((e) => submitted(es).some((s) => s.captionId === e.id));
  while (now() < row.lastAudible + 24500) {
    const seen = await trace();
    const entries = receipts(seen);
    const caption = seen.filter((e) => e.what === 'caption').at(-1);
    if (
      entries.length &&
      entries.length >= submitted(seen).length &&
      now() - row.lastAudible > 1600 &&
      now() - entries.at(-1).end > 680 &&
      now() - (caption?.at || 0) > 1400
    )
      break;
    if (!caption && now() - row.lastAudible > 5300) break;
    await sleep(125);
  }
  const es = await trace(),
    recs = receipts(es);
  const caption = es.filter((e) => e.what === 'caption');
  const speech = submitted(es);
  // Allow a late React paint to finish, without moving its measured timestamp.
  const deadline = now() + 1200;
  let samples;
  do {
    samples = await all((c) =>
      c.evaluate((begin) => {
        const m = window.proof;
        return { current: m.snap(), frames: m.frames.filter((f) => f.store >= begin) };
      }, row.begin),
    );
    if (
      everyPeer(samples.map((s) => s.current)) &&
      samples.every((s) => s.current.visible.length === s.current.nodes.length)
    )
      break;
    await sleep(100);
  } while (now() < deadline);
  const states = samples.map((s) => s.current),
    main = states[0],
    after = main.nodes;
  const matched = grade(edition, n, before, after);
  const rendered = samples.map((s) =>
    s.frames.find((f) => sameScene(f, main) && matched.ids.every((k) => f.visible.includes(k))),
  );
  const synced = everyPeer(states);
  const held = same(noArt(before), noArt(after));
  const verified = states.every((client) => matched.ids.every((k) => client.visible.includes(k)));
  const visible = held || rendered.every(Boolean);
  const end = now(),
    t = recs.at(-1),
    frameMs = rendered.map((f) => delta(f?.at));
  const ms = {
    firstCaption: delta(caption[0]?.at),
    lastCaption: delta(caption.at(-1)?.at),
    submitted: delta(speech[0]?.at),
    planning: delta(recs[0]?.t),
    model: delta(t?.model),
    provider: t?.model ? Math.round(t.model - t.t) : null,
    connector: t?.ticket ? t.begin - t.model : null,
    commit: delta(t?.end),
    store: delta(rendered[0]?.store),
    frame: frameMs[0],
    peerFrame: frameMs[1],
    thirdFrame: frameMs[2],
    frameMs,
    both: !held && frameMs.every(Number.isFinite) ? Math.max(...frameMs) : null,
  };
  const passed = !!(
    matched.ok &&
    verified &&
    visible &&
    synced &&
    speech.length &&
    recs.length === speech.length &&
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
    allVisibleKeys: states.map((v) => v.visible),
    clientShapes: states.map((v) => v.shapes),
  };
  run.steps.push(score);
  save();
  await shot('turn-' + n);
  log(n, passed ? 'PASS' : 'MISS', matched.why, ms.both, JSON.stringify(changed), score.caption.slice(0, 70));
  await sleep(400);
  if (edition === 'ocean') {
    if (n === 5) await interact('roll', 1);
    if (n === 7) await inspect('item', /buoy|float/i, 'buoy', 2);
    if (n === 10) await inspect('meter', /oxygen|air/i, 'oxygen');
  } else if (edition === 'trucks') {
    if (n === 4) await inspect('meter', /taco|jules/i, 'taco', 2);
    if (n === 6) await interact('increment', 1);
    if (n === 8) await inspect('meter', /noodle|theo/i, 'noodle');
  } else {
    if (n === 6) await inspect('clue', /scarf|orange/i, 'scarf', 2);
    if (n === 8) await interact('toggle', 1);
    if (n === 10) await inspect('clue', /wool|cart/i, 'wool');
  }
}
async function waitForArt() {
  const start = now();
  let clients,
    url,
    ready = false,
    states;
  do {
    states = await all((p) => p.evaluate(() => ({ current: window.proof.snap(), art: window.proof.art })));
    url = states[0].current.nodes.find((n) => n.kind === 'motion')?.art ?? null;
    clients = states.map((s) => s.art.find((a) => a.url === url)?.at ?? null);
    ready = !!url && states.every((s) => s.current.art.includes(url));
    if (ready || now() - start >= 25000) break;
    await sleep(265);
  } while (!ready);
  run.art = {
    url,
    at: clients[0],
    ready,
    clients,
    waitMs: Math.round(now() - start),
    allAt: clients.every(Number.isFinite) ? Math.max(...clients) : null,
  };
  save();
  if (ready) {
    await scene('art', 'All three players can see the artwork on the board.', 1100);
    await inspect('motion', /./, 'board', 0);
  } else await shot('art-unconfirmed');
  log('art', ready, run.art.waitMs);
}
try {
  for (let i = 0; i < participants.length; i++) await launch(i);
  const initials = await snapshot();
  run.initials = initials;
  [run.initial, run.peerInitial, run.thirdInitial] = initials;
  save();
  if (!initials.every(clean)) throw Error('A client did not start empty');
  await scene('empty', 'Three players join a new room.', 1150);
  await startVoice();
  run.start = now();
  run.beforeSpeechAll = await snapshot();
  run.beforeSpeech = run.beforeSpeechAll[0];
  save();
  if (!run.beforeSpeechAll.every(clean)) throw Error('Unexpected input before the first word');
  for (let i = 1; i <= script.length; i++) await play(i);
  run.end = now();
  await button(pages[0], 'Stop listening').click();
  await sleep(620);
  await waitForArt();
  const final = await snapshot();
  run.final = final[0];
  run.finals = final;
  run.finalMatch = final.every((v) => same(v.nodes, run.final.nodes) && same(v.ids, run.final.ids));
  await scene('final', 'Final canvas after all turns.', 2550);
  run.reloads = [];
  for (const [i, peer] of pages.slice(1).entries()) {
    await peer.reload();
    await view(peer);
    await sleep(990);
    const other = await read(peer);
    run.reloads.push({
      actor: participants[i + 1],
      match:
        same(other.nodes, run.final.nodes) &&
        same(other.ids, run.final.ids) &&
        other.captions === run.final.captions,
      visible: other.visible,
      art: other.art,
    });
    await shot(i ? 'reload-third' : 'reload', peer);
  }
  run.reload = run.reloads.every((r) => r.match);
  run.status = 'complete';
  log('complete', run.final.shapes, run.finalMatch, run.reload);
} catch (e) {
  run.status = 'failed';
  run.error = e.message.slice(0, 450);
  await shot('failure').catch(() => {});
  log('FAILED', run.error);
  process.exitCode = 1;
} finally {
  // Stop recording the first context before closing the two peers. The epoch
  // estimate is based on the main recording length alone.
  run.videoEnd = now();
  save();
  for (const c of cs) await c.close().catch(() => {});
  if (video && fs.existsSync(await video.path())) fs.renameSync(await video.path(), dir + '/raw.webm');
  await browser.close();
  save();
}
