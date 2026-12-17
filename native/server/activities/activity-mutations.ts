import { MAX_DEBATE_CLAIMS } from '../../shared/debate';
import { safeEvidenceUrl } from '../../shared/evidence';
import { createHash, randomUUID } from 'node:crypto';
import {
  activityTemplates,
  chartSchema,
  makeClaim,
  type Activity,
  type ActivityCommand,
  type Utterance,
} from '../../shared/activity';
import { RoomError } from '../room-store';
export const hashId = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
export const failActivity = (message: string): never => {
  throw new RoomError(message, 409);
};
export function activityEvent(a: Activity, actor: string, text: string, id: string = randomUUID()) {
  a.events.push({ id, actor, text: text.slice(0, 300), at: Date.now() });
}
export function changeTopic(a: Activity, topic: string, utteranceId?: string) {
  if (a.topic === topic) return;
  a.topic = topic;
  delete a.crossing;
  a.epoch++;
  const start = utteranceId ? a.utterances.findIndex((u) => u.id === utteranceId) : a.utterances.length;
  for (const [i, u] of a.utterances.entries()) {
    if (i >= start) {
      u.epoch = a.epoch;
      u.sideId = null;
    } else if (['pending', 'running'].includes(u.extraction)) {
      u.extraction = 'off';
      u.error = 'A newer topic superseded this enrichment.';
    }
  }
  a.sides = activityTemplates[a.kind].lanes.map((name, i) => ({ id: `${a.id}-side-${i}`, name, color: i }));
  a.seats.forEach((s) => {
    s.sideId = null;
  });
}
export function appendUtterance(
  a: Activity,
  value: Omit<Utterance, 'interpretation' | 'captureProof' | 'epoch' | 'extraction' | 'error' | 'model' | 'elapsedMs'>,
) {
  if (a.utterances.some((u) => u.id === value.id)) return;
  a.utterances.push({
    ...value,
    captureProof: '',
    interpretation: null,
    epoch: a.epoch,
    extraction: a.ambient ? 'pending' : 'off',
    error: null,
    model: null,
    elapsedMs: null,
  });
}
export function applyActivityCommand(a: Activity, command: ActivityCommand, actor: string, requestId: string) {
  if (command.type === 'comparison-retry') { const c = a.comparisons.find(c => c.id === command.comparisonId && c.source.epoch === a.epoch) ?? failActivity('That comparison belongs to an earlier topic.'); if (['failed', 'uncertain'].includes(c.status)) { c.status = 'pending'; c.error = null; } }
  const seat = a.seats.find((s) => s.actor === actor);
  if ('sideId' in command && command.sideId && command.type !== 'side' && !a.sides.some((s) => s.id === command.sideId))
    failActivity('Choose a side in this activity.');
  if (command.type === 'configure') {
    changeTopic(a, command.topic);
    a.ambient = command.ambient;
    a.autoResearch = command.autoResearch;
  }
  if (command.type === 'seat') {
    if (!seat && a.seats.length >= 24) failActivity('All activity seats are filled.');
    if (seat) Object.assign(seat, { name: command.name, sideId: command.sideId });
    else a.seats.push({ actor, name: command.name, sideId: command.sideId });
  }
  if (command.type === 'side') {
    const side = a.sides.find((s) => s.id === command.sideId);
    if (command.sideId && !side) failActivity('That side no longer exists.');
    if (side) side.name = command.name;
    else {
      if (a.sides.length >= 6) failActivity('This activity supports up to six perspectives.');
      a.sides.push({ id: `side-${hashId([actor, requestId])}`, name: command.name, color: a.sides.length });
    }
  }
  if (command.type === 'crossing') {
    if (a.kind !== 'debate') failActivity('Choose a debate to compare crossing times.');
    const { walk = 4, ride = 2, wait = 3 } = a.crossing ?? {};
    a.crossing = { walk: command.walk ?? walk, ride: command.ride ?? ride, wait: command.wait ?? wait };
    activityEvent(a, actor, `Crossing estimate · walk ${a.crossing.walk} min · ride ${a.crossing.ride} min · wait ${a.crossing.wait} min`, requestId);
  }
  if (command.type === 'score') {
    if (a.kind !== 'debate') failActivity('Manual scoring is available in debate activities.');
    const side = a.sides.find(item => item.id === command.sideId) ?? failActivity('Choose a side in this debate.');
    side.manualScore = command.value;
    activityEvent(a, actor, `${side.name} scored ${command.value} / 100`, requestId);
  }
  if (command.type === 'say')
    appendUtterance(a, {
      id: `speech-${hashId([actor, requestId])}`,
      text: command.text,
      at: Date.now(),
      source: 'typed',
      speakerId: actor,
      speakerName: seat?.name ?? 'Participant',
      sideId: seat?.sideId ?? null,
    });
  if (command.type === 'attribute') {
    const u =
      a.utterances.find((u) => u.id === command.utteranceId) ??
      failActivity('That conversation entry is no longer retained.');
    const speaker = a.seats.find((s) => s.actor === command.speakerId);
    if (command.speakerId && !speaker) failActivity('Choose a seated participant.');
    u.speakerId = command.speakerId;
    u.speakerName = speaker?.name ?? 'Shared microphone';
    u.sideId = command.sideId;
    for (const c of a.claims.filter((c) => c.utteranceId === u.id)) {
      c.speakerId = u.speakerId;
      c.sideId = u.sideId;
    }
    // Human attribution is visible context; it does not turn a shared microphone into authenticated personal capture.
  }
  if (command.type === 'extract') {
    const u =
      a.utterances.find((u) => u.id === command.utteranceId) ??
      failActivity('That conversation entry is no longer retained.');
    if (u.epoch !== a.epoch) failActivity('This belongs to an earlier topic. Continue it in a new contribution.');
    if (!['pending', 'running'].includes(u.extraction)) {
      u.extraction = 'pending';
      u.error = null;
    }
  }
  if (command.type === 'claim') {
    if (a.claims.length >= (a.kind === 'debate' ? MAX_DEBATE_CLAIMS : 24)) failActivity('The claim board is full.');
    const u = command.utteranceId ? a.utterances.find((u) => u.id === command.utteranceId) : null;
    if (command.utteranceId && !u) failActivity('That conversation entry is no longer retained.');
    a.claims.push({
      ...makeClaim(`claim-${hashId([actor, requestId])}`, {
        text: command.text,
        utteranceId: u?.id ?? null,
        sideId: command.sideId,
        speakerId: u ? u.speakerId : actor,
        origin: 'participant',
      }),
      epoch: a.epoch,
      quote: u?.text ?? command.text,
    });
  }
  if ('claimId' in command) {
    const c = a.claims.find((c) => c.id === command.claimId) ?? failActivity('That claim no longer exists.');
    if (command.type === 'correct') {
      c.corrections = [...c.corrections, { actor, at: Date.now(), text: c.text, reason: command.reason }].slice(-6);
      c.text = command.text;
      c.sideId = command.sideId;
      c.version++;
      delete c.insight;
      delete c.questionId;
      c.review = 'open';
      c.research = { status: 'idle', token: '', version: c.version, error: null, elapsedMs: null };
    }
    if (command.type === 'review') {
      c.review = command.review;
      c.corrections = [...c.corrections, { actor, at: Date.now(), text: c.text, reason: command.reason }].slice(-6);
    }
    if (['claim-source', 'claim-score', 'source-bookmark', 'claim-verify', 'claim-contribution', 'withdraw-contribution'].includes(command.type) && (a.kind !== 'debate' || c.epoch !== a.epoch)) {
      failActivity('Choose a claim from the current debate.');
    }
    if (command.type === 'claim-source') {
      const url = safeEvidenceUrl(command.url) ?? failActivity('Use a valid source URL.');
      const sources = c.manualSources ?? [];
      if (!sources.some(item => item.url === url && item.quote === command.quote && item.version === c.version)) {
        if (sources.length >= 5) failActivity('This claim already has five participant sources.');
        c.manualSources = [...sources, {
          id: `source-${hashId([actor, requestId])}`, url, quote: command.quote, actor, at: Date.now(), version: c.version,
        }];
        activityEvent(a, actor, 'Attached a participant source to a claim', requestId);
      }
    }
    if ((command.type === 'claim-verify' || command.type === 'claim-contribution') && command.version !== c.version)
      failActivity('The claim changed. Review its current wording and try again.');
    if (command.type === 'claim-verify') {
      if (command.verified) {
        if (!c.manualSources?.some(source => source.version === c.version && source.quote && safeEvidenceUrl(source.url)))
          failActivity('Attach an exact quote and source URL for this version first.');
        c.evidenceVerification = { actor, at: Date.now(), version: c.version };
      } else delete c.evidenceVerification;
      activityEvent(a, actor, command.verified ? 'Marked claim evidence verified' : 'Cleared claim evidence verification', requestId);
    }
    if (command.type === 'claim-contribution') {
      a.debateContributions ??= [];
      const contributions = a.debateContributions;
      if (contributions.length >= 80) failActivity('The debate has reached its contribution limit.');
      contributions.push({
        id: `contribution-${hashId([actor, requestId])}`, claimId: c.id, claimVersion: c.version, claimText: c.text,
        relation: command.relation, text: command.text, actor, at: Date.now(), withdrawn: false,
      });
      activityEvent(a, actor, 'Linked a contribution to a claim', requestId);
    }
    if (command.type === 'withdraw-contribution') {
      const contribution = a.debateContributions?.find(item => item.claimId === c.id && item.id === command.contributionId)
        ?? failActivity('That contribution is no longer available.');
      if (contribution.actor !== actor) failActivity('Only the author can withdraw this contribution.');
      contribution.withdrawn = true;
      activityEvent(a, actor, 'Withdrew a contribution', requestId);
    }
    if (command.type === 'claim-score') {
      if (command.value === null) delete c.score;
      else c.score = { value: command.value, actor, at: Date.now(), version: c.version };
      activityEvent(a, actor, command.value === null ? 'Cleared a claim score' : `Scored a claim ${command.value} / 100`, requestId);
    }
    if (command.type === 'source-bookmark') {
      const url = safeEvidenceUrl(command.url) ?? failActivity('Use a valid source URL.');
      const bookmarks = new Set(a.sourceBookmarks ?? []);
      if (command.bookmarked) {
        const known = c.manualSources?.some(source => source.url === url) || c.evidence?.sources.some(source => safeEvidenceUrl(source.url) === url);
        if (!known) failActivity('Choose a saved source from this claim.');
        if (!bookmarks.has(url) && bookmarks.size >= 40) failActivity('This debate already has 40 bookmarked sources.');
        bookmarks.add(url);
      } else bookmarks.delete(url);
      a.sourceBookmarks = [...bookmarks];
    }
    if (command.type === 'research' && !['running', 'pending'].includes(c.research.status))
      c.research = {
        status: 'pending',
        token: hashId([actor, requestId]),
        version: c.version,
        error: null,
        elapsedMs: null,
      };
  }
  if (command.type === 'visual') {
    if (a.visuals.length >= 8) failActivity('This activity has reached its visual limit.');
    a.visuals.push({
      id: `visual-${hashId([actor, requestId])}`,
      epoch: a.epoch,
      quote: '',
      utteranceId: null,
      sideId: command.sideId,
      query: command.query,
      status: 'pending',
      error: null,
      images: [],
    });
  }
  if (command.type === 'chart') {
    if (a.charts.length >= 6) failActivity('This activity has reached its chart limit.');
    a.charts.push(
      chartSchema.parse({
        ...command.chart,
        epoch: a.epoch,
        id: `chart-${hashId([actor, requestId])}`,
        suppliedBy: actor,
      }),
    );
  }
  activityEvent(
    a,
    actor,
    command.type === 'correct' || command.type === 'review'
      ? `${command.type}: ${command.reason}`
      : `Room action: ${command.type}`,
    requestId,
  );
}
