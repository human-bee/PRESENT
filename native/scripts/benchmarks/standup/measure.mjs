import { chromium, expect } from '@playwright/test';
import { readFileSync, existsSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { installSyntheticMicrophone } from './tests/live/context-audio-fixture.mjs';
import { names, agenda } from './.schedule.mjs';
import { writeDurableFile } from './server/durable-file.ts';
import { randomBytes } from 'node:crypto';
const now = () => performance.timeOrigin + performance.now();
const live = process.env.PRESENT_LIVE_ROOMOS === '1';
const src = JSON.parse(readFileSync('../proof/meeting.json'));
const id = live ? src.roomId : randomBytes(16).toString('hex'),
  base = 'http://127.0.0.1:4360',
  path = base + '/r/' + id;
if (!live) throw Error('Run from scripts/benchmarks/standup/run.mjs with a dedicated server.');
const proof = '../proof';
mkdirSync(proof, { recursive: true, mode: 0o700 });
const budget = proof + '/budget.json';
if (live && existsSync(proof + '/start.json')) throw Error('This run already started.');
function reserve() {
  if (!live) throw Error('No opt-in');
  const booked = existsSync(budget) ? JSON.parse(readFileSync(budget)) : { sessions: 0 };
  if (booked.sessions >= 14) throw Error('Voice budget exhausted');
  writeDurableFile(budget, JSON.stringify({ sessions: booked.sessions + 1 }));
}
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
  pages = [],
  errors = [];
let start = 0;
const logs = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const btn = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
function observe(name) {
  if (self !== top) return;
  localStorage.setItem('present:name', name);
  const ts = () => performance.timeOrigin + performance.now();
  window.marks = [];
  const push = (what, info = {}) => window.marks.push({ at: ts(), what, ...info });
  navigator.mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'fixture', label: 'PRESENT synthetic microphone', groupId: 'studio' },
  ];
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (label, options) {
    const c = create.call(this, label, options);
    if (label !== 'oai-events') return c;
    c.addEventListener('message', (m) => {
      try {
        let v = JSON.parse(m.data),
          e = v.event ?? v,
          t = e.type;
        if (t === 'session.started')
          push(t, { model: v.session.model, agent: v.session.delegation?.responses?.model });
        else if (t === 'response.output_item.done' && e.item?.type === 'function_call')
          push('function', { action: JSON.parse(e.item.arguments).action, id: e.item.call_id });
        else if (t === 'response.completed')
          push(t, { model: e.response?.model, tier: e.response?.service_tier });
        else if (t === 'session.input_transcript.delta') push('caption', { part: v.delta });
        else if (!/delta/.test(t)) push(t);
      } catch {}
    });
    const send = c.send.bind(c);
    c.send = (payload) => {
      try {
        const m = JSON.parse(payload);
        if (m.item?.type === 'function_call_output')
          push('tool-return', { id: m.item.call_id, failed: !!JSON.parse(m.item.output).error });
      } catch {}
      return send(payload);
    };
    return c;
  };
  const fetch0 = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const route = new URL(args[0]?.url ?? args[0], location.href).pathname;
    const op = String(args[1]?.method || 'GET');
    if (op === 'GET' || !route.startsWith('/api') || route.endsWith('heartbeat')) return fetch0(...args);
    let b;
    try {
      b = JSON.parse(args[1]?.body);
    } catch {}
    const key = crypto.randomUUID();
    push('http-send', { route, tool: b?.name, id: b?.callId, key });
    const res = await fetch0(...args);
    push('http-response', { route, code: res.status, id: b?.callId, key });
    return res;
  };
  window.startWatcher = () => {
    const editor = window.__presentEditor;
    window.shapes = () =>
      editor
        .getCurrentPageShapes()
        .map((sh) => ({
          id: sh.id,
          type: sh.type,
          sub: sh.props.kind ?? sh.props.geo,
          cap: sh.props.data?.capability,
          app: sh.props.data?.toolName,
        }));
    editor.store.listen(
      ({ changes, source }) => {
        const rows = [
          ...Object.values(changes.added),
          ...Object.values(changes.updated).map((pair) => pair[1]),
        ].filter((v) => v.typeName === 'shape');
        for (const s of rows) {
          const info = {
            id: s.id,
            type: s.type,
            sub: s.props.kind ?? s.props.geo,
            cap: s.props.data?.capability,
            app: s.props.data?.toolName,
            source,
          };
          push('store', info);
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              const el = document.querySelector('[data-shape-id="' + CSS.escape(s.id) + '"]');
              if (!el) return;
              const box = el.getBoundingClientRect();
              push('frame', {
                ...info,
                inView: box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth,
              });
            }),
          );
        }
      },
      { scope: 'document' },
    );
  };
  window.showShape = (arg) => {
    const ed = window.__presentEditor;
    const s = window.shapes().find((x) => x.app === arg || x.cap === arg || x.sub === arg || x.id === arg);
    const b = arg === 'all' ? ed.getCurrentPageBounds() : s ? ed.getShapePageBounds(s.id) : null;
    if (!b) return false;
    const z = Math.min(1.12, (innerWidth - 370) / Math.max(b.w, 1), (innerHeight - 355) / Math.max(b.h, 1));
    ed.setCamera({
      x: (innerWidth - 55) / 2 / z - b.center.x,
      y: (innerHeight - 54) / 2 / z - b.center.y,
      z,
    });
    return true;
  };
}
const recordTime = now();
async function connect(i) {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    ...(i === 0 && live ? { recordVideo: { dir: proof, size: { width: 1280, height: 800 } } } : {}),
  });
  clients[i] = ctx;
  await ctx.addInitScript(installSyntheticMicrophone);
  await ctx.addInitScript(observe, names[i]);
  await ctx.route('**/api/voice/session?**', (route) => {
    try {
      reserve();
      return route.continue();
    } catch {
      return route.abort();
    }
  });
  const page = await ctx.newPage();
  pages[i] = page;
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => errors.push([i, now(), e.message.slice(0, 150)]));
  await page.goto(path);
  await page.waitForFunction(
    () => window.__presentEditor && document.querySelector('.room-status .online'),
    undefined,
    { timeout: 18000 },
  );
  await page.evaluate(() => window.startWatcher());
  const joinAt = now();
  await btn(page, 'Start listening').click({ button: 'right' });
  await btn(page, 'Microphone device').click();
  await btn(page, 'PRESENT synthetic microphone').click();
  await btn(page, 'Close transcript').click();
  await btn(page, 'Turn microphone on').click();
  await expect(btn(page, 'Turn microphone off')).toBeVisible({ timeout: 17000 });
  logs('call joined', names[i], Math.round(now() - joinAt));
}
const stats = async (p) =>
  await p.evaluate(async () => {
    const peers = [];
    for (const pc of window.__contextPeers.filter((pc) => pc.connectionState === 'connected')) {
      const stats = Array.from((await pc.getStats()).values());
      peers.push(
        stats.filter((x) => x.type === 'inbound-rtp' && x.kind === 'audio').map((s) => s.bytesReceived),
      );
    }
    return { peers, shapes: window.shapes(), people: document.querySelectorAll('.people .person').length };
  });
const show = async (p, kind) => p.evaluate((k) => window.showShape(k), kind);
const all = async () => Promise.all(pages.map((p) => show(p, 'all')));
const kindFor = {
  check: 'standup',
  task: 'kanban',
  status: 'kanban',
  summary: 'brief',
  decision: 'brief',
  filter: 'linear_board',
};
const frames = {
  standup: ['Standup check-in MCP App', 'MCP App view'],
  linear_board: ['Linear issues MCP App', 'MCP App view'],
  kanban: ['Task board'],
  brief: ['Meeting brief'],
};
const frame = (p, k) => frames[k].reduce((f, name) => f.frameLocator('iframe[title="' + name + '"]'), p);
const sound = async (p, sec) =>
  p.evaluate(
    (w) => window.__contextAudio.play(w),
    readFileSync('../audio/' + sec + '.wav').toString('base64'),
  );
async function enter(p) {
  await p.getByRole('button', { name: '◈ Activities', exact: true }).click();
  await p
    .locator('.activity-template-grid button')
    .filter({ has: p.getByText('Standup', { exact: true }) })
    .click();
  const dialog = p.getByRole('dialog', { name: 'Standup room' });
  await dialog.getByRole('button', { name: 'Adapt activity', exact: true }).click();
  await dialog.getByLabel('Room topic', { exact: true }).fill('Canvas stability · release standup');
  await dialog.getByLabel('Follow the conversation', { exact: true }).uncheck();
  await btn(dialog, 'Save adaptation').click();
  await btn(p, 'Back to canvas ↙').click();
}
async function add(p, title) {
  await btn(p, 'Add to room').click();
  if (title === 'Meeting brief') await p.getByText('More instruments', { exact: true }).click();
  await btn(p, new RegExp('^' + title)).click();
}
async function linear(p, row) {
  await btn(p, 'Add to room').click();
  await btn(p, /^Connected app Choose/).click();
  await btn(p, 'Linear issues via Codex').click();
  const box = p.getByRole('region', { name: 'Linear issue lookup' });
  await box.getByRole('searchbox').fill(src.query);
  row.lookup = now();
  const result = p.waitForResponse((r) => r.url().endsWith('/codex-linear/lookup'), { timeout: 24000 });
  await btn(box, 'Look up issues').click();
  const res = await result;
  row.lookupResponse = now();
  row.count = (await res.json()).items?.length;
  await btn(box, 'Add issue board to canvas').waitFor({ timeout: 8000 });
  row.lookupVisible = now();
  row.input = now();
  await btn(box, 'Add issue board to canvas').click();
}
async function emit(p, row) {
  const [sec, person, k, t, arg, block] = row.step;
  const kind = kindFor[k];
  let f;
  if (kind) {
    await show(p, kind);
    await delay(260);
    f = frame(p, kind);
  }
  if (['check', 'summary', 'decision'].includes(k) && live) {
    row.spoken = await sound(p, sec);
  }
  if (k === 'check') {
    for (const [field, txt] of Object.entries({
      'Your name': names[person],
      Yesterday: t,
      Next: arg,
      'Blocked by': block,
    }))
      await f.getByLabel(field).fill(txt);
  }
  if (k === 'task') {
    await f.locator('#new-task').fill(t);
    await f.locator('#new-owner').fill(arg);
  }
  if (k === 'decision') await f.getByLabel('New decision', { exact: true }).fill(t);
  if (k === 'voice') {
    if (arg === 'pause' || arg === 'start') await Promise.all(pages.map((q) => show(q, 'timer')));
    if (block === 'mobile' || arg === 'ellipse')
      await p.evaluate(() => {
        const ed = window.__presentEditor;
        const sh = window
          .shapes()
          .filter((s) => s.type === 'draw')
          .at(-1);
        if (sh) {
          window.showShape(sh.id);
          ed.select(sh.id);
        }
      });
    row.cold = now();
    if (await btn(p, 'Start listening').isVisible()) await btn(p, 'Start listening').click();
    await p.waitForFunction(() => window.marks.some((m) => m.what === 'session.started'), undefined, {
      timeout: 17000,
    });
    row.ready = now();
    if (await btn(p, 'Close transcript').isVisible()) await btn(p, 'Close transcript').click();
    await delay(350);
    row.spoken = await sound(p, sec);
    row.input = row.spoken.lastAudible;
    return;
  }
  if (k === 'draw') {
    await all();
    const target = await p.evaluate(() => {
      const ed = window.__presentEditor,
        b = ed.getCurrentPageBounds();
      const point = { x: b.maxX + 110, y: b.center.y };
      ed.setCamera({ x: 386 - point.x, y: 402 - point.y, z: 1 });
      return point;
    });
    row.anchor = target;
    await delay(300);
    await p.getByTestId('tools.draw').click();
    await p.mouse.move(340, 402);
  }
  row.input = now();
  switch (k) {
    case 'launch':
      await enter(p);
      break;
    case 'add':
      await add(p, t);
      break;
    case 'check':
      await btn(f, 'Share update').click();
      break;
    case 'task':
      await f.locator('#new-owner').press('Enter');
      break;
    case 'status': {
      const labels = f.getByLabel('Task title', { exact: true });
      let found = -1;
      for (let i = 0; i < (await labels.count()); i++)
        if ((await labels.nth(i).inputValue()) === t) found = i;
      if (found < 0) throw Error('Missing task');
      const picker = f.getByLabel('Task status', { exact: true }).nth(found);
      row.input = now();
      await picker.selectOption(arg);
      break;
    }
    case 'decision':
      await f.getByLabel('New decision', { exact: true }).press('Enter');
      break;
    case 'summary':
      await f.getByLabel('Meeting summary').fill(t);
      break;
    case 'linear':
      await linear(p, row);
      break;
    case 'filter': {
      const picker = f.getByLabel('Filter by issue status');
      const count = await picker.locator('option').count();
      if (count < 2) throw Error('Missing status options');
      row.input = now();
      await picker.selectOption({ index: sec < 700 ? 1 : 0 });
      row.localRows = await f.locator('article').count();
      row.localEnd = now();
      break;
    }
    case 'draw': {
      await p.mouse.down();
      for (let i = 0; i <= 22; i++) {
        const a = (i / 22) * Math.PI * 2;
        await p.mouse.move(386 - 46 * Math.cos(a), 402 - 30 * Math.sin(a), { steps: 2 });
      }
      await p.mouse.up();
      row.release = now();
      await p.getByTestId('tools.select').click();
      break;
    }
    case 'overview':
      await all();
      row.localEnd = now();
      row.stats = await Promise.all(pages.map(stats));
      break;
    case 'reload': {
      const witness = await clients[person].newPage();
      try {
        await witness.goto(path + '?view=roomos');
        await witness.waitForFunction(
          () => window.__presentEditor && document.querySelector('.room-status .online'),
        );
        await expect(frame(witness, 'standup').locator('#updates article')).toHaveCount(4);
        await expect(frame(witness, 'kanban').locator('.task')).toHaveCount(4);
        await expect(frame(witness, 'brief').getByLabel('Meeting summary')).toHaveValue(/Zoom, import/);
        await expect(frame(witness, 'linear_board').locator('article').first()).toBeAttached();
        row.localEnd = now();
      } finally {
        await witness.close();
      }
      break;
    }
  }
}
async function run(step) {
  const [sec, person, k, t, arg, block] = step;
  const p = pages[person],
    begin = now(),
    row = { step, begin, actor: names[person] };
  logs('go', sec, row.actor, k);
  try {
    row.before = await p.evaluate(() => window.shapes());
    await Promise.all(
      pages.map((q) =>
        q.evaluate(() => {
          window.marks = [];
        }),
      ),
    );
    const kind = kindFor[k] ?? (k === 'add' ? arg : k === 'linear' ? 'linear_board' : null);
    if (kind) await Promise.all(pages.map((q) => show(q, kind)));
    const pending = [];
    if (kind && k !== 'filter') {
      for (let j = 0; j < 4; j++) {
        const f = frame(pages[j], kind);
        const selection = {
          check: '#updates',
          task: '#board',
          status: '#board',
          decision: '#decisions',
          summary: '#brief-summary',
          add: 'body',
          linear: 'body',
        }[k];
        pending.push(
          f
            .locator(selection)
            .first()
            .evaluate(
              (el, [k, t, arg]) =>
                new Promise((resolve) => {
                  const now = () => performance.timeOrigin + performance.now(),
                    limit = now() + 17500;
                  function check() {
                    let ok = false;
                    if (k === 'check') ok = el.textContent.includes(arg);
                    if (k === 'decision')
                      ok = [...el.querySelectorAll('textarea')].some((x) => x.value === t);
                    if (k === 'summary') ok = el.value === t;
                    if (k === 'linear') ok = !!el.querySelector('article');
                    if (k === 'add') ok = !!el.querySelector('form,textarea,button');
                    if (k === 'task' || k === 'status')
                      ok = [...el.querySelectorAll('.task')].some(
                        (x) =>
                          x.querySelector('input')?.value === t &&
                          (k === 'task' || x.querySelector('[aria-label="Task status"]')?.value === arg),
                      );
                    if (ok) {
                      const at = now();
                      return requestAnimationFrame(() =>
                        requestAnimationFrame(() => resolve({ at, render: now() })),
                      );
                    }
                    if (now() > limit) return resolve(null);
                    requestAnimationFrame(check);
                  }
                  check();
                }),
              [k, t, arg],
              { timeout: k === 'linear' ? 26500 : 14500 },
            )
            .catch(() => null),
        );
      }
    }
    await emit(p, row);
    if (pending.length) row.dom = await Promise.all(pending);
    if (k === 'voice') {
      const limits = now() + 11800;
      while (now() < limits) {
        const ok = await p.evaluate(
          ({ arg, before }) =>
            window.marks.some(
              (m) =>
                m.what === 'store' &&
                (arg === 'start' || arg === 'pause' ? m.sub === 'timer' : !before.some((b) => b.id === m.id)),
            ),
          { arg, before: row.before },
        );
        if (ok) {
          await delay(1800);
          break;
        }
        await delay(120);
      }
      await delay(350);
    } else await delay(650);
  } catch (err) {
    row.error = String(err.message).split('\n')[0].slice(0, 148);
    logs('problem', row.error);
    await p.screenshot({ path: proof + '/fail-' + sec + '.png' }).catch(() => {});
  } finally {
    if (k === 'voice') {
      if (await btn(p, 'Stop listening').isVisible())
        await btn(p, 'Stop listening')
          .click()
          .catch(() => {});
      if (await btn(p, 'Close transcript').isVisible())
        await btn(p, 'Close transcript')
          .click()
          .catch(() => {});
      await delay(520);
    }
    row.events = await Promise.all(pages.map((q) => q.evaluate(() => window.marks)));
    row.after = await p.evaluate(() => window.shapes());
    const changes = row.events.map((events) => events.filter((m) => m.what === 'store').length);
    row.ended = now();
    logs(
      'done',
      sec,
      k,
      changes.join('/'),
      row.dom?.map((x) => (x ? 1 : 0)).join('') ?? '',
      row.after.map((sh) => sh.app || sh.cap || sh.sub || sh.type).join(','),
      row.events[person]
        .filter((x) => x.what === 'function')
        .map((x) => x.action)
        .join(','),
    );
    appendFileSync(proof + '/rows.jsonl', JSON.stringify(row) + '\n');
    if (row.error) await p.keyboard.press('Escape').catch(() => {});
    if (['add', 'voice', 'linear', 'launch', 'overview', 'reload'].includes(k) || sec % 3 === 0)
      await p.screenshot({ path: proof + '/step-' + sec + '.png' }).catch(() => {});
    await all();
  }
}
try {
  const joins = [];
  for (let j = 0; j < 4; j++) {
    const at = now();
    await connect(j);
    joins.push(now() - at);
  }
  await delay(1000);
  const initial = await Promise.all(pages.map(stats));
  logs('inbound', JSON.stringify(initial.map((x) => x.peers)));
  if (live && initial.some((x) => x.people < 4 || !x.peers.some((y) => y.length >= 3)))
    throw Error('Missing participant');
  start = now();
  writeFileSync(
    proof + '/start.json',
    JSON.stringify({ start, recordTime, names, joins, initial, id }, null, 2),
  );
  logs('start', start);
  {
    for (const step of agenda) {
      await delay(Math.max(0, start + step[0] * 1000 - now()));
      try {
        await run(step);
      } catch (err) {
        logs('step aborted', step[0], err.message.slice(0, 140));
        errors.push([step[0], err.message.slice(0, 140)]);
      }
    }
    await delay(Math.max(0, start + 1200000 - now()));
  }
  const end = now(),
    last = await Promise.all(pages.map(stats));
  writeFileSync(proof + '/end.json', JSON.stringify({ end, durationMs: end - start, last, errors }, null, 2));
  logs('done with run', Math.round(end - start), errors.length);
} finally {
  for (const ctx of clients) await ctx.close().catch(() => {});
  await browser.close();
}
