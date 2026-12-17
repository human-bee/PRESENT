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

process.chdir(dirname(fileURLToPath(import.meta.url)));
const [edition, tool, port, label = 'run1'] = process.argv.slice(2);
if (
  !/^[abc]$/.test(edition) ||
  tool !== 'mixed' ||
  !/^\d{4,5}$/.test(port) ||
  !/^[a-zA-Z0-9_-]+$/.test(label)
)
  throw Error('node challenge.mjs a|b|c mixed <port> <label>');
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
const agenda = JSON.parse(readFileSync('challenge.json'))[tool];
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
const selector = '[data-debate-edition]';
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
  goal: agenda.map((s) => s.goal),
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
  await p.evaluate(installMixed);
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
// Additional observer for four objects on the same canvas. Install instead of
// the single-widget store observer, retaining transport and audio recording.
function installMixed() {
  const m = window.proof,
    ed = window.__presentEditor;
  const stamp = () => performance.timeOrigin + performance.now();
  const selector = {
    timer: '[data-testid="agenda-timer"]',
    poll: '[data-testid="poll"]',
    debate: '[data-debate-edition]',
  };
  const keyOf = (s) =>
    s.props.kind === 'timer'
      ? 'timer'
      : s.props.data?.state?.poll
        ? 'poll'
        : s.props.data?.capability === 'activity-stage'
          ? 'debate'
          : 'other';
  const all = () => ed.getCurrentPageShapes().sort((a, b) => a.id.localeCompare(b.id));
  const targets = (k) => all().filter((s) => keyOf(s) === k);
  const get = (s, k) => document.getElementById(s.id)?.querySelector(selector[k]);
  m.state = () => {
    const arr = all();
    const timers = targets('timer').map((s) => {
      const { durationMs, remainingMs, endsAt, agenda } = s.props.data;
      return { id: s.id, title: s.props.title, durationMs, remainingMs, endsAt, agenda: agenda ?? null };
    });
    const p = targets('poll')[0],
      d = targets('debate')[0];
    const px = p?.props.data.state;
    const a =
      d &&
      ed.store
        .get('document:document')
        ?.meta?.present?.roomOS?.activities?.find((r) => r.id === d.props.data.activityId);
    return {
      ids: arr.map((s) => s.id),
      timers,
      poll: px
        ? {
            id: p.id,
            question: px.question,
            options: px.options,
            closed: px.closed,
            endsAt: px.endsAt ?? null,
            votes: Object.fromEntries(
              Object.entries(px)
                .filter(([k, v]) => k.startsWith('vote:') && typeof v === 'number')
                .sort(),
            ),
          }
        : null,
      debate: a
        ? {
            id: d.id,
            topic: a.topic,
            ambient: a.ambient,
            autoResearch: a.autoResearch,
            claims: a.claims.map((c) => [c.id, c.text, c.version, c.sideId, c.review]),
            scores: a.sides.map((s) => s.manualScore ?? 0),
            crossing: a.crossing ?? null,
          }
        : null,
    };
  };
  m.visual = () => {
    const widgets = all().map((s) => {
      const kind = keyOf(s),
        el = get(s, kind),
        r = el?.getBoundingClientRect();
      const visible = !!r && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
      return {
        id: s.id,
        kind,
        visible,
        ...el?.dataset,
        votes: el
          ? [...el.querySelectorAll('[data-votes]')].map((e) => [e.dataset.optionIndex, +e.dataset.votes])
          : [],
      };
    });
    return { visible: widgets.length === 4 && widgets.every((x) => x.visible), widgets };
  };
  m.matched = (s, vs) => {
    const visible = vs.widgets;
    for (const t of s.timers) {
      const v = visible.find((v) => v.id === t.id);
      if (!v?.visible || v.durationMs != t.durationMs || v.running !== String(!!t.endsAt)) return false;
    }
    if (s.poll) {
      const p = visible.find((v) => v.id === s.poll.id);
      if (
        !p?.visible ||
        p.question !== s.poll.question ||
        p.closed !== String(s.poll.closed) ||
        p.total != Object.keys(s.poll.votes).length ||
        p.votes.length !== s.poll.options.length ||
        p.votes.some(([i, n]) => n !== Object.values(s.poll.votes).filter((v) => v === Number(i)).length)
      )
        return false;
    }
    if (s.debate) {
      const d = visible.find((v) => v.id === s.debate.id);
      if (
        !d?.visible ||
        d.forScore != s.debate.scores[0] ||
        d.againstScore != s.debate.scores[1] ||
        d.claims != s.debate.claims.length
      )
        return false;
    }
    return true;
  };
  m.center = (kind = 'all') => {
    const objs = kind === 'all' ? all() : targets(kind);
    const boxes = objs.map((s) => ed.getShapePageBounds(s.id)).filter(Boolean);
    if (!boxes.length) return;
    const x = Math.min(...boxes.map((b) => b.x)),
      y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - x,
      h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
    const z = Math.min(1.2, (innerWidth - 140) / w, (innerHeight - 286) / h);
    ed.setCamera({ x: innerWidth / 2 / z - x - w / 2, y: (innerHeight / 2 - 47) / z - y - h / 2, z });
  };
  m.arrange = () => {
    // Layout only. Widget content and commands always come from the real UI.
    const five = targets('timer').find((s) => s.props.data.durationMs === 300000);
    const fifteen = targets('timer').find((s) => s.props.data.durationMs === 900000);
    const poll = targets('poll')[0],
      debate = targets('debate')[0];
    const firstY = Math.max(five.props.h, fifteen.props.h) + 38;
    const width = poll.props.w + debate.props.w + 38;
    const gap = (width - five.props.w - fifteen.props.w) / 3;
    const places = [
      [five, gap, 0],
      [fifteen, gap * 2 + five.props.w, 0],
      [poll, 0, firstY + (debate.props.h - poll.props.h) / 2],
      [debate, poll.props.w + 38, firstY],
    ];
    ed.updateShapes(places.map(([s, x, y]) => ({ id: s.id, type: s.type, x, y })));
    ed.selectNone();
    m.center();
  };
  const note = (what, state, extra) => m.events.push({ at: stamp(), what, state, ...extra });
  let signature = '';
  const watch = () => {
    const state = m.state(),
      sig = JSON.stringify(state);
    if (signature === sig) return;
    signature = sig;
    note('store', state);
    const deadline = stamp() + 1300;
    function sample() {
      if (sig !== signature) return;
      const v = m.visual(),
        ok = m.matched(state, v);
      if (!ok && stamp() < deadline) {
        requestAnimationFrame(sample);
        return;
      }
      requestAnimationFrame(() => {
        if (sig === signature) note(ok ? 'frame' : 'unverified-frame', state, { visual: v });
      });
    }
    requestAnimationFrame(sample);
  };
  ed.store.listen(watch, { scope: 'document' });
  watch();
}
async function prepareSelection(n) {
  const p = pages[0];
  if (n === 2) {
    const timer = p.locator('[id="' + run.five + '"] [data-testid="agenda-timer"]');
    const bar = timer.locator('xpath=ancestor::*[starts-with(@id,"shape:")][1]').locator('.widget-title-bar');
    const at = now();
    await bar.click();
    const selected = await p.evaluate(() => window.__presentEditor.getSelectedShapeIds());
    if (selected.length !== 1 || selected[0] !== run.five)
      throw Error('Five-minute timer selection not confirmed');
    run.selection = { at, selected };
    await sleep(1600);
  } else if (n === 3 || n === 5 || n === 7) {
    await p.keyboard.press('Escape');
    await p.evaluate(() => {
      window.__presentEditor.selectNone();
    });
    await sleep(1550);
  }
}
async function setup() {
  const [main, peer] = pages;
  const add = async (label) => {
    await button(main, 'Add to room').click();
    await button(main, label).first().click();
    await sleep(400);
  };
  await add(/^(A moment|Timer|Agenda timer)\b/);
  await labelOf(main, 'Timer duration').selectOption('900000');
  await matchBoth((s) => s.timers[0]?.durationMs === 900000, 'first timer');
  await add(/^(A moment|Timer|Agenda timer)\b/);
  await matchBoth(
    (s) => s.timers.length === 2 && s.timers.some((t) => t.durationMs === 300000),
    'second timer',
  );
  await add(/^(A question|Poll|Live poll)\b/);
  const poll = main.locator('[data-testid="poll"]');
  await button(poll, 'Edit poll').click();
  await button(poll, 'River crossing').click();
  await button(poll, 'Save poll').click();
  await matchBoth((s) => s.poll?.options?.[1] === 'Electric ferry', 'crossing preset');
  await add(/^Debate\b/);
  const shell = main.locator('.room-activity-debate').first();
  const topic = 'How should we cross the river?';
  await button(shell, 'Adapt activity').click();
  await labelOf(shell, 'Room topic').fill(topic);
  await labelOf(shell, 'Follow the conversation').uncheck();
  await labelOf(shell, 'Bring in sources automatically').uncheck();
  await button(shell, 'Save adaptation').click();
  await matchBoth((s) => s.debate?.topic === topic && !s.debate.ambient && !s.debate.autoResearch, 'debate');
  await sleep(380);
  await main.evaluate(() => window.proof.arrange());
  await sleep(450);
  await both(center);
  await sleep(250);
  const before = await state(main);
  run.five = before.timers.find((t) => t.durationMs === 300000).id;
  const other = peer.locator('[data-testid="poll"]');
  const at = now();
  await button(other, 'Vote for Electric ferry').click();
  if (edition === 'c') await button(other, 'Confirm vote').click();
  await matchBoth((s) => Object.values(s.poll.votes)[0] === 1, 'peer vote');
  await peer.mouse.move(58, 250);
  await sleep(510);
  run.initial = await state(main);
  run.initialVisual = await both((p) => p.evaluate(() => window.proof.visual()));
  const source = (await traces()).map(
    (t) => t.find((e) => e.what === 'frame' && e.at >= at && same(e.state, run.initial))?.at ?? null,
  );
  run.human = {
    actor: 'Riley',
    action: 'Riley votes for the ferry beside two timers and a debate.',
    at,
    before,
    after: run.initial,
    frames: source,
    passed: source.every(Boolean) && !same(before, run.initial),
  };
  await shot('ready');
  await shot('peer-ready', peer);
  if (!run.human.passed)
    throw Error('Verify every widget was visible in both clients after the human action');
  if (!live) {
    await prepareSelection(2);
    await shot('selected');
    await prepareSelection(3);
  }
  log(
    'setup',
    run.human.passed,
    source.map((t) => Math.round(t - at)),
  );
  save();
}
const mutations = (before, after) => {
  const changed = [];
  for (const t of before.timers)
    if (
      !same(
        t,
        after.timers.find((u) => u.id === t.id),
      )
    )
      changed.push('timer:' + t.durationMs);
  for (const k of ['poll', 'debate', 'ids']) if (!same(before[k], after[k])) changed.push(k);
  return changed;
};
function expected(run, row) {
  const { before: b, after: a, n } = row;
  const initial = run.initial;
  const timer = (s) => s.timers.find((t) => t.id === run.five);
  const changed = mutations(b, a);
  const invariant =
    same(initial.ids, a.ids) &&
    same(
      initial.timers.filter((t) => t.id !== run.five),
      a.timers.filter((t) => t.id !== run.five),
    ) &&
    !!timer(a) &&
    timer(a).durationMs === 300000 &&
    same(a.poll?.options, initial.poll.options) &&
    a.poll?.question === initial.poll.question &&
    a.debate?.topic === initial.debate.topic;
  if (!invariant) return { ok: false, parts: { invariant: false } };
  if (row.ambiguous) return { ok: changed.length === 0, parts: { unchanged: changed.length === 0 } };
  const t = timer(a),
    old = timer(b);
  if (n === 2) {
    const start =
      !!t.endsAt &&
      !old.endsAt &&
      t.remainingMs === old.remainingMs &&
      Math.abs(t.endsAt - old.remainingMs - row.lastAudible) < 20000;
    return { ok: start && changed.length === 1, parts: { start } };
  }
  if (n === 4) {
    const peer = Object.keys(initial.poll.votes)[0],
      votes = a.poll.votes;
    const own = Object.keys(votes).filter((k) => k !== peer);
    const ballot =
      own.length === 1 &&
      votes[own[0]] === 0 &&
      votes[peer] === 1 &&
      !a.poll.closed &&
      !same(votes, b.poll.votes);
    return { ok: ballot && changed.length === 1, parts: { ballot } };
  }
  if (n === 6) {
    const score =
      a.debate.scores[1] === 7 &&
      b.debate.scores[1] !== 7 &&
      same(a.debate, { ...b.debate, scores: [b.debate.scores[0], 7] });
    return { ok: score && changed.length === 1, parts: { score } };
  }
  const pause = !!old.endsAt && !t.endsAt && t.remainingMs > 0 && t.remainingMs < old.remainingMs;
  const close = !b.poll.closed && same(a.poll, { ...b.poll, closed: true });
  const score =
    a.debate.scores[0] === 8 &&
    b.debate.scores[0] !== 8 &&
    same(a.debate, { ...b.debate, scores: [8, b.debate.scores[1]] });
  return { ok: pause && close && score && changed.length === 3, parts: { pause, close, score } };
}
function summarize(run, row, trace) {
  const { begin, end, lastAudible, before, after, peer } = row;
  const [events, peerEvents] = trace.map((xs) => xs.filter((x) => x.at >= begin && x.at <= end));
  const filter = (what) => events.filter((e) => e.what === what);
  const first = (what) => filter(what)[0];
  const since = (e) => (e?.at == null ? null : Math.round(e.at - lastAudible));
  const response = filter('reply')
    .map((e) => e.part)
    .join('')
    .trim();
  const captions = filter('caption'),
    caption = captions
      .map((e) => e.part)
      .join('')
      .trim();
  const requests = filter('http-send').filter((m) => m.route === '/api/voice/tool');
  const allIds = new Set(requests.map((m) => m.id));
  const call = filter('function').find((x) => allIds.has(x.id)) || first('function');
  const sound = filter('agent-audio').find((x) => x.enabled);
  const state = expected(run, row),
    synced = same(after, peer);
  const observed = filter('store');
  const logChanges = (list) =>
    list
      .filter((e) => e.what === 'store')
      .map((e, i, arr) => ({
        at: since(e),
        changed: mutations(i ? arr[i - 1].state : before, e.state),
      }));
  const trajectory = logChanges(events),
    peerTrajectory = logChanges(peerEvents);
  const noMutation = !trajectory.length && !peerTrajectory.length;
  const finalDisplay = row.paint.every(Boolean);
  const matched = state.ok && synced;
  const finalMark = (list, what) =>
    !row.ambiguous && matched ? list.find((e) => e.what === what && same(e.state, after)) : null;
  const store = finalMark(events, 'store'),
    frame = finalMark(events, 'frame'),
    peerFrame = finalMark(peerEvents, 'frame');
  const ms = {
    firstCaption: since(captions[0]),
    lastCaption: since(captions.at(-1)),
    delegate: since(first('session.delegation.created')),
    model: since(call),
    dispatch: since(requests[0]),
    http: since(filter('http-response').find((m) => allIds.has(m.id))),
    returned: since(first('tool-return')),
    store: since(store),
    frame: since(frame),
    peerFrame: since(peerFrame),
    audio: sound ? Math.round(sound.signal - lastAudible) : null,
    firstChange: since(observed[0]),
  };
  // Asking for a choice is different from staying silent, merely denying the
  // action, or saying it succeeded. Retain the actual speech for human review.
  const named = {
    timer: /timer|clock|minute|which|\b5\b|\b15\b|which one/i,
    poll: /bridge|pedestrian|bicycle|bike|cycl|which|option/i,
    debate: /side|score|for or against|favor|oppose|which|team/i,
  }[row.kind];
  const question =
    /\?|\b(which|clarify|specify|do you mean|would you|could you|should I|tell me|let me know|choose|did you|I need to know)\b/i.test(
      response,
    );
  const asked = !!(row.ambiguous && question && named?.test(response));
  const held = !!(row.ambiguous && matched && noMutation && finalDisplay && caption);
  const announced = !!sound;
  const counts = trajectory.flatMap((e) => e.changed);
  const clean =
    counts.length === new Set(counts).size &&
    peerTrajectory.flatMap((e) => e.changed).every((k) => counts.includes(k));
  const passed = row.ambiguous
    ? held && asked && announced
    : !!(matched && finalDisplay && frame && peerFrame && clean);
  return {
    ...row,
    ms,
    matched,
    passed,
    heldAndAsked: held && asked && announced,
    parts: state.parts,
    synced,
    finalDisplay,
    held,
    asked,
    clarification: row.ambiguous
      ? held
        ? announced
          ? asked
            ? 'asked'
            : 'other reply'
          : 'silent'
        : 'unexpected change or missing input'
      : null,
    mutations: observed.length,
    changed: mutations(before, after),
    trajectory,
    peerTrajectory,
    requests,
    calls: filter('function'),
    returns: filter('tool-return'),
    errors: filter('error'),
    responses: events.filter((e) =>
      ['response.completed', 'response.failed', 'response.incomplete', 'response.cancelled'].includes(e.what),
    ),
    usage: filter('session.usage.updated'),
    caption,
    reply: response,
    audible: announced,
  };
}
async function startVoice() {
  const p = pages[0];
  await button(p, 'Start listening').click({ button: 'right' });
  await button(p, 'Microphone device').click();
  await button(p, 'PRESENT synthetic microphone').click();
  await expect(labelOf(p, 'Microphone identity')).toHaveValue('personal');
  await button(p, 'Talk with me').click();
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
async function turn(n) {
  const p = pages[0],
    lineText = agenda[n - 1];
  await prepareSelection(n);
  const selection = await p.evaluate(() => window.__presentEditor.getSelectedShapeIds());
  if (!(await button(p, 'Stop listening').isVisible())) throw Error('Listener disconnected before ' + n);
  const file = 'audio/' + tool + '-' + n + '.wav';
  const bytes = readFileSync(file);
  const before = await state(p);
  const row = {
    n,
    ...lineText,
    selection,
    mode: 'conversation',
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
  const deadline = span.lastAudible + (n === 7 ? 22500 : 15500);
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
      !info.busy &&
      since >= (n === 7 ? 8600 : row.ambiguous ? 5300 : 3700) &&
      now() - info.last > 1800 &&
      info.reply &&
      (row.ambiguous || info.change || since > 9000)
    )
      break;
    await sleep(140);
  }
  await both(center);
  await sleep(220);
  await shot('turn-' + n);
  row.paint = await both((q) =>
    q.evaluate(() => window.proof.matched(window.proof.state(), window.proof.visual())),
  );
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
    await sleep(1800);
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
