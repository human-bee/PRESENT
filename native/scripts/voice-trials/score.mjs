import { mkdirSync } from 'node:fs';
mkdirSync('report', { recursive: true });
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
const total = (a) => a.reduce((n, v) => n + v, 0);
const mean = (a) => (a.length ? total(a) / a.length : null);
const one = (x) => Math.round(10 * x) / 10;
function median(list) {
  const s = list.filter(Number.isFinite).sort((a, b) => a - b),
    l = s.length;
  return l ? Math.round((s[l >> 1] + s[(l - 1) >> 1]) / 2) : null;
}
const ratio = (a, b) => (b === 0 ? 0 : one((10 * a) / b));
const codes = ['timer', 'debate', 'poll', 'mixed'];
const scores = [
  'Agent use',
  'Updating',
  'Conversation',
  'Features',
  'Aesthetics',
  'Interaction',
  'Token efficiency',
  'Speed',
];
const defs = [
  'Share of eight changes that passed with exactly one function call.',
  'In-place edits on turns 2–7 and 9, plus the peer edit and reload. One point each, normalized to ten.',
  'Passes on turns 3, 6, 8 and 9. These probe follow-ups, references, restraint and a longer correction. The harder mixed-room test is separate.',
  'Editorial coverage of the five tool-specific abilities listed below. Two points per ability. Partial credit for incomplete controls.',
  'Editorial rating of hierarchy, legibility, visual economy, fit with the canvas and finish. Two points each.',
  'Editorial rating of discovery, feedback, reversibility, shared visibility and handoff. Two points each.',
  '10 × 8,000 divided by Sol tokens per correct change, capped at 10. All responses count, including cached input and failed turns.',
  '10 × 1,500 divided by median milliseconds to the slower of both displays, capped at 10. Excludes failed turns and holds.',
];
const desc = {
  'timer-a': [
    'Agenda dial',
    [2, 2, 2, 2, 2],
    [2, 2, 2, 2, 1.5],
    [2, 2, 2, 2, 1.5],
    'The ring makes the current turn easy to see. The agenda stays legible while you borrow time. Small handles make precise adjustments harder.',
  ],
  'timer-b': [
    'Sliding agenda',
    [2, 2, 2, 2, 2],
    [2, 1.5, 2, 2, 1.5],
    [2, 2, 2, 2, 2],
    'The boundary is exactly where the time changes. Lock the end time, then drag to redistribute seconds. Short turns can crowd the scale.',
  ],
  'timer-c': [
    'The sand timer',
    [2, 2, 2, 2, 2],
    [2, 2, 1.5, 2, 2],
    [1.5, 2, 2, 1.5, 1.5],
    'The hourglass makes the handoff feel tangible. It gives up the full agenda view. The vertical grip changes total time, with a separate transfer control.',
  ],
  'debate-a': [
    'The debate floor',
    [2, 2, 2, 2, 2],
    [2, 1.5, 1.5, 2, 2],
    [1.5, 2, 2, 2, 2],
    'The speaker, selected claim and evidence sit together. Strong for moderation, though the other side’s evidence takes another selection.',
  ],
  'debate-b': [
    'Evidence crossing',
    [2, 2, 2, 2, 2],
    [2, 1.5, 2, 1.5, 2],
    [2, 2, 1.5, 2, 1.5],
    'You can test an assumption in front of both sides. The river calculator is useful for this question. Other topics rely on the regular evidence view.',
  ],
  'debate-c': [
    'The hearing',
    [2, 2, 2, 2, 2],
    [2, 2, 2, 2, 1.5],
    [2, 2, 2, 2, 1.5],
    'The first wording, correction and dispute remain visible together. The record is easy to audit. The speakers have less visual presence.',
  ],
  'poll-a': [
    'Open ballot',
    [2, 2, 2, 2, 2],
    [2, 2, 2, 2, 1.5],
    [2, 2, 2, 2, 1.5],
    'Each route has a large target and a count. Drag to change a vote. The direct layout also works with longer choices.',
  ],
  'poll-b': [
    'Move your vote',
    [2, 2, 2, 2, 2],
    [1.5, 1.5, 1.5, 1.5, 2],
    [1.5, 2, 2, 1.5, 1.5],
    'The pearls make a switch visible immediately. Equal slices represent choices, not vote share. Counts and long labels compete for space.',
  ],
  'poll-c': [
    'Crossing model',
    [2, 2, 2, 2, 2],
    [2, 1.5, 1.5, 2, 2],
    [1.5, 2, 2, 2, 1.5],
    'Moving a ballot onto a bridge makes the decision concrete. Confirmation protects against accidental drops but costs a click. Other topics use a neutral layout.',
  ],
  'mixed-a': ['Combined room'],
  'mixed-b': ['Combined room'],
  'mixed-c': ['Combined room'],
};
const features = {
  timer: 'Agenda editing, duration controls, redistribution, handoff, shared recovery.',
  poll: 'Question and choices, vote changes, ballot ownership, close and reopen, shared recovery.',
  debate: 'Claim capture, revision history, sources, scoring and review, shared recovery.',
};
const tools = [];
const expected = {};
const stamps = [
  'firstCaption',
  'lastCaption',
  'delegate',
  'model',
  'dispatch',
  'http',
  'returned',
  'store',
  'frame',
  'peerFrame',
  'both',
  'audio',
];
for (const tool of codes)
  for (const ed of 'abc') {
    const id = tool + '-' + ed,
      dir = 'runs/suite-' + ed + '-' + tool + '/';
    if (!existsSync(dir + 'video.json')) continue;
    const x = read(dir + 'result.json'),
      video = read(dir + 'video.json'),
      trace = read(dir + 'trace.json')[0];
    if (!x.live || x.status !== 'complete' || x.steps.length !== (tool === 'mixed' ? 7 : 9))
      throw Error('Unfinished run ' + id);
    const [name, cov, style, ix, review] = desc[id];
    const unique = (rows) => [...new Map(rows.filter((r) => r.id && r.usage).map((r) => [r.id, r])).values()];
    function usage(rows) {
      const requests = unique(rows);
      const input = total(requests.map((r) => r.usage.input_tokens || 0));
      const cached = total(requests.map((r) => r.usage.input_tokens_details?.cached_tokens || 0));
      const out = total(requests.map((r) => r.usage.output_tokens || 0));
      return { requests: requests.length, input, cached, out, tokens: input + out };
    }
    const stats = usage(trace.filter((e) => e.what.startsWith('response.') && e.usage));
    const steps = x.steps.map((s) => {
      const key = tool + s.n;
      if (expected[key] && expected[key] !== s.sha256) throw Error('Mismatched audio ' + key);
      expected[key] = s.sha256;
      const both = s.ms.frame != null && s.ms.peerFrame != null ? Math.max(s.ms.frame, s.ms.peerFrame) : null;
      const at = Math.max(0, one((s.firstAudible - video.videoEpoch) / 1000 - 0.32));
      const calls = s.calls.map(
        (e) =>
          e.args?.timerCommand || e.args?.pollCommand || e.args?.debateCommand || e.args?.action || e.name,
      );
      return {
        n: s.n,
        text: s.text,
        goal: s.goal,
        sha: s.sha256,
        words: s.text.trim().split(/\s+/).length,
        duration: one((s.lastAudible - s.firstAudible) / 1000),
        at,
        mode: s.mode,
        caption: s.caption.trim(),
        reply: s.reply.trim(),
        audible: s.audible,
        pass: s.passed,
        hold: tool === 'mixed' ? !!s.ambiguous : s.n === 8,
        clarification: s.clarification,
        parts: s.parts,
        ms: { ...s.ms, both },
        calls,
        mutations: s.mutations,
        ...usage(s.responses),
      };
    });
    const succeeded = steps.filter((s) => s.pass && !s.hold && s.ms.both != null);
    const pass = steps.filter((s) => s.pass).length;
    const ms = Object.fromEntries(
      stamps.map((k) => [
        k,
        median(
          (k === 'audio' ? steps.filter((s) => s.mode === 'conversation') : succeeded).map((s) => s.ms[k]),
        ),
      ]),
    );
    const max = succeeded.length ? Math.max(...succeeded.map((s) => s.ms.both)) : null;
    const direct = succeeded.filter((s) => s.calls.length === 1).length;
    const human = Math.round(Math.max(...x.human.frames) - x.human.at);
    const tokensPer = succeeded.length ? Math.round(stats.tokens / succeeded.length) : null;
    const edits = steps.filter((s) => s.n !== 1 && s.n !== 8 && s.pass).length;
    const long = steps.filter((s) => [3, 6, 8, 9].includes(s.n) && s.pass).length;
    const grades =
      tool === 'mixed'
        ? null
        : [
            ratio(direct, 8),
            ratio(edits + Number(x.human.passed) + Number(x.reload), 9),
            ratio(long, 4),
            total(cov),
            total(style),
            total(ix),
            tokensPer && stats.tokens ? one(Math.min(10, 80000 / tokensPer)) : 0,
            ms.both ? one(Math.min(10, 15000 / ms.both)) : 0,
          ];
    const flags = steps.filter((s) => !s.pass).map((s) => s.n);
    const voiceSeconds = Math.max(
      ...trace.filter((e) => e.what === 'session.usage.updated').map((e) => e.usage?.active_seconds || 0),
      0,
    );
    const row = {
      id,
      ed,
      tool,
      name,
      review,
      ratings: { cov, style, ix },
      pass,
      flags,
      changed: succeeded.length,
      direct,
      edits,
      long,
      ms,
      max,
      voiceSeconds,
      seconds: one(video.sourceDuration),
      calls: total(steps.map((s) => s.calls.length)),
      ...stats,
      tokensPer,
      human,
      setup: x.human.action,
      setupPass: x.human.passed,
      reload: x.reload,
      session: { model: x.session?.model, agent: x.session?.agent, tier: x.session?.tier },
      grades,
      overall: grades ? one(mean(grades)) : null,
      steps,
    };
    tools.push(row);
    console.log(
      id,
      pass,
      flags,
      ms.both,
      stats.tokens,
      tokensPer,
      row.overall,
      row.reload,
      'audio',
      steps.map((s) => (s.audible ? 1 : 0)).join(''),
    );
  }
const scored = tools.filter((t) => t.tool !== 'mixed');
const accepted = scored.flatMap((t) => t.steps.filter((s) => s.pass && !s.hold));
const med = Object.fromEntries(stamps.map((k) => [k, median(accepted.map((s) => s.ms[k]))]));
const summary = {
  count: scored.length,
  pass: total(scored.map((t) => t.pass)),
  n: scored.length * 9,
  changed: accepted.length,
  median: med,
  totalTokens: total(scored.map((t) => t.tokens)),
  cached: total(scored.map((t) => t.cached)),
  replies: total(scored.flatMap((t) => t.steps.map((s) => Number(s.audible)))),
  costly: median(accepted.map((s) => s.ms.both - s.ms.model)),
};
const data = { scores, defs, tools, summary, features };
writeFileSync('report/results.json', JSON.stringify(data, null, 2));
const details = [
  [
    'Tool',
    'Branch',
    'Turn',
    'Goal',
    'Script',
    'Heard',
    'Result',
    'Calls',
    'Mode',
    'Audio received',
    'Clip seconds',
    'Speech seconds',
    'Words',
    ...stamps.map((k) => k + ' ms'),
    'Model responses',
    'Input',
    'Cached input',
    'Output',
    'Total',
    'Audio SHA256',
  ],
];
for (const t of tools)
  for (const s of t.steps)
    details.push([
      t.tool,
      t.ed.toUpperCase(),
      s.n,
      s.goal,
      s.text,
      s.caption,
      s.pass ? 'Pass' : 'Miss',
      s.calls.join(' + '),
      s.mode,
      s.audible,
      s.at,
      s.duration,
      s.words,
      ...stamps.map((k) => s.ms[k]),
      s.requests,
      s.input,
      s.cached,
      s.out,
      s.tokens,
      s.sha,
    ]);
writeFileSync(
  'report/turns.csv',
  details
    .map((row) => row.map((x) => '"' + String(x ?? '').replaceAll('"', '""') + '"').join(','))
    .join('\r\n') + '\r\n',
);
console.log(JSON.stringify(summary));
