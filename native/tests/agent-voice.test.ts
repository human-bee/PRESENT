import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { randomBytes } from 'node:crypto';
import { createRealtimeEvents, voiceError, type VoiceEvent, type ToolCall } from '../src/voice/realtime-events';
import { createVoiceSession } from '../server/agents/voice-session';
import { closeRoomStore, getCanvasRecords, mutateCanvas } from '../server/room-store';
import { readTranscriptWindow } from '../shared/transcript';
after(closeRoomStore);
test('Live uses completed output items, deduplicates tools, and waits for results before continuing', async () => {
  const sent: unknown[] = []; let count = 0; let release!: () => void;
  const events = createRealtimeEvents({ current: () => true, mode: () => 'ambient', send: e => sent.push(e), record: () => {}, status: () => {}, error: e => { throw e; }, execute: async () => { count++; await new Promise<void>(r => { release = r; }); return { ok: true }; } });
  const wrap = (event: VoiceEvent & { item?: ToolCall }) => ({ type: 'response.event', delegation_id: 'd1', event });
  await events(wrap({ type: 'response.created', response: { id: 'r1' } }));
  const call = wrap({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'c1', name: 'add_note', arguments: '{}' } });
  await events(call); await events(call);
  const done = wrap({ type: 'response.completed', response: { id: 'r1', output: [] } });
  const pending = events(done); assert.equal(sent.length, 0); release(); await pending; await events(done);
  assert.equal(count, 1); assert.deepEqual(sent.map(e => (e as { type: string }).type), ['response.item.create','response.create']);
});
test('Live captions preserve fragment identity and ignore duplicate delivery', async () => {
  const rows: [string, 'user' | 'assistant', string, boolean][] = [];
  const events = createRealtimeEvents({ current: () => true, mode: () => 'ambient', send: () => {}, record: (...args) => rows.push(args), status: () => {}, error: e => { throw e; }, execute: async () => ({}) });
  const event = { type: 'session.input_transcript.delta', event_id: 'e1', delta: 'hello ', start_ms: 0, end_ms: 200 };
  await events(event); await events(event); await events({ ...event, event_id: 'e2', delta: 'world' });
  events.flush();
  assert.deepEqual(rows.filter(r => r[3]).map(r => r[2]), ['hello world']);
});
test('Live WebRTC sends JSON transport and separates voice from backend tools', async () => {
  const original = fetch, key = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = 'test';
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/live/sessions');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.session.model, 'gpt-live-1.1'); assert.equal(body.transport.sdp, 'v=0');
    assert.equal(body.session.delegation.type, 'responses');
    const backend = body.session.delegation.responses;
    assert.equal(backend.model, 'gpt-6.2-sol');
    assert.equal(backend.reasoning.effort, 'low');
    assert.equal(backend.service_tier, 'ultrafast');
    assert.deepEqual(backend.tools.map((tool: { name: string }) => tool.name), ['room_canvas']);
    assert.equal(body.session.tools, undefined);
    assert.equal(body.session.input, undefined);
    return Response.json({ session: { id: 'live_test' }, transport: { type: 'webrtc', sdp: 'answer' } });
  };
  try { assert.equal(await createVoiceSession('v=0', new URL(`http://localhost/api/voice/session?roomId=${randomBytes(16).toString('hex')}`), new AbortController().signal), 'answer'); }
  finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; }
});

test('a new voice session receives a bounded historical excerpt from its own room', async () => {
  const roomId = randomBytes(16).toString('hex'), otherRoomId = randomBytes(16).toString('hex');
  const transcript = Array.from({ length: 16 }, (_, i) => ({ id: `past-${i}`, role: i === 14 ? 'assistant' : 'user',
    text: i === 15 ? 'The rehearsal codeword was copper lantern.' : `Earlier caption ${i}: ${'界'.repeat(800)}`,
    at: i, source: 'room-voice' }));
  mutateCanvas(roomId, { documentMeta: { present: { transcript, transcriptOmitted: 7 } } }, 'history-fixture');
  const before = readTranscriptWindow(getCanvasRecords(roomId));
  const original = fetch, key = process.env.OPENAI_API_KEY;
  const sessions: Record<string, any>[] = [];
  process.env.OPENAI_API_KEY = 'test';
  globalThis.fetch = async (_url, init) => {
    sessions.push(JSON.parse(String(init?.body)).session);
    return Response.json({ transport: { type: 'webrtc', sdp: 'answer' } });
  };
  try {
    for (const id of [roomId, otherRoomId]) await createVoiceSession('v=0', new URL(`http://localhost/api/voice/session?roomId=${id}`), new AbortController().signal);
    const [seed] = sessions[0].input;
    assert.equal(sessions[0].input.length, 1);
    assert.equal(seed.role, 'user');
    assert.equal(seed.status, 'completed');
    assert.equal(seed.content[0].type, 'input_text');
    assert.ok(Buffer.byteLength(seed.content[0].text) <= 3200);
    const excerpt = JSON.parse(seed.content[0].text);
    assert.equal(excerpt.source, 'saved-room-transcript');
    assert.equal(excerpt.captions.at(-1).text, 'The rehearsal codeword was copper lantern.');
    assert.equal(excerpt.captions.at(-2).role, 'assistant');
    assert.equal(excerpt.captions.at(-2).truncated, true);
    assert.equal(excerpt.earlierSaved, transcript.length - excerpt.captions.length);
    assert.ok(excerpt.earlierSaved > 0 && excerpt.captions.length <= 12);
    assert.equal(excerpt.transcriptOmitted, 7);
    assert.match(sessions[0].instructions,/Wait for a new spoken request/);
    assert.match(sessions[0].instructions,/Never volunteer timer/);
    assert.match(sessions[0].instructions,/verified_once/);
    assert.match(sessions[0].delegation.responses.instructions,/checkExpiry/);
    assert.match(sessions[0].delegation.responses.instructions,/recall_room/);
    assert.equal(sessions[0].delegation.responses.tools.length,1);
    assert.ok(Buffer.byteLength(JSON.stringify({...sessions[0],input:undefined}))<16000);
    assert.equal(sessions[1].input, undefined);
    assert.deepEqual(readTranscriptWindow(getCanvasRecords(roomId)), before);
  } finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; }
});

test('Live setup reports missing credentials and non-retryable access failures without leaking upstream details', async () => {
  const original = fetch, key = process.env.OPENAI_API_KEY;
  const url = new URL(`http://localhost/api/voice/session?roomId=${randomBytes(16).toString('hex')}`);
  try {
    delete process.env.OPENAI_API_KEY;
    globalThis.fetch = async () => { throw new Error('No provider request is allowed without a key'); };
    await assert.rejects(createVoiceSession('v=0', url, new AbortController().signal), { status: 503 });
    process.env.OPENAI_API_KEY = 'test';
    for (const status of [401, 403, 429, 500]) {
      globalThis.fetch = async () => new Response('private upstream account details', { status });
      await assert.rejects(createVoiceSession('v=0', url, new AbortController().signal), error => {
        assert.doesNotMatch(String(error), /private upstream/);
        assert.equal((error as { status: number }).status, status === 401 || status === 403 ? 424 : status === 429 ? 429 : 502);
        return true;
      });
    }
  } finally { globalThis.fetch = original; if (key === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = key; }
});

 test('voice network errors explain server connectivity without blaming microphone or model', () => {
  assert.match(voiceError(new TypeError('Failed to fetch')), /room server.*start listening again/);
  assert.equal(voiceError(new Error('A concrete tool validation error')), 'A concrete tool validation error');
});
