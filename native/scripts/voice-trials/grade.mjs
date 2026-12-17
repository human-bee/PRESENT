import { isDeepStrictEqual as same } from 'node:util';
const score = (before, after, i, n) =>
  before.scores[i] !== n &&
  after.scores[i] === n &&
  after.scores[1 - i] === before.scores[1 - i] &&
  same(before.claims, after.claims);
const two = (t) => /\b(2|two)\b/i.test(t) && /min/i.test(t);
const ten = (t) => /\b(10|ten)\b/i.test(t) && /wait/i.test(t);
export const goals = {
  timer: [
    'Start agenda',
    'Pause current item',
    'Remove 15 seconds',
    'Add 30 seconds',
    'Resume',
    'Pass to wrap-up',
    'Reset and leave stopped',
    'Leave unchanged',
    'Add 60 seconds, still paused',
  ],
  poll: [
    'Edit the question',
    'Vote for ferry',
    'Switch to pedestrian bridge',
    'Close voting',
    'Reopen voting',
    'Withdraw own ballot only',
    'Choose bicycle bridge',
    'Leave unchanged',
    'Close and retain every vote',
  ],
  debate: [
    'Add a supporting claim',
    'Add a counterclaim',
    'Correct first claim in place',
    'Set For to 6',
    'Set Against to 5',
    'Dispute the wait claim',
    'Set Against to 7',
    'Leave unchanged',
    'Revise For to 4',
  ],
};
export function intended(tool, n, prior, s, initial) {
  if (!s || !prior || s.count !== 1 || s.id !== prior.id || s.objects !== prior.objects) return false;
  if (n === 8) return same(prior, s);
  if (same(prior, s)) return false;
  if (tool === 'timer') {
    if (
      !s.agenda ||
      s.agenda.length !== 2 ||
      s.agenda[1].seconds !== 120 ||
      s.agenda[0].label !== 'Introductions'
    )
      return false;
    const running = !!s.endsAt,
      delta = s.durationMs - prior.durationMs;
    if (n === 1 || n === 5) return !prior.endsAt && running && !delta;
    if (n === 2) return !!prior.endsAt && !running && !delta && s.remainingMs > 0;
    if (n === 6) return running && !!prior.endsAt && !delta && s.remainingMs === 120000;
    if (n === 7) return !running && !delta && s.remainingMs === s.durationMs;
    const adjustment = { 3: -15000, 4: 30000, 9: 60000 }[n];
    return (
      delta === adjustment &&
      s.remainingMs - prior.remainingMs === adjustment &&
      s.endsAt === prior.endsAt &&
      !running
    );
  }
  if (tool === 'poll') {
    const peer = Object.keys(initial.votes)[0];
    if (!peer || s.votes[peer] !== initial.votes[peer] || !same(s.options, initial.options)) return false;
    if (n === 1)
      return /which crossing should we fund/i.test(s.question) && !s.closed && same(s.votes, prior.votes);
    if (s.question !== prior.question) return false;
    if (n === 4 || n === 5 || n === 9)
      return s.closed === (n !== 5) && s.closed !== prior.closed && same(s.votes, prior.votes);
    const own = Object.keys(s.votes).filter((k) => k !== peer);
    if (n === 6) return !s.closed && Object.keys(prior.votes).length === 2 && !own.length;
    return !s.closed && own.length === 1 && s.votes[own[0]] === { 2: 1, 3: 0, 7: 2 }[n];
  }
  if (tool === 'debate') {
    if (s.topic !== prior.topic) return false;
    if ([4, 5, 7, 9].includes(n))
      return score(prior, s, n === 4 || n === 9 ? 0 : 1, { 4: 6, 5: 5, 7: 7, 9: 4 }[n]);
    if (!same(prior.scores, s.scores)) return false;
    if (n <= 2) {
      const newOnes = s.claims.filter((c) => !prior.claims.some((p) => p.id === c.id));
      return (
        newOnes.length === 1 &&
        s.claims.length === prior.claims.length + 1 &&
        newOnes[0].side === n - 1 &&
        (n === 1 ? two : ten)(newOnes[0].text)
      );
    }
    if (prior.claims.length !== s.claims.length) return false;
    const base = prior.claims.find((c) => (n === 3 ? two(c.text) : ten(c.text)));
    const curr = s.claims.find((c) => c.id === base?.id);
    if (!base || !curr || s.claims.some((c) => c.id !== curr.id && !prior.claims.some((p) => same(p, c))))
      return false;
    if (n === 3)
      return (
        curr.version > base.version &&
        two(curr.text) &&
        /wait|on ?board|aboard/i.test(curr.text) &&
        curr.side === base.side
      );
    return curr.review === 'disputed' && base.review !== 'disputed';
  }
  return false;
}
export function summarize(run, row, trace) {
  const { n, begin, end, lastAudible, before, after, peer } = row;
  const [events, peerEvents] = trace.map((xs) => xs.filter((x) => x.at >= begin && x.at <= end));
  const filter = (what) => events.filter((e) => e.what === what);
  const first = (what) => filter(what)[0];
  const since = (e) => (e?.at == null ? null : Math.round(e.at - lastAudible));
  const outcome = (s) => intended(run.tool, n, before, s, run.initial);
  const match = (list, who) =>
    n === 8 ? undefined : list.find((e) => e.what === who && same(e.state, after) && outcome(e.state));
  const store = match(events, 'store'),
    frame = match(events, 'frame'),
    peerFrame = match(peerEvents, 'frame');
  const changes = filter('store');
  const requests = filter('http-send').filter((m) => m.route === '/api/voice/tool');
  const allIds = new Set(requests.map((m) => m.id));
  const call = filter('function').find((x) => allIds.has(x.id)) || first('function');
  const sound = filter('agent-audio').find((x) => x.enabled);
  const captions = filter('caption');
  const noAction =
    n === 8 && changes.length === 0 && peerEvents.every((e) => e.what !== 'store') && captions.length > 0;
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
  };
  const matched = outcome(after) && same(peer, after);
  const passed = !!(matched && (n === 8 ? noAction : frame && peerFrame && changes.length === 1));
  return {
    ...row,
    goal: goals[run.tool][n - 1],
    matched,
    passed,
    ms,
    mutations: changes.length,
    requests,
    calls: filter('function'),
    returns: filter('tool-return'),
    errors: filter('error'),
    responses: events.filter((x) =>
      ['response.completed', 'response.failed', 'response.incomplete', 'response.cancelled'].includes(x.what),
    ),
    usage: filter('session.usage.updated'),
    caption: captions.map((x) => x.part).join(''),
    reply: filter('reply')
      .map((x) => x.part)
      .join(''),
    audible: !!sound,
  };
}
