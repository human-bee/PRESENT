import assert from 'node:assert/strict';
import test from 'node:test';
import { grade, summarize } from './grade.mjs';
const before = {
  timer: { id: 't', durationMs: 300000, endsAt: null },
  poll: { id: 'p', options: ['A', 'B'], votes: { x: 0 }, closed: false },
  debate: {
    id: 'd',
    topic: 'Should rules pass?',
    epoch: 1,
    scores: [0, 0],
    sides: ['For', 'Against'],
    claims: [],
    utterances: [],
  },
};
const row = { before, kind: 'claim', side: 'For', match: 'national|congress' };
const after = structuredClone(before);
after.debate.utterances = [
  { id: 'u', source: 'room-voice', speakerId: null, text: 'We need a national framework.' },
];
after.debate.claims = [
  {
    id: 'c',
    origin: 'model-suggestion',
    version: 1,
    quote: 'national framework',
    side: 'For',
    text: 'A national framework could make sense.',
    utteranceId: 'u',
  },
];
test('model-origin claim must cite current shared mic speech and match side', () => {
  assert(grade(row, after).ok);
  for (const item of [
    { quote: 'foreign' },
    { side: 'Against' },
    { utteranceId: null },
    { origin: 'participant' },
    { text: 'other', quote: 'We need' },
  ]) {
    const bad = structuredClone(after);
    Object.assign(bad.debate.claims[0], item);
    assert(!grade(row, bad).ok);
  }
});
test('source updates must not count as poll votes or block capture', () => {
  assert(grade(row, { ...after, research: { state: { phase: 'loading' } } }).ok);
  assert(!grade(row, { ...after, poll: { ...after.poll, votes: { x: 1 } } }).ok);
  assert(!grade(row, { ...after, debate: { ...after.debate, topic: 'Different' } }).ok);
});
test('verified state and matching rendered updates required on both clients', () => {
  const t = { ...row, begin: 1, end: 20, lastAudible: 10, paint: [true, true], after, peer: after };
  const logs = [
    { at: 4, what: 'caption', part: 'We need a national framework.' },
    { at: 11, what: 'store', state: after },
    { at: 12, what: 'frame', state: after },
  ];
  const s = summarize(t, [logs, [{ at: 14, what: 'frame', state: after }]]);
  assert(s.passed);
  assert.equal(s.ms.both, 4);
  assert.equal(s.ms.firstCaption, -6);
  assert(!summarize(t, [logs, []]).passed);
  assert(!summarize({ ...t, peer: before }, [logs, logs]).passed);
});
test('only a genuine timer change scores for a direct request', () => {
  const t = { ...row, kind: 'timer', command: 'start' },
    next = { ...before, timer: { ...before.timer, endsAt: 5040 } };
  assert(grade(t, next).ok);
  assert(!grade(t, before).ok);
  assert(!grade(t, { ...after, timer: next.timer }).ok);
});
test('a question needs an exact saved caption and an independent visible desk turn', () => {
  const transcript = { id: 'q1', text: 'Which lesson did you draw?', source: 'room-voice', speakerId: null };
  const question = { id: 'question', text: transcript.text, utteranceId: 'q1' };
  const q = { ...before, debate: { ...before.debate, utterances: [transcript], questions: [question] } };
  const row = {
    kind: 'question',
    begin: 1,
    end: 30,
    lastAudible: 10,
    paint: [true, true],
    before,
    after: q,
    peer: q,
  };
  const v = { desk: { questionText: question.text, questionId: question.id, questionVisible: true } };
  const logs = [
    { at: 3, what: 'caption', part: transcript.text },
    { at: 6, what: 'http-send', role: 'user', route: '/api/voice/transcript' },
    { at: 11, what: 'store', state: q },
    { at: 15, what: 'frame', state: q, visual: v },
  ];
  const pass = summarize(row, [logs, logs]);
  assert(pass.passed && pass.legacyHold && pass.ms.both === 5);
  assert(!summarize(row, [logs.map(({ visual, ...e }) => e), logs]).passed);
  assert(!grade(row, { ...q, debate: { ...q.debate, questions: [{ ...question, text: 'Invented' }] } }).ok);
  assert(!grade(row, { ...q, debate: { ...q.debate, claims: after.debate.claims } }).ok);
  assert(!grade(row, before).ok);
});
