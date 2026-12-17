import assert from 'node:assert/strict';
import test from 'node:test';
import { activityCommandSchema, activitySchema, makeActivity } from '../shared/activity';
import { selectedDocumentSources } from '../shared/document-sources';
import { makeObject, type RoomState } from '../shared/room';
import { parseTimedCaptions } from '../shared/video-transcript';
import { ActivityAuthority } from '../server/activities/authority';
import { applyActivityCommand, appendUtterance } from '../server/activities/activity-mutations';
import { reduceMeeting } from '../server/activities/meeting-transitions';
import { loadPublicCaptions } from '../server/youtube-captions';
import { finiteJson } from '../server/tldraw-storage';
import { generationPrompt, generationRequestSchema } from '../server/agents/contract';

test('Standup task details keep the original statement and leave work authorization with the owner', () => {
  const a = makeActivity('standup', 'casey', 'standup');
  applyActivityCommand(a, { type: 'seat', name: 'Casey', sideId: null }, 'casey', 'seat');
  appendUtterance(a, {
    id: 'statement',
    text: 'Casey will update the demo once the mock is ready.',
    at: 123,
    speakerName: 'Casey',
    speakerId: 'casey',
    sideId: null,
    source: 'typed',
  });
  const confirm = () => {
    throw new Error('Creating task details must not confirm a blocker');
  };
  const authority = new ActivityAuthority('/unused-activity-key', Buffer.alloc(32, 1));
  const roomId = 'b'.repeat(32);
  reduceMeeting(
    roomId,
    a,
    { type: 'blocker', title: 'Mock to review', ownerId: 'casey' },
    'casey',
    'add-blocker',
    authority,
    confirm,
  );
  const blockedBy = [a.meeting.blockers[0].id];
  const payload = {
    type: 'commitment' as const,
    title: 'Update demo',
    prompt: 'Change the intro',
    ownerId: 'casey',
    blockedBy,
    dueDate: '2026-12-18',
    priority: 'urgent' as const,
    utteranceId: 'statement',
  };
  assert.ok(
    reduceMeeting(
      roomId,
      a,
      activityCommandSchema.parse(payload),
      'casey',
      'add-commitment',
      authority,
      confirm,
    ),
  );
  const item = activitySchema.parse(a).meeting.commitments[0];
  assert.equal(item.dueDate, '2026-12-18');
  assert.equal(item.priority, 'urgent');
  assert.equal(item.source?.utteranceId, 'statement');
  assert.equal(item.source?.quote, a.utterances[0].text);
  assert.equal(item.jobId, null);
  assert.equal(item.authorizedBy, null);
  assert.ok(
    reduceMeeting(
      roomId,
      a,
      { type: 'commitment-details', commitmentId: item.id, dueDate: null, priority: 'low' },
      'casey',
      'edit-details',
      authority,
      confirm,
    ),
  );
  assert.equal(a.meeting.commitments[0].dueDate, null);
  assert.equal(a.meeting.commitments[0].source?.utteranceId, 'statement');
  assert.throws(
    () =>
      reduceMeeting(
        roomId,
        a,
        { ...payload, utteranceId: 'wrong-room' },
        'casey',
        'bad-source',
        authority,
        confirm,
      ),
    /still retained/,
  );
  const legacy = {
    type: 'commitment' as const,
    title: 'Follow up',
    prompt: 'Write an update',
    ownerId: 'casey',
    blockedBy,
  };
  assert.ok(reduceMeeting(roomId, a, legacy, 'casey', 'legacy-commitment', authority, confirm));
  assert.doesNotThrow(() => finiteJson(a.meeting.commitments[1]));

  assert.equal(activityCommandSchema.safeParse({ ...payload, dueDate: '2026-02-31' }).success, false);
});

test('Debate saves manual sources, bookmarks and per-version scores alongside the fact-check lifecycle', () => {
  const a = makeActivity('debate', 'casey', 'debate');
  applyActivityCommand(
    a,
    { type: 'claim', text: 'The proposed path is longer.', utteranceId: null, sideId: null },
    'casey',
    'claim',
  );
  const claim = a.claims[0];
  const url = 'https://example.com/survey';
  applyActivityCommand(
    a,
    { type: 'claim-source', claimId: claim.id, url, quote: 'The route is 4 km.' },
    'casey',
    'source',
  );
  applyActivityCommand(a, { type: 'claim-score', claimId: claim.id, value: 78 }, 'casey', 'score');
  applyActivityCommand(
    a,
    { type: 'source-bookmark', claimId: claim.id, url, bookmarked: true },
    'casey',
    'bookmark',
  );
  applyActivityCommand(a, { type: 'research', claimId: claim.id }, 'casey', 'check');
  const saved = activitySchema.parse(a);
  assert.equal(saved.claims[0].manualSources?.[0].quote, 'The route is 4 km.');
  assert.equal(saved.claims[0].score?.value, 78);
  assert.equal(saved.claims[0].score?.version, claim.version);
  assert.equal(saved.claims[0].research.status, 'pending');
  assert.equal(saved.claims[0].review, 'open');
  assert.deepEqual(saved.sourceBookmarks, [url]);
  assert.throws(
    () =>
      applyActivityCommand(
        a,
        {
          type: 'source-bookmark',
          claimId: claim.id,
          url: 'https://example.com/unknown',
          bookmarked: true,
        },
        'casey',
        'unknown',
      ),
    /saved source/,
  );
  assert.equal(
    activityCommandSchema.safeParse({
      type: 'claim-source',
      claimId: claim.id,
      url: 'file:///index',
      quote: 'Unsafe input',
    }).success,
    false,
  );
  applyActivityCommand(
    a,
    {
      type: 'correct',
      claimId: claim.id,
      text: 'Corrected distance.',
      sideId: null,
      reason: 'New wording',
    },
    'casey',
    'correct',
  );
  assert.notEqual(claim.score?.version, claim.version);
  assert.notEqual(claim.manualSources?.[0].version, claim.version);
});

test('only selected shared documents give a request their bounded source text', () => {
  const a = makeObject(
    'widget',
    'a',
    { x: 0, y: 0 },
    { capability: 'document', state: { markdown: 'Quarterly results' } },
  );
  const b = makeObject(
    'widget',
    'b',
    { x: 0, y: 0 },
    { capability: 'document', state: { markdown: 'Private unselected draft' } },
  );
  const c = makeObject(
    'widget',
    'c',
    { x: 0, y: 0 },
    { capability: 'kanban', state: { markdown: 'Other widget state' } },
  );
  assert.deepEqual(
    selectedDocumentSources([a, b, c], [a.id, c.id]).map((source) => source.text),
    ['Quarterly results'],
  );
  assert.equal(selectedDocumentSources([a, b, c], []).length, 0);
  const room: RoomState = {
    id: 'a'.repeat(32),
    title: 'Workshop',
    revision: 0,
    objects: [a, b, c],
    events: [],
  };
  const input = {
    roomId: room.id,
    prompt: 'Use the attached source',
    provider: 'sol',
    position: { x: 0, y: 0 },
    contextSourceIds: [a.id],
  };
  const planner = JSON.parse(generationPrompt(generationRequestSchema.parse(input), room));
  assert.deepEqual(
    planner.selectedSources.map((source: { text: string }) => source.text),
    ['Quarterly results'],
  );
  assert.deepEqual(planner.selectedWidgets, []);
  assert.ok(!JSON.stringify(planner).includes('Private unselected draft'));
  const docs = Array.from({ length: 6 }, () =>
    makeObject(
      'widget',
      'a',
      { x: 0, y: 0 },
      { capability: 'document', state: { markdown: 'a'.repeat(6000) } },
    ),
  );
  const selected = selectedDocumentSources(
    docs,
    docs.map((doc) => doc.id),
  );
  assert.equal(selected.length, 4);
  assert.equal(
    selected.reduce((sum, doc) => sum + doc.text.length, 0),
    12000,
  );
  assert.ok(selected.every((doc) => doc.truncated));
});

test('caption import reads timed VTT/SRT cues and the public loader only fetches the registered YouTube origin', async () => {
  const vtt =
    'WEBVTT\n\n00:03.250 --> 00:06.000\n<b>Demo &amp; notes</b>\n\n00:08.000 --> 00:07.000\nInvalid\n';
  assert.deepEqual(parseTimedCaptions(vtt).cues, [{ start: 3.25, text: 'Demo & notes' }]);
  assert.deepEqual(parseTimedCaptions('1\r\n00:00:05,500 --> 00:00:08,000\r\nStart').cues, [
    { start: 5.5, text: 'Start' },
  ]);
  const video = 'b7aK9X5T5EE';
  const fakePage = (url: string) =>
    new Response(
      'var ytInitialPlayerResponse = ' +
        JSON.stringify({
          captions: {
            playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: url, languageCode: 'en' }] },
          },
        }) +
        ';',
    );
  const attempts: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const path = new URL(String(url));
    assert.equal(options?.redirect, 'error');
    attempts.push(path.href);
    return path.pathname === '/watch'
      ? fakePage('https://www.youtube.com/api/timedtext?v=' + video)
      : new Response(vtt);
  };
  const result = await loadPublicCaptions(video, AbortSignal.timeout(1000), fetcher);
  assert.deepEqual(result.cues, [{ start: 3.25, text: 'Demo & notes' }]);
  assert.deepEqual(attempts, [
    'https://www.youtube.com/watch?v=' + video,
    'https://www.youtube.com/api/timedtext?v=' + video + '&fmt=vtt',
  ]);
  let loads = 0;
  const empty = await loadPublicCaptions(video, AbortSignal.timeout(1000), async () => {
    loads++;
    return fakePage('https://example.com/api/timedtext?v=' + video);
  });
  assert.deepEqual(empty.cues, []);
  assert.equal(loads, 1);
});
