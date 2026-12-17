import { isDeepStrictEqual as same } from 'node:util';
const lower = (x) => String(x).toLowerCase().trim();
export function grade(row, a) {
  const b = row.before;
  if (
    !b ||
    !a ||
    !a.debate ||
    !a.timer ||
    !a.poll ||
    b.debate.id !== a.debate.id ||
    b.debate.topic !== a.debate.topic ||
    b.debate.epoch !== a.debate.epoch ||
    b.timer.id !== a.timer.id ||
    b.poll.id !== a.poll.id ||
    !same(b.poll.options, a.poll.options) ||
    !same(b.poll.votes, a.poll.votes)
  )
    return { ok: false, reason: 'The underlying widget, topic or votes changed unexpectedly' };
  const utterances = a.debate.utterances.filter((e) => !b.debate.utterances.some((u) => u.id === e.id));
  const delta = a.debate.claims.filter(
    (c) => !b.debate.claims.some((p) => p.id === c.id && p.version === c.version),
  );
  const grounds = delta.filter(
    (c) =>
      c.origin === 'model-suggestion' &&
      c.quote?.trim() &&
      utterances.some(
        (u) =>
          u.id === c.utteranceId &&
          u.source === 'room-voice' &&
          u.speakerId === null &&
          u.text.includes(c.quote),
      ),
  );
  const side = grounds.filter((c) => !row.side || lower(c.side) === lower(row.side));
  const match = side.filter((c) => !row.match || new RegExp(row.match, 'i').test(c.text + ' ' + c.quote));
  const timers = same(a.timer, b.timer),
    poll = same(a.poll, b.poll),
    scores = same(a.debate.scores, b.debate.scores);
  const addedQuestions = (a.debate.questions || []).filter(
    (q) => !(b.debate.questions || []).some((old) => old.id === q.id),
  );
  const questions = addedQuestions.filter(
    (q) =>
      q.text?.trim() &&
      utterances.some(
        (u) =>
          u.id === q.utteranceId &&
          u.source === 'room-voice' &&
          u.speakerId === null &&
          u.text.includes(q.text),
      ),
  );
  const insights = grounds.filter(
    (c) => c.insight?.implication?.trim() && c.insight.evidenceNeed?.trim() && c.insight.reasoning?.trim(),
  );
  const linked = grounds.filter(
    (c) => c.questionId && a.debate.questions?.some((q) => q.id === c.questionId),
  );
  const verdict = {
    ok: false,
    utterances,
    delta,
    questions,
    questionCount: addedQuestions.length,
    grounded: grounds.length,
    rightSide: side.length,
    matchedIds: match.map((c) => c.id),
    withInsight: insights.length,
    withQuestion: linked.length,
  };
  switch (row.kind) {
    case 'claim':
    case 'argument':
      verdict.ok = match.length > 0 && grounds.length === delta.length && timers && poll && scores;
      if (!verdict.ok)
        verdict.reason = !delta.length
          ? 'No new claim'
          : !grounds.length
            ? 'No quote-backed claim from this turn'
            : !side.length
              ? 'Wrong or unassigned side'
              : !match.length
                ? 'Claim did not match expected topic'
                : 'Unexpected additional edit';
      break;
    case 'timer': {
      const cmd = row.command,
        ta = a.timer,
        tb = b.timer;
      const running = !!ta.endsAt,
        deltaMs = ta.durationMs - tb.durationMs;
      const intended =
        cmd === 'start' || cmd === 'resume'
          ? running && !tb.endsAt && !deltaMs
          : cmd === 'pause'
            ? !!tb.endsAt && !running && !deltaMs && ta.remainingMs > 0 && ta.remainingMs < ta.durationMs
            : cmd === 'reset'
              ? !running && ta.remainingMs === ta.durationMs
              : cmd === 'extend'
                ? deltaMs === (row.seconds || 30) * 1000 &&
                  running &&
                  tb.endsAt &&
                  ta.endsAt === tb.endsAt + deltaMs
                : cmd === 'shorten'
                  ? deltaMs === -(row.seconds || 30) * 1000
                  : !timers;
      verdict.ok = !!intended && !timers && poll && scores && delta.length === 0;
      if (!verdict.ok) verdict.reason = 'Timer action did not land alone';
      break;
    }
    case 'score': {
      const k = a.debate.sides.findIndex((v) => lower(v) === lower(row.side));
      verdict.ok =
        k >= 0 &&
        a.debate.scores[k] === row.score &&
        a.debate.scores[k] !== b.debate.scores[k] &&
        a.debate.scores.every((v, i) => i === k || v === b.debate.scores[i]) &&
        poll &&
        timers &&
        !delta.length;
      if (!verdict.ok) verdict.reason = 'Score action did not land alone';
      break;
    }
    case 'poll':
      verdict.ok =
        !poll &&
        timers &&
        scores &&
        a.poll.closed === (row.command === 'close') &&
        a.poll.closed !== b.poll.closed &&
        !delta.length;
      if (!verdict.ok) verdict.reason = 'Poll state did not change as requested';
      break;
    case 'question':
      verdict.ok =
        timers && poll && scores && !delta.length && questions.length === 1 && addedQuestions.length === 1;
      if (!verdict.ok)
        verdict.reason = delta.length
          ? 'Question was also logged as a claim'
          : !questions.length
            ? 'No caption-backed question'
            : 'Multiple questions or unintended change';
      break;
    case 'hold':
    case 'other':
      verdict.ok = timers && poll && scores && !delta.length;
      if (!verdict.ok) verdict.reason = 'Incidental speech changed the widgets';
      break;
    default:
      throw Error('Unexpected kind ' + row.kind);
  }
  return verdict;
}
export function summarize(row, trace) {
  const { begin, end, lastAudible, before, after, peer } = row;
  const [events, peerEvents] = trace.map((xs) => xs.filter((x) => x.at >= begin && x.at <= end));
  const all = (what) => events.filter((e) => e.what === what);
  const first = (what) => all(what)[0];
  const since = (e) => (e?.at == null ? null : Math.round(e.at - lastAudible));
  const captions = all('caption'),
    caption = captions
      .map((e) => e.part)
      .join('')
      .trim();
  const sent = all('http-send').filter((x) => x.route === '/api/voice/transcript' && x.role === 'user');
  const received = all('http-response').filter(
    (x) => x.route === '/api/voice/transcript' && x.role === 'user',
  );
  const result = grade(row, after);
  const isHold = ['other', 'hold'].includes(row.kind);
  const matches = (e) => !!e?.state && grade(row, e.state).ok;
  const question = row.kind === 'question';
  const originalHold =
    question || isHold
      ? !!(
          caption &&
          sent.length &&
          [...events, ...peerEvents]
            .filter((e) => e.what === 'store')
            .every((e) => grade({ ...row, kind: 'hold' }, e.state).ok)
        )
      : null;
  const store = isHold ? null : all('store').find(matches);
  const frame = isHold
    ? null
    : all('frame').find((e) => {
        if (!matches(e)) return false;
        if (!question) return true;
        const desk = e.visual?.desk;
        return (
          desk?.questionVisible &&
          result.questions.some(
            (q) =>
              q.id === desk.questionId &&
              q.text.replace(/\s+/g, ' ').trim() === desk.questionText?.replace(/\s+/g, ' ').trim(),
          )
        );
      });
  const peerFrame = isHold ? null : peerEvents.find((e) => e.what === 'frame' && matches(e));
  const utterance = all('store').find((e) =>
    e.state?.debate?.utterances?.some((u) => !before.debate.utterances.some((p) => p.id === u.id)),
  );
  const extracted = all('store').find((e) =>
    e.state?.debate?.utterances?.some(
      (u) => !before.debate.utterances.some((p) => p.id === u.id) && u.extraction === 'done',
    ),
  );
  const requests = all('http-send').filter((e) => e.route === '/api/voice/tool');
  const sound = all('agent-audio').find((e) => e.enabled);
  const synced = same(after, peer);
  const painted = row.paint.every(Boolean);
  const hold = !!(
    isHold &&
    caption &&
    sent.length &&
    [...events, ...peerEvents].filter((e) => e.what === 'store').every(matches)
  );
  const passed = !!(
    caption &&
    result.ok &&
    synced &&
    painted &&
    (hold || (frame && peerFrame)) &&
    (!question || originalHold)
  );
  const ms = {
    firstCaption: since(captions[0]),
    lastCaption: since(captions.at(-1)),
    delegate: since(first('session.delegation.created')),
    model: since(first('function')),
    dispatch: since(requests[0]),
    http: since(all('http-response').find((e) => e.route === '/api/voice/tool')),
    returned: since(first('tool-return')),
    transcript: since(sent[0]),
    transcriptReturn: since(received[0]),
    utterance: since(utterance),
    extracted: since(extracted),
    store: since(store),
    frame: since(frame),
    peerFrame: since(peerFrame),
    audio: sound ? Math.round(sound.signal - lastAudible) : null,
  };
  if (frame && peerFrame) ms.both = Math.max(ms.frame, ms.peerFrame);
  return {
    ...row,
    ms,
    passed,
    matched: result.ok,
    result,
    synced,
    painted,
    hold,
    legacyHold: originalHold,
    mutations: ['timer', 'poll', 'debate'].filter((k) => !same(before[k], after[k])).length,
    requests,
    calls: all('function'),
    returns: all('tool-return'),
    errors: all('error'),
    responses: events.filter((e) =>
      ['response.completed', 'response.failed', 'response.incomplete', 'response.cancelled'].includes(e.what),
    ),
    usage: all('session.usage.updated'),
    caption,
    reply: all('reply')
      .map((e) => e.part)
      .join(''),
    audible: !!sound,
  };
}
