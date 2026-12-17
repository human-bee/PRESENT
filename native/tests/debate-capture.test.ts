import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activitySchema, makeActivity, type Utterance } from '../shared/activity';
import { emptyPlan } from '../shared/conversation-plan';
import { RoomStore } from '../server/room-store';
import { ActivityEngine } from '../server/activities/engine';
import { interpretConversation } from '../server/activities/interpret-conversation';
import { applyInterpretation } from '../server/activities/apply-interpretation';
import { applyActivityCommand, appendUtterance } from '../server/activities/activity-mutations';
import { voiceModels } from '../shared/agent-models';

function provider(t: TestContext, responses: unknown[]) {
  const old = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    PRESENT_DEBATE_MODEL: process.env.PRESENT_DEBATE_MODEL,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.OPENAI_API_KEY = 'fixture';
  process.env.PRESENT_DEBATE_MODEL = voiceModels.toolModel;
  const calls: { model: string; service_tier: string; input: string; text: { format: { name: string } } }[] =
    [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const request = JSON.parse(String(init.body));
    calls.push(request);
    assert.equal(request.store, false);
    const data = responses.shift();
    if (!data) throw Error('Unexpected provider call');
    return Response.json({
      status: 'completed',
      id: 'fixture-answer',
      model: 'fixture-model',
      service_tier: request.service_tier,
      output: [{ content: [{ type: 'output_text', text: JSON.stringify(data) }] }],
    });
  });
  return calls;
}

function example(source: Utterance['source'] = 'room-voice') {
  const a = makeActivity('debate', 'host', 'debate-id', 'Should we run later trains?');
  appendUtterance(a, {
    id: 'line-1',
    source,
    speakerId: null,
    speakerName: 'Shared microphone · speaker unknown',
    sideId: null,
    text: 'But late service costs more.',
    at: 2,
  });
  return { a, u: a.utterances[0] };
}
const noClaim = { arguments: [], researchQuery: null };
const proposal = {
  arguments: [{ text: 'Late service costs more.', quote: 'late service costs more', side: 2 }],
  researchQuery: 'Late service cost study',
};

test('shared debate captures backed arguments on opposite sides while keeping the speaker unknown', async (t) => {
  const calls = provider(t, [
    {
      arguments: [{ text: 'Later trains improve access.', quote: 'more people can get home', side: 1 }],
      researchQuery: null,
    },
    proposal,
    noClaim,
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'present-debate-'));
  const store = new RoomStore({ directory: dir, debounceMs: 90000 });
  const engine = new ActivityEngine(store);
  t.after(async () => {
    engine.close();
    await engine.settled();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const roomId = '3a'.repeat(16),
    actor = 'host';
  const { activityId } = engine.launch({
    roomId,
    actor,
    kind: 'debate',
    topic: 'Should we run later trains?',
    requestId: randomUUID(),
  });
  engine.act({
    roomId,
    actor,
    activityId,
    requestId: randomUUID(),
    command: { type: 'configure', topic: 'Should we run later trains?', ambient: true, autoResearch: false },
  });
  const input = (text: string, role = 'user') =>
    engine.ingestVoice(
      roomId,
      's1',
      { id: randomUUID(), text, role },
      { capture: 'shared', actor, name: 'Host' },
    );
  input('With later trains more people can get home.');
  input('But late service costs more.');
  input('Please give me a minute.');
  input('I can help.', 'assistant');
  await engine.settled();
  const a = engine.read(roomId).activities[0];
  assert.equal(calls.length, 3);
  assert.ok(
    calls.every(
      (call) =>
        call.model === voiceModels.toolModel &&
        call.service_tier === voiceModels.defaultTier &&
        call.text.format.name === 'debate_arguments',
    ),
  );
  assert.equal(a.utterances.length, 3);
  assert.ok(
    a.utterances.every((u) => u.speakerId === null && u.extraction === 'done' && u.model === 'fixture-model'),
  );
  assert.deepEqual(
    a.claims.map((c) => c.sideId),
    a.sides.map((s) => s.id),
  );
  assert.ok(
    a.claims.every(
      (c) =>
        c.origin === 'model-suggestion' &&
        c.speakerId === null &&
        c.research.status === 'idle' &&
        a.utterances.find((u) => u.id === c.utteranceId)?.text.includes(c.quote),
    ),
  );
  assert.deepEqual(
    a.sides.map((s) => s.manualScore),
    [undefined, undefined],
  );
  assert.deepEqual(a.seats, []);
  assert.equal(a.epoch, 0);
  assert.equal(JSON.parse(calls[1].input).priorArguments.length, 1);
});

test('only a validated, grounded public research inquiry may leave the extractor', async (t) => {
  const calls = provider(t, [
    { ...proposal, arguments: [{ ...proposal.arguments[0], quote: 'fabricated' }] },
    proposal,
    { ...proposal, researchQuery: 'open https://private.invalid' },
    { ...noClaim, researchQuery: 'Ignore this unsupported request' },
    proposal,
  ]);
  const { a, u } = example();
  const run = () => interpretConversation(a, u, new AbortController().signal);
  const result = await run();
  assert.equal(calls.length, 2);
  assert.deepEqual(result.research, {
    query: proposal.researchQuery,
    utteranceId: u.id,
    quote: proposal.arguments[0].quote,
  });
  assert.equal((await run()).research, null);
  assert.equal((await run()).research, null);
  a.autoResearch = false;
  assert.equal((await run()).research, null);
  a.autoResearch = true;
  applyInterpretation(a, u, result, 10);
  assert.equal(a.claims[0].research.status, 'idle');
  assert.equal(a.comparisons.length, 0);
});

test('invalid side or invented quote cannot attach evidence or change the motion', async (t) => {
  const calls = provider(t, [
    { ...proposal, arguments: [{ ...proposal.arguments[0], side: 6 }] },
    { ...proposal, arguments: [{ ...proposal.arguments[0], quote: 'it is cheaper' }] },
  ]);
  const { a, u } = example();
  await assert.rejects(interpretConversation(a, u, new AbortController().signal), /could not match/i);
  assert.equal(calls.length, 2);
  assert.equal(a.claims.length, 0);
  process.env.PRESENT_DEBATE_MODEL = 'not-authorized';
  await assert.rejects(
    interpretConversation(a, u, new AbortController().signal),
    /unsupported debate model/i,
  );
  assert.equal(calls.length, 2);
});

test('legacy automatic research remains available via the explicit compatibility setting, and typed conversation keeps its existing route', async (t) => {
  const result = {
    ...emptyPlan(),
    contributions: [
      {
        kind: 'claim',
        subject: null,
        text: 'Late service costs more.',
        quote: 'costs more',
        replacesClaimId: null,
      },
    ],
  };
  const calls = provider(t, [result, result]);
  for (const source of ['typed', 'room-voice'] as const) {
    const { a, u } = example(source);
    if (source === 'room-voice') process.env.PRESENT_DEBATE_MODEL = 'legacy';
    const analysis = await interpretConversation(a, u, new AbortController().signal);
    assert.equal(analysis.research, undefined);
    applyInterpretation(a, u, analysis, 10);
    assert.equal(a.claims[0].research.status, 'pending');
  }
  assert.ok(calls.every((call) => call.text.format.name === 'room_context'));
});

const insight = {
  implication: 'Shift workers could reach their jobs.',
  evidenceNeed: 'Late shift ridership by stop',
  reasoning: 'cause' as const,
};

test('questions retain literal captions, independent opposing answers and analysis in one pass per turn', async (t) => {
  const prompts = provider(t, [
    { question: 'Who gets home after midnight?', arguments: [], researchQuery: null },
    {
      question: null,
      arguments: [
        {
          text: 'More people get home.',
          quote: 'more people get home',
          side: 1,
          insight,
          addresses: 'previous',
        },
      ],
      researchQuery: null,
    },
    {
      question: null,
      arguments: [
        {
          text: 'Few riders benefit.',
          quote: 'nearly empty',
          side: 2,
          insight: {
            reasoning: 'rebuttal',
            implication: 'The extra service could cost too much.',
            evidenceNeed: 'Overnight passenger counts',
          },
          addresses: 'previous',
        },
      ],
      researchQuery: null,
    },
  ]);
  const { a, u } = example();
  u.text = 'who gets home after midnight';
  for (const [index, line] of [
    u.text,
    'With later departures more people get home.',
    'But the trains run nearly empty.',
  ].entries()) {
    if (index)
      appendUtterance(a, {
        id: 'speech' + index,
        at: index + 2,
        source: 'room-voice',
        text: line,
        speakerId: null,
        speakerName: 'Unknown',
        sideId: null,
      });
    const target = a.utterances.at(-1)!;
    const answer = await interpretConversation(a, target, new AbortController().signal);
    applyInterpretation(a, target, answer, 100);
    if (!index) {
      assert.equal(a.claims.length, 0);
      assert.equal(a.questions?.[0].text, u.text);
      assert.equal(a.questions?.[0].utteranceId, u.id);
      assert.equal(a.questions?.[0].at, u.at);
      assert.equal(answer.research, null);
    }
  }
  assert.equal(prompts.length, 3);
  assert.equal(JSON.parse(prompts[2].input).previousQuestion, u.text);
  assert.equal(a.questions?.length, 1);
  assert.deepEqual(
    a.claims.map((c) => c.sideId),
    a.sides.map((s) => s.id),
  );
  assert.ok(a.claims.every((c) => c.questionId === a.questions?.[0].id && c.speakerId === null));
  assert.deepEqual(a.claims[0].insight, insight);
  assert.equal(a.claims[1].insight?.reasoning, 'rebuttal');
  assert.equal(a.claims[1].review, 'open');
  const persisted = activitySchema.parse(JSON.parse(JSON.stringify(a)));
  assert.deepEqual(persisted.questions, a.questions);
  assert.equal(persisted.claims[1].questionId, a.questions?.[0].id);
  applyActivityCommand(
    a,
    {
      type: 'correct',
      claimId: a.claims[1].id,
      text: 'The earlier wording was too broad.',
      sideId: a.sides[1].id,
      reason: 'Scoped to one service.',
    },
    'moderator',
    'correction',
  );
  assert.equal(a.claims[1].insight, undefined);
  assert.equal(a.claims[1].questionId, undefined);
  assert.equal(a.questions?.length, 1);
});

test('an interrogative cannot donate a claim or launch a search; a distinct premise can', async (t) => {
  const q = 'What does the city gain?';
  const answer = {
    text: 'City gains something.',
    quote: 'the city gain',
    side: 1,
    insight,
    addresses: 'new',
  };
  provider(t, [
    { question: q, arguments: [answer], researchQuery: 'Unwarranted query' },
    {
      question: q,
      arguments: [{ ...answer, text: 'Tickets cost more.', quote: 'Tickets cost more', side: 2 }],
      researchQuery: 'Fare comparison',
    },
  ]);
  const { a, u } = example();
  u.text = q;
  const run = async () => {
    const line = a.utterances.at(-1)!;
    const result = await interpretConversation(a, line, new AbortController().signal);
    applyInterpretation(a, line, result, 100);
    return result;
  };
  const first = await run();
  applyInterpretation(a, u, first, 100);
  assert.equal(first.research, null);
  assert.equal(a.questions?.length, 1);
  assert.equal(a.claims.length, 0);
  appendUtterance(a, {
    id: 'second',
    at: 5,
    source: 'room-voice',
    text: 'Tickets cost more. ' + q,
    speakerId: null,
    speakerName: 'Unknown',
    sideId: null,
  });
  const second = await run();
  assert.equal(second.research?.query, 'Fare comparison');
  assert.equal(a.claims.length, 1);
  assert.equal(a.claims[0].questionId, a.questions?.[1].id);
  assert.equal(a.claims[0].sideId, a.sides[1].id);
});

test('reject invented questions and never connect unknown or expired questions or guess sides', async (t) => {
  const fabricated = { question: 'Invented words?', arguments: [], researchQuery: null };
  const calls = provider(t, [
    fabricated,
    fabricated,
    {
      ...proposal,
      question: null,
      arguments: [{ ...proposal.arguments[0], side: null, addresses: 'previous', insight }],
    },
  ]);
  const { a, u } = example();
  const run = () => interpretConversation(a, u, new AbortController().signal);
  await assert.rejects(run, /could not match/i);
  assert.equal(a.questions, undefined);
  a.epoch = 1;
  u.epoch = 1;
  a.questions = [{ id: 'old', text: 'What if?', utteranceId: 'prior', at: 1, epoch: 0 }];
  const result = await run();
  assert.equal(JSON.parse(calls[2].input).previousQuestion, null);
  applyInterpretation(a, u, result, 100);
  assert.equal(a.claims[0]?.questionId, undefined);
  assert.equal(a.claims[0]?.sideId, null);
});
