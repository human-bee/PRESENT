// Publish only an explicit, anonymous subset of the recorder output.
// Local HTML can open directly from disk and uses no remote dependencies.
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';

const base = fileURLToPath(new URL('.', import.meta.url));
const work = resolve(process.env.PRESENT_RENDER_ROOT || base);
const pub = join(work, 'public'),
  logs = resolve(process.env.PRESENT_BENCH_DATA || join(work, 'data'));
const assets = resolve(process.env.PRESENT_RENDER_ASSETS || base);
const sharp = createRequire(join(assets, 'package.json'))('sharp');
sharp.cache(false);
sharp.concurrency(1);
mkdirSync(pub, { recursive: true });
const metadata = {
  ocean: {
    title: 'Ocean rescue',
    color: '#136960',
    pale: '#d3f4e7',
    description:
      'Guide a submarine to a lost seal pup. A die roll changes the search, and the divers share one oxygen supply.',
  },
  trucks: {
    title: 'Food truck race',
    color: '#a23817',
    pale: '#ffebd6',
    description:
      'Tacos and noodles race to serve eight orders. Halfway through the game, a golden ticket changes the scoring.',
  },
  museum: {
    title: 'Museum mystery',
    color: '#6547a3',
    pale: '#ede6ff',
    description:
      'A bronze mask has disappeared. Follow the alibis as the witnesses revise a clue and check the gallery logbook.',
  },
};
function json(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}
function lines(name) {
  const path = join(logs, 'room', name + '.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((s) => {
      try {
        return [JSON.parse(s)];
      } catch {
        return [];
      }
    });
}
function put(file, body) {
  const target = join(pub, file),
    tmp = target + '.' + process.pid + '.part';
  writeFileSync(tmp, body);
  renameSync(tmp, target);
}
const filterText = (v, limit = 400) =>
  String(v ?? '')
    .replace(
      /(?:https?:\/\/|file:\/\/|www\.)\S+|\/(?:Users|tmp|var|api|private|home)\/\S+|[\w.-]+@[\w.-]+\.\w+|\S*\.ts\.net\S*|[\w.-]*(?:event_|sess_|sk-|resp_|item_|appgprj_|link_|id-|room:|shape:)[\w.-]{8,}|\b[a-f\d]{20,}\b/gi,
      '[…]',
    )
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, limit);
const ms = (n) => (Number.isFinite(n) ? Math.round(n) : null);
function median(numbers) {
  const sorted = numbers.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  return n ? ms((sorted[n >> 1] + sorted[(n - 1) >> 1]) / 2) : null;
}
const number = (n) => (Number.isFinite(n) ? n : null);
const empty = (x) => !!x && ['shapes', 'captions', 'activities', 'assets'].every((k) => x[k] === 0);
const provider = lines('provider'),
  artEvents = lines('art');
const games = [];
const keys = [
  'firstCaption',
  'lastCaption',
  'submitted',
  'planning',
  'model',
  'provider',
  'commit',
  'store',
  'frame',
  'peerFrame',
  'thirdFrame',
  'both',
];
const stageNames = {
  firstCaption: 'First caption',
  lastCaption: 'Last caption',
  submitted: 'Transcript sent',
  planning: 'Planner started',
  model: 'Model finished',
  provider: 'Provider duration',
  commit: 'Room committed',
  store: 'Host store',
  frame: 'Host frame',
  peerFrame: 'Second frame',
  thirdFrame: 'Third frame',
  both: 'Slowest frame',
};
const outRows = [
  [
    'game',
    'turn',
    'speaker',
    'target',
    'passed',
    'unchanged',
    'state_synced',
    'visible',
    'verified',
    'changed_shapes',
    ...keys.map((k) => k + '_ms'),
    'model_calls',
    'input_tokens',
    'cached_input_tokens',
    'output_tokens',
    'total_tokens',
    'replay_seconds',
  ],
];
function tokens(calls) {
  const measured = calls.filter((q) => q.usage && Number.isFinite(q.usage.total_tokens));
  const sum = (fn) => (measured.length ? measured.reduce((total, q) => total + (fn(q.usage) ?? 0), 0) : null);
  return {
    calls: calls.length,
    measured: measured.length,
    input: sum((u) => u.input_tokens),
    cached: sum((u) => u.input_tokens_details?.cached_tokens),
    output: sum((u) => u.output_tokens),
    total: sum((u) => u.total_tokens),
  };
}
function artStatus(r, sec) {
  const events = artEvents.filter((a) => a.room === r.roomId);
  const starts = events.filter((a) => a.phase === 'start');
  const end = events.filter((a) => ['success', 'error', 'skipped'].includes(a.phase)).at(-1);
  const first = starts[0] || end;
  const clients = Array.isArray(r.art?.clients) ? r.art.clients.map((t) => number(t)) : [],
    connected = clients.filter(Number.isFinite);
  const all = clients.length === 3 && connected.length === 3;
  const elapsed =
    ms(end?.elapsedMs) ??
    (Number.isFinite(end?.end) && Number.isFinite(end?.start) ? ms(end.end - end.start) : null);
  const a = number(r.art?.at) ?? number(clients[0]);
  const state =
    all && r.art?.ready === true
      ? 'Visible on all three'
      : end?.phase === 'error'
        ? 'Generation failed'
        : end?.phase === 'skipped'
          ? 'Skipped'
          : connected.length
            ? 'Partially visible'
            : end?.phase === 'success'
              ? 'Created, display unconfirmed'
              : 'No visible result recorded';
  const error = String(end?.error ?? '');
  const explanation = !error
    ? ''
    : /timeout|timed out|aborted/i.test(error)
      ? 'The request timed out or was interrupted.'
      : /429|limit|quota/i.test(error)
        ? 'The provider reported a limit.'
        : /auth|denied|forbidden|40[13]/i.test(error)
          ? 'Access was unavailable.'
          : 'The artwork request returned an error.';
  return {
    state,
    explanation,
    attempts: starts.length,
    phase: end?.phase ?? null,
    errors: events.filter((a) => a.phase === 'error').length,
    decoded: connected.length,
    ready: all && r.art?.ready === true,
    providerMs: elapsed,
    clientMs: clients.map((t) =>
      Number.isFinite(t) && Number.isFinite(first?.start) ? ms(t - first.start) : null,
    ),
    allMs: all && Number.isFinite(first?.start) ? ms(Math.max(...connected) - first.start) : null,
    firstAt: sec(a),
    waitMs: ms(r.art?.waitMs),
  };
}
function who(v) {
  return ['Mia', 'Theo', 'Jules'].includes(v) ? v : 'Player';
}
const actions = { roll: 'Roll the die', toggle: 'Check the audit', increment: 'Add a sale' };
const secOf = (a, b) =>
  Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((a - b) / 100) / 10) : null;
for (const [id, spec] of Object.entries(metadata)) {
  const dir = join(work, 'bench/runs', id);
  if (!['result.json', 'video.json', 'run.mp4'].every((f) => existsSync(join(dir, f)))) continue;
  if (!['.mp4', '.vtt'].every((ext) => existsSync(join(pub, id + ext)))) continue;
  const r = json(join(dir, 'result.json')),
    video = json(join(dir, 'video.json'));
  if (r.status !== 'complete' || r.edition !== id || !Number.isFinite(video.videoEpoch) || !r.steps.length)
    continue;
  const sec = (t) => secOf(t, video.videoEpoch);
  const scoped = provider.filter(
    (v) => v.start >= r.recordTime && v.start < r.videoEnd && (!v.room || v.room === r.roomId),
  );
  const live = scoped.find((q) => q.startup || q.path === '/v1/live/sessions');
  const plans = scoped.filter((q) => q.inputs || q.path === '/v1/responses');
  const started = r.initials || [r.initial, r.peerInitial, r.thirdInitial];
  const pre = r.beforeSpeechAll || [r.beforeSpeech];
  const review = process.env.PRESENT_REVIEW_FILE ? json(process.env.PRESENT_REVIEW_FILE)[id] : undefined;
  const turns = r.steps.map((x, index) => {
    const timing = Object.fromEntries(keys.map((k) => [k, ms(x.ms?.[k])]));
    if (x.plans?.at(-1)?.error || x.plans?.at(-1)?.intent === 'hold') timing.commit = null;
    const frames = x.ms?.frameMs || x.frameMs;
    if (Array.isArray(frames)) {
      const values = frames.slice(0, 3).map(ms);
      ['frame', 'peerFrame', 'thirdFrame'].forEach((k, i) => {
        timing[k] ??= values[i] ?? null;
      });
      if (!x.held && values.length === 3 && values.every(Number.isFinite))
        timing.both ??= Math.max(...values);
    }
    const current = plans.filter(
      (q) => q.start >= x.begin && q.start < (x.end ?? r.steps[index + 1]?.begin ?? r.videoEnd),
    );
    const usage = tokens(current);
    const parts = Array.isArray(x.after) ? x.after : [];
    const changed = parts
      .filter((p) => x.changed?.includes(p.key))
      .map((p) => {
        const meter =
          p.kind === 'meter' && Number.isFinite(p.hp) ? p.hp + (p.maxHp ? '/' + p.maxHp : '') : '';
        const rolled = p.kind === 'roll' && p.roll ? 'd' + p.sides + ' rolled ' + p.roll : '';
        return filterText([p.title, p.owner, p.state, meter, rolled].filter(Boolean).join(' · '), 180);
      });
    const { n } = x;
    const target = filterText(x.goal || 'Observe the canvas', 160);
    const speaker = who(x.speaker);
    const at = sec(x.firstAudible - 350);
    const synchronized = x.synced === true;
    const verified = x.verified === true;
    const held = x.held === true;
    const visible = x.visible === true;
    const passed = x.passed === true;
    const reason =
      !passed && review?.notes?.[x.n]
        ? filterText(review.notes[x.n])
        : passed
          ? 'Passed'
          : x.plans?.some((p) => p.error)
            ? 'The planning request failed.'
            : x.matched?.ok === false
              ? filterText(x.matched.why || 'The expected change was not found.', 170)
              : !synchronized
                ? 'The browser states did not match.'
                : !visible || !verified
                  ? 'The visible result was not confirmed.'
                  : 'The timing or transcript check was incomplete.';
    outRows.push([
      id,
      n,
      speaker,
      target,
      passed,
      held,
      synchronized,
      visible,
      verified,
      changed.length,
      ...keys.map((k) => timing[k]),
      usage.calls,
      usage.input,
      usage.cached,
      usage.output,
      usage.total,
      at,
    ]);
    return {
      n,
      speaker,
      target,
      at,
      passed,
      reason,
      held,
      visible,
      verified,
      synchronized,
      ms: timing,
      usage,
      line: filterText(x.text),
      heard: filterText(x.caption),
      changed,
    };
  });
  const successes = turns.filter((t) => t.passed && !t.held && t.ms.both != null);
  const medians = Object.fromEntries(keys.map((k) => [k, median(successes.map((s) => s.ms[k]))]));
  const inspections = (r.inspections || []).map((a) => ({
    at: sec(a.at - 200),
    title:
      {
        board: 'Open the board',
        oxygen: 'Inspect oxygen',
        buoy: 'Inspect the buoy',
        taco: 'Taco orders',
        noodle: 'Noodle orders',
        scarf: 'Inspect the scarf',
        wool: 'Inspect the wool',
      }[a.shot] || 'Inspect a piece',
    actor: who(a.actor),
    ms: ms(a.ms),
  }));
  const manual = (r.actions || []).map((a) => ({
    name: actions[a.type] || 'Control action',
    actor: who(a.actor),
    at: sec(a.at - 400),
    synced: a.synced === true,
    passed: a.passed === true,
    roll: a.type === 'roll' ? number(a.roll) : null,
    ms: ms(a.ms),
  }));
  const art = artStatus(r, sec);
  const failedCalls = r.steps.flatMap((s) => s.plans || []).filter((x) => x.error).length;
  const motion = (r.final?.nodes || []).find((p) => p.kind === 'motion');
  const chapters = [
    { at: 0, title: 'Join the room' },
    ...manual,
    ...inspections,
    { at: sec(r.scenes?.find((s) => s.shot === 'final')?.at ?? r.end), title: 'Final board' },
  ]
    .map((c) => ({ at: c.at, title: c.title || c.name }))
    .filter((c) => Number.isFinite(c.at));
  if (art.firstAt !== null) chapters.push({ at: Math.max(0, art.firstAt - 1), title: 'Artwork appears' });
  chapters.sort((a, b) => a.at - b.at);
  const src = ['art.png', 'final.png', 'turn-' + turns.length + '.png', 'reload.png'].find((file) =>
    existsSync(join(dir, file)),
  );
  if (!src) throw Error('No recorded poster frame for ' + id);
  const poster = await sharp(join(dir, src))
    .resize({ width: 1440, withoutEnlargement: true })
    .webp({ quality: 92, effort: 4 })
    .toBuffer();
  put(id + '.webp', poster);
  const proof = {
    empty: started.length === 3 && started.every(empty),
    before: pre.length === 3 && pre.every(empty),
    history: Array.isArray(live?.startup?.sessionInput) ? live.startup.sessionInput.length : null,
    previous: number(plans[0]?.inputs?.previous),
    shapes: number(plans[0]?.inputs?.shapes),
    voice: filterText(live?.model || r.session?.model, 55),
    model: filterText(plans[0]?.model, 55),
    tier: filterText(plans[0]?.tier, 30),
  };
  const score = turns.filter((t) => t.passed).length;
  const missed = turns.filter((t) => !t.passed);
  const game = {
    id,
    ...spec,
    poster: src.replace('.png', ''),
    motion: filterText(motion?.title, 100),
    duration: video.sourceDuration,
    proof,
    score,
    turns,
    manual,
    inspections,
    art,
    chapters,
    medians,
    sample: successes.length,
    failedCalls,
    tokens: tokens(plans),
    lastCheck: turns.at(-1).passed,
    outcome: review?.outcome ? filterText(review.outcome) : '',
    finalShapes: r.final?.shapes ?? null,
    finalMatch: r.finalMatch === true,
    reload: r.reload === true,
    incidents: r.errors?.length || 0,
  };
  console.log(
    id,
    score + '/' + turns.length,
    'median (ms)',
    medians.both,
    'control checks',
    manual.map((a) => a.passed),
    'art',
    art.state,
    'tokens',
    game.tokens.total,
    'misses',
    missed.map((t) => t.n),
  );
  games.push(game);
}
if (!games.length) throw Error('Finish a render and copy the MP4 and VTT into public first.');
const csv = (v) => {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+@\-]/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
put('turns.csv', outRows.map((row) => row.map(csv).join(',')).join('\r\n') + '\r\n');
put('results.json', JSON.stringify(games, null, 2) + '\n');
// The published film remains at the recorded pace. The page only seeks within
// it, and never runs the game, joins its room or calls the original providers.
function player(games, labels) {
  const $ = (id) => document.getElementById(id),
    movie = $('screen');
  const time = (t) => {
    const x = Math.floor(t);
    return Math.floor(x / 60) + ':' + String(x % 60).padStart(2, '0');
  };
  const seconds = (t) => (Number.isFinite(t) ? (t / 1000).toFixed(2) + ' s' : '—');
  const format = (t) => (Number.isFinite(t) ? t.toLocaleString('en-US') : '—');
  const esc = (x) =>
    String(x ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  const bool = (x, yes = 'Passed', no = 'Miss') =>
    '<span class="' + (x ? 'pass' : 'miss') + '">' + (x ? yes : no) + '</span>';
  const jump = (at, title) =>
    '<button class="jump" data-at="' + at + '"><b aria-hidden="true">▶</b>' + esc(title) + '</button>';
  const stat = (key, v) => '<div><strong>' + esc(v) + '</strong><span>' + esc(key) + '</span></div>';
  const grid = (items) =>
    '<dl>' +
    items.map(([k, v]) => '<div><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>').join('') +
    '</dl>';
  const fraction = (x, total) => x + ' / ' + total;
  const duration = (g) => time(Math.round(g.duration));
  let selected;
  function navigate(t) {
    if (!Number.isFinite(t)) return;
    const start = () => {
      movie.currentTime = Math.max(0, t);
      movie.play().catch(() => {
        $('msg').textContent = 'Tap Play to begin, or open the MP4 directly.';
      });
    };
    if (movie.readyState) start();
    else {
      movie.onloadedmetadata = start;
      movie.load();
    }
    $('watch').scrollIntoView({ block: 'start' });
  }
  function renderRow(step) {
    const { passed, ms, held, usage } = step;
    const checks = [];
    if (!step.synchronized) checks.push('state agreement');
    if (!step.visible || !step.verified) checks.push('visibility');
    const detail = step.changed.length
      ? step.changed.map((k) => '<li>' + esc(k) + '</li>').join('')
      : '<li>' +
        (held ? 'Canvas held its state.' : 'No changed piece was attributed to this caption.') +
        '</li>';
    return (
      '<details class="turn"><summary><span>' +
      step.n +
      '</span><b>' +
      esc(step.target) +
      '</b>' +
      bool(passed, held ? 'Held' : 'Pass') +
      '<time>' +
      seconds(ms.both) +
      '</time></summary>' +
      '<div class="review">' +
      jump(step.at, 'Play at ' + time(step.at)) +
      '<p><strong>' +
      esc(step.speaker) +
      ' · Script</strong> ' +
      esc(step.line) +
      '</p><p><strong>Saved caption</strong> ' +
      esc(step.heard || 'No user caption saved.') +
      '</p>' +
      '<p><strong>Result</strong> ' +
      esc(step.reason) +
      (checks.length ? ' · Check ' + esc(checks.join(' and ')) : '') +
      '</p><ul>' +
      detail +
      '</ul>' +
      grid(Object.entries(labels).map(([k, name]) => [name, seconds(ms[k])])) +
      '<p class="muted">' +
      (usage.measured
        ? 'Planner tokens · ' +
          format(usage.input) +
          ' in, ' +
          format(usage.output) +
          ' out. ' +
          format(usage.cached) +
          ' cached input tokens.'
        : 'No planner token count reported.') +
      '</p></div></details>'
    );
  }
  function show(g) {
    selected = g;
    movie.pause();
    movie.onloadedmetadata = null;
    document.documentElement.style.setProperty('--tone', g.color);
    document.documentElement.style.setProperty('--light', g.pale);
    document.querySelectorAll('[data-game]').forEach((b) => {
      b.setAttribute('aria-pressed', String(g.id === b.dataset.game));
    });
    movie.replaceChildren();
    movie.poster = g.id + '.webp';
    movie.src = g.id + '.mp4';
    movie.setAttribute('aria-label', g.title + ' · full session');
    const track = document.createElement('track');
    Object.assign(track, { kind: 'captions', srclang: 'en', label: 'English', src: g.id + '.vtt' });
    movie.append(track);
    movie.load();
    $('name').textContent = g.title;
    $('length').textContent = duration(g);
    $('intro').textContent = g.description;
    $('msg').textContent = 'Original speed · Scripted voices';
    $('direct').href = g.id + '.mp4';
    $('subtitles').href = g.id + '.vtt';
    $('poster').href = g.id + '.webp';
    $('chapters').innerHTML = g.chapters.map((c) => jump(c.at, c.title)).join('');
    const win = g.score,
      total = g.turns.length,
      m = g.medians;
    $('brief').innerHTML =
      stat('Voice checks', fraction(win, total)) +
      stat('Median to all three', seconds(m.both)) +
      stat('Final shapes', format(g.finalShapes));
    const misses = g.turns.filter((t) => !t.passed);
    const actions = g.manual;
    $('verdict').innerHTML =
      '<p><strong>' +
      esc(g.motion || g.title) +
      '</strong></p><p>' +
      (g.outcome ? '<strong>' + esc(g.outcome) + '</strong></p><p>' : '') +
      win +
      ' of ' +
      total +
      ' spoken turns passed. ' +
      (g.outcome && misses.length
        ? 'Review turns ' + misses.map((x) => x.n).join(', ') + ' for individual misses.'
        : misses.length
          ? 'The first miss was on turn ' + misses[0].n + '. ' + esc(misses[0].reason)
          : 'Every scripted voice check matched.') +
      '</p>' +
      '<p>' +
      (g.finalMatch ? 'All three boards agreed at the end.' : 'The final agreement check did not pass.') +
      ' ' +
      (g.reload ? 'Both peers kept the same state after refresh.' : 'The peer reload check did not pass.') +
      '</p>';
    $('actions').innerHTML = actions.length
      ? actions
          .map(
            (a) =>
              '<div class="manual"><div><strong>' +
              esc(a.actor) +
              ' · ' +
              esc(a.name) +
              '</strong> ' +
              bool(a.passed) +
              '</div><p>' +
              (a.passed
                ? 'The three browsers matched after ' + seconds(a.ms) + '.'
                : 'A matching action was not verified across all three browsers.') +
              (a.roll ? ' The die showed ' + a.roll + '.' : '') +
              '</p>' +
              jump(a.at, 'Watch at ' + time(a.at)) +
              '</div>',
          )
          .join('')
      : '<p>No separate control action was logged.</p>';
    const p = g.proof,
      a = g.art,
      u = g.tokens;
    if (g.inspections.length) {
      $('actions').insertAdjacentHTML(
        'beforeend',
        '<h3 style="margin-top:23px">Shared views</h3>' +
          grid(g.inspections.map((a) => [a.actor + ' · ' + a.title, seconds(a.ms)])) +
          '<p class="muted">Time from the operator’s click until the chosen piece was open on all three screens, including polling.</p>',
      );
    }
    $('art').innerHTML =
      '<div class="row"><strong>' +
      esc(a.state) +
      '</strong>' +
      (a.firstAt != null ? jump(a.firstAt - 0.55, 'Watch it arrive') : '') +
      '</div>' +
      (a.explanation ? '<p>' + esc(a.explanation) + '</p>' : '') +
      grid([
        ['Recorded starts', format(a.attempts)],
        ['Recorded errors', format(a.errors)],
        ['Generation', seconds(a.providerMs)],
        ['Mia’s browser', seconds(a.clientMs[0])],
        ['Jules’s browser', seconds(a.clientMs[1])],
        ['Theo’s browser', seconds(a.clientMs[2])],
        ['All three', seconds(a.allMs)],
        ['Extra wait after play', seconds(a.waitMs)],
      ]) +
      '<p class="muted">Client times start at the artwork request. The browser checks require a decoded, visible image. The final wait measures only time spent checking after gameplay.</p>';
    $('sample').textContent =
      'Medians use ' +
      g.sample +
      ' passing turns with a measured canvas change. The slowest frame is the last of the three browser frames for the same change.';
    $('stages').innerHTML = grid(
      Object.entries(labels)
        .filter(([k]) => k !== 'firstCaption')
        .map(([k, name]) => [name, seconds(m[k])]),
    );
    $('usage').innerHTML =
      grid([
        ['Recorded planner responses', format(u.calls)],
        ['Planner errors', format(g.failedCalls)],
        ['Usage receipts', format(u.measured)],
        ['Input tokens', format(u.input)],
        ['Cached input', format(u.cached)],
        ['Output tokens', format(u.output)],
        ['Total tokens', format(u.total)],
      ]) +
      '<p class="muted">Planner receipts include cached input. Audio and image processing are excluded. Only reported text usage is counted. A failed request may have no usage receipt.</p>';
    $('turns').innerHTML = g.turns.map(renderRow).join('');
    $('proof').innerHTML = grid([
      ['Empty on joining', p.empty ? 'All three' : 'Unconfirmed'],
      ['Empty before speech', p.before ? 'All three' : 'Unconfirmed'],
      ['Initial voice history', format(p.history)],
      ['Prior user captions', format(p.previous)],
      ['Prior shapes', format(p.shapes)],
      ['Voice model', p.voice || '—'],
      ['Planner', p.model || '—'],
      ['Service tier', p.tier || '—'],
      ['Browser or driver errors', format(g.incidents)],
    ]);
    $('titleCheck').textContent = 'Review ' + total + ' turns';
    $('scoreNote').textContent = misses.length
      ? 'Open a row to see the script, actual caption, changed pieces and timing.'
      : 'Open a row to compare the intended line to the saved caption and timed result.';
    $('filter').checked = false;
    $('filter').disabled = !misses.length;
  }
  function filtered() {
    for (const [i, el] of Array.from($('turns').children).entries())
      el.hidden = $('filter').checked && selected.turns[i].passed;
  }
  $('filter').addEventListener('change', filtered);
  function readHash() {
    show(games.find((g) => g.id === location.hash.slice(1)) || games[0]);
  }
  window.addEventListener('hashchange', () => {
    if (games.some((g) => g.id === location.hash.slice(1))) readHash();
  });
  const tabs = $('tabs');
  tabs.innerHTML = games
    .map(
      (g) =>
        '<button data-game="' +
        g.id +
        '" aria-pressed="false" style="--glow:' +
        g.pale +
        ';--edge:' +
        g.color +
        '"><span>' +
        esc(g.title) +
        '</span><small>' +
        duration(g) +
        '</small></button>',
    )
    .join('');
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.game) {
      const g = games.find((a) => a.id === b.dataset.game);
      if (!g) return;
      if (selected !== g) show(g);
      try {
        history.replaceState(null, '', '#' + g.id);
      } catch {
        /* local file view */
      }
    }
    if (b.dataset.at !== undefined) navigate(+b.dataset.at);
    if (b.dataset.jump) {
      const g = games.find((a) => a.id === b.dataset.jump);
      if (g !== selected) show(g);
      try {
        history.replaceState(null, '', '#' + g.id);
      } catch {}
      $('tabs').scrollIntoView({ block: 'start' });
    }
  });
  movie.addEventListener('playing', () => {
    $('msg').textContent = 'Original speed · Scripted voices';
  });
  movie.addEventListener('error', () => {
    $('msg').textContent = 'If playback fails, open the MP4 directly.';
  });
  $('comparison').innerHTML =
    '<thead><tr><th>Game</th><th>Voice</th><th>Final turn</th><th>Peer actions</th><th>All three</th><th>Art</th><th>Tokens</th><th>Reload</th></tr></thead><tbody>' +
    games
      .map(
        (g) =>
          '<tr><td><button data-jump="' +
          g.id +
          '">' +
          esc(g.title) +
          '</button></td><td>' +
          fraction(g.score, g.turns.length) +
          '</td><td>' +
          bool(g.lastCheck) +
          '</td><td>' +
          (g.manual.length ? fraction(g.manual.filter((a) => a.passed).length, g.manual.length) : '—') +
          '</td><td>' +
          seconds(g.medians.both) +
          '</td><td>' +
          seconds(g.art.allMs) +
          '</td><td>' +
          format(g.tokens.total) +
          '</td><td>' +
          bool(g.reload) +
          '</td></tr>',
      )
      .join('') +
    '</tbody>';
  readHash();
}
const documentHTML = `<!doctype html><html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>PRESENT · Three-player game trials</title>
<style>
:root{color-scheme:light;--ink:#122e30;--dull:#4e6361;--sheet:#f8faf5;--line:#d6e0d9;--tone:#136960;--light:#d3f4e7}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:auto;max-width:1210px;padding:0 clamp(17px,4vw,54px) 60px;color:var(--ink);background:var(--sheet);font:16px/1.52 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;letter-spacing:-.008em;font-variant-numeric:tabular-nums}
main{display:block}a,button,summary{cursor:pointer;text-underline-offset:.23em;color:var(--tone)}
a:hover,button:hover{text-decoration:underline}
button{font:inherit;display:inline-flex;gap:.5rem;align-items:center;text-align:left;padding:0;background:none;border:none}
button:focus-visible,a:focus-visible,summary:focus-visible,input:focus-visible{outline:3px solid #7064da;outline-offset:4px}
header,.bar,.row,.tools,#tabs,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
header{padding:22px 0;border-bottom:1px solid var(--line);font-size:.93rem}header strong{font-weight:750;font-size:1.58rem;letter-spacing:-.07em;display:flex;gap:7px;align-items:center}
h1,h2,h3,p{margin:0}
h1,h2{font:500 clamp(2.9rem,5.4vw,4.8rem)/1.04 Georgia,serif;letter-spacing:-.05em;text-wrap:balance}
h2{font-size:clamp(2rem,3.3vw,3.05rem)}
h3{font-size:1.2rem;letter-spacing:-.022em;line-height:1.28}
p,li{max-width:76ch;text-wrap:pretty;color:var(--dull)}
p{margin:.65rem 0 .95rem}
small,.muted{font-size:.88rem;line-height:1.5;color:var(--dull)}
strong,b{color:var(--ink)}
.headline{padding:36px 0 10px}.headline p{font-size:clamp(1.04rem,1.6vw,1.23rem);margin-top:16px}
#tabs{display:grid;grid-template-columns:repeat(${games.length},minmax(0,1fr));margin:6px 0 24px;scroll-margin-top:10px}
#tabs button{border-radius:14px;border:1px solid var(--line);color:var(--ink);padding:16px 19px;display:flex;align-items:center;justify-content:space-between;font-weight:600;background:white;min-height:56px}
#tabs button[aria-pressed="true"]{background:var(--glow);border-color:var(--edge);box-shadow:inset 0 -3px 0 var(--edge)}
#tabs button small{color:var(--edge)}
#watch{display:grid;gap:clamp(20px,3vw,40px);grid-template-columns:minmax(0,1.9fr) minmax(0,1fr);scroll-margin-top:8px;align-items:start}
#watch aside{padding:5px 0}
.screen{border:1px solid #20393425;border-radius:16px;overflow:hidden;background:#10292d}
video{width:100%;aspect-ratio:4/3;display:block;background:#fff}
.tools{font-size:.92rem;padding:12px 1px;justify-content:flex-start;gap:16px}
#chapters{display:flex;flex-wrap:wrap;gap:7px;margin:.4rem 0}
.jump,footer a{background:white;max-width:100%;border:1px solid var(--line);border-radius:24px;padding:9px 14px;min-height:40px;font-size:.9rem;font-weight:600;text-decoration:none;line-height:1.25}
.jump b{color:var(--tone);font-size:.78rem}
.jump:is(:hover,:focus-visible),footer a:hover{background:var(--light);text-decoration:none}
.kicker{color:var(--tone);font:650 .83rem/1.2 ui-monospace,monospace;letter-spacing:.07em;text-transform:uppercase}
#length{background:var(--light);padding:4px 10px;border-radius:40px;color:var(--tone);font-weight:600}
#name{margin-top:12px}
#brief{display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px;border-block:1px solid var(--line);padding:17px 0;margin:18px 0}
#brief strong{display:block;color:var(--tone);font-size:clamp(1.35rem,2.3vw,2rem);letter-spacing:-.035em}
#brief span{font-size:.86rem;color:var(--dull);line-height:1.18;display:block}
section{margin-top:34px;padding-top:30px;border-top:1px solid var(--line)}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:32px}
.box{margin-top:18px;background:#fff;border:1px solid var(--line);border-radius:16px;padding:22px;min-width:0}
.box>h3{margin-bottom:12px}
dl{margin:12px 0}.box dl{margin-bottom:3px}
dl div{padding:7px 0;border-bottom:1px solid var(--line);display:flex;gap:10px;justify-content:space-between;align-items:baseline}
dt{color:var(--dull)}dd{margin:0;font-weight:600;text-align:right}
.pass,.miss{font-size:.85rem;font-weight:700;letter-spacing:0}.pass{color:#086747}.miss{color:#af3b21}
details{border-bottom:1px solid var(--line);margin:0}summary{padding:16px 0;list-style:none;display:flex;align-items:center;gap:16px;color:var(--ink);font-weight:600}
summary::-webkit-details-marker{display:none}
summary::after{content:'+';font-size:1.25rem;font-weight:500;color:var(--dull)}
details[open] summary::after{content:'−'}
.turn summary span:first-child{font-size:.9rem;color:var(--dull);min-width:20px}
.turn summary b{flex:1;font-size:1rem;line-height:1.28}.turn time{min-width:6ch;text-align:right}
.review{padding:0 12px 15px 34px}.review p{overflow-wrap:anywhere}
.review dl{display:grid;grid-template-columns:1fr 1fr;gap:0 44px}
label{display:flex;align-items:center;gap:6px;cursor:pointer;padding:8px 0}input{width:18px;height:18px;accent-color:var(--tone)}
.scroll{max-width:100%;overflow:auto}
table{border-collapse:collapse;width:100%;text-align:right;white-space:nowrap}th,td{padding:12px;border-bottom:1px solid var(--line);font-size:.93rem}
th:first-child,td:first-child{text-align:left;padding-left:0}td button{font-weight:650;text-decoration:underline}
footer{padding:25px 0;justify-content:flex-start}#actions strong{margin-right:8px}
@media(max-width:880px){
 #watch{grid-template-columns:1fr}#watch aside{padding:0}#watch{gap:15px}
 .pair{grid-template-columns:1fr;gap:0}.headline{padding:24px 0 2px}
 #tabs{gap:6px;margin-bottom:13px}#tabs button{padding:11px 8px;flex-direction:column;align-items:flex-start;gap:5px;font-size:.96rem;line-height:1.18}
 header span{font-size:.83rem}.tools{gap:9px 16px}
 .review dl{display:block}.turn summary{gap:9px}.turn summary b,.turn time{font-size:.93rem}.turn summary span:first-child{min-width:14px}
 .review{padding:0 0 15px}.box{padding:17px}
 #brief strong{font-size:1.6rem}
 section{margin-top:24px;padding-top:23px}
 #chapters .jump{padding:9px 11px}.turn summary::after{display:none}
}
@media(max-width:360px){body{padding-inline:12px}h1{font-size:2.45rem}#tabs button{font-size:.89rem}}
</style></head>
<body>
<header><strong><svg width="35" height="35" viewBox="0 0 54 54" aria-hidden="true"><circle cx="27" cy="27" r="18" fill="#d0f472" stroke="#162e29" stroke-width="2.7"/><path d="M41 15c5.7-1 9.1-.8 10 1.5C53 22 9 45 3 38c-1.6-2.2 1.5-6 6.2-9.7" stroke="#162e29" stroke-width="3" fill="none" stroke-linecap="round"/><circle cx="42" cy="5.8" r="3" fill="#162e29"/></svg> present</strong><span>Three-player game trials</span></header>
<main>
<div class="headline"><h1>What happens when the players change the rules?</h1><p>Watch a shared game take shape one line at a time. Follow the players’ corrections and see how fast the board responds across three browsers.</p></div>
<nav id="tabs" aria-label="Choose a game"></nav>
<div id="watch">
<div><div class="screen"><video controls playsinline id="screen" preload="metadata" aria-label="Game recording"></video></div>
<div class="tools"><a id="direct">Open MP4</a><a id="subtitles" download>Captions</a><a id="poster" target="_blank" rel="noopener">Still frame</a><small id="msg">Original speed · Scripted voices</small></div>
<div id="chapters" aria-label="Jump to a moment"></div></div>
<aside><div class="bar"><span class="kicker">Recorded session</span><span id="length"></span></div><h2 id="name"></h2>
<p id="intro"></p><div id="brief"></div><div id="verdict"></div></aside>
</div>
<section><div class="row"><h2 id="titleCheck"></h2><label><input type="checkbox" id="filter"> Misses only</label></div><p id="scoreNote"></p><div id="turns"></div></section>
<section><h2>Beyond the voice check</h2><div class="pair">
<article class="box"><h3>Another player takes a turn</h3><div id="actions"></div></article>
<article class="box"><h3>When did the artwork arrive?</h3><div id="art"></div></article>
</div></section>
<section><h2>Timing and usage</h2><p>Times run from the last audible sample of a line. Provider duration measures a call on its own. A negative time means the event happened during speech. A dash marks a missing or inapplicable measurement.</p>
<div class="pair"><article class="box"><h3>From speech to the board</h3><div id="stages"></div><p class="muted" id="sample"></p></article>
<div><article class="box"><h3>Model usage</h3><div id="usage"></div></article>
<article class="box"><h3>Starting conditions</h3><div id="proof"></div></article></div></div></section>
<section><h2>Compare the recordings</h2><p>Voice scores count passed checks. Peer actions are scored separately. Artwork timing measures the interval from the generation request to a visible image on all three clients.</p>
<div class="scroll"><table id="comparison"></table></div>
<footer><a href="turns.csv" download>Turn data</a><a href="results.json">Results JSON</a></footer></section>
<section><h2>How these trials work</h2>
<p>Mia, Jules and Theo are simulated roles using AI-generated voices. One shared microphone receives each line at normal speed, with pauses to allow responses. The app receives one spoken turn at a time. The roles come from the script. This trial does not test speaker recognition or overlapping voices.</p>
<p>Each role has a browser. The first browser records the canvas. Scripted operators also click shared controls and inspect pieces. The recording uses the original input audio, synchronized to the screen. The timing strip was added after the run. The player preview is a still from later in the same session.</p>
<p>A passing turn requires a matching target, the submitted speech and its processing receipts, agreement between all three clients and visible target pieces. For a deliberate hold, the board can stay unchanged. The frame times use browser observations and two animation frames. They approximate display latency. A miss can still have a timing for a different change.</p>
<p>Each game has one recorded trial. The starting kit included reusable shapes, layout rules, controls and a general game prompt. No named game, specific rules, future dialogue or scene artwork was provided to the agent. Artwork was requested after play began. Timing includes the first game’s failed planner call only where a measurement exists. The score is the original automated grade. Review notes explain misses without changing it.</p>
</section></main>
<noscript>Enable JavaScript to watch the films and inspect individual turns.</noscript>
<script>const games=${JSON.stringify(games).replaceAll('<', '\\u003c')};(${player.toString()})(games,${JSON.stringify(stageNames)});</script>
</body></html>`;
put('index.html', documentHTML);
