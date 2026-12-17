import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium, expect, test } from '@playwright/test';
import type { TLRecord } from 'tldraw';
import { recordsToRoom } from '../../shared/tldraw-adapter';

type VoiceProof = {
  startedAt: number;
  tracks: MediaStreamTrack[];
  peers: RTCPeerConnection[];
  audio: HTMLAudioElement[];
  events: { type: string; elapsedMs: number; nestedType?: string; status?: string }[];
  providerModel?: string;
  recording?: { recorder: MediaRecorder; chunks: Blob[] };
};
type ProofWindow = Window & { __voiceProof: VoiceProof };
const command = 'Present, add a sticky note saying the dragon likes tea. After adding it, say exactly: The note is ready.';
const expectedWords = /dragon likes tea/i;

test.describe.configure({ retries: 0 });
test('real GPT Live speech creates a native note from a synthetic microphone', async ({ baseURL }, info) => {
  test.skip(process.env.LIVE_VOICE !== '1', 'Opt in with LIVE_VOICE=1; this test makes a real paid GPT Live call.');
  const conversation = process.env.LIVE_VOICE_MODE === 'conversation';
  test.skip(!process.env.PRESENT_VOICE_FIXTURE && process.platform !== 'darwin', 'Provide PRESENT_VOICE_FIXTURE with the documented phrase on non-macOS hosts.');
  test.setTimeout(100_000);
  const evidence = process.env.PRESENT_VOICE_PROOF_DIRECTORY ? resolve(process.env.PRESENT_VOICE_PROOF_DIRECTORY) : resolve('docs/evidence');
  await mkdir(evidence, { recursive: true });
  const aiff = info.outputPath('voice-speech.aiff');
  const wav = process.env.PRESENT_VOICE_FIXTURE ? resolve(process.env.PRESENT_VOICE_FIXTURE) : info.outputPath('voice-input.wav');
  // An 85-second file cannot repeat the command within the 80-second safety limit.
  if (!process.env.PRESENT_VOICE_FIXTURE) {
    execFileSync('/usr/bin/say', ['-r', '155', '-o', aiff, command], { timeout: 15_000 });
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-i', aiff,
      '-af', 'adelay=3000:all=1,apad', '-t', '85', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { timeout: 15_000 });
  }
  const browser = await chromium.launch({ channel: process.env.PRESENT_E2E_BROWSER_CHANNEL || undefined, headless: true, args: [
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-audio-capture=${wav}`, '--autoplay-policy=no-user-gesture-required',
  ] });
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, permissions: ['microphone'], recordVideo: { dir: info.outputPath('voice-video'), size: { width: 960, height: 600 } } });
  const roomId = randomBytes(16).toString('hex');
  const report: Record<string, unknown> = {
    at: new Date().toISOString(), roomId, command, browser: process.env.PRESENT_E2E_BROWSER_CHANNEL || 'Playwright Chromium', mode: conversation ? 'conversation' : 'ambient',
    input: { synthetic: true, generator: process.env.PRESENT_VOICE_FIXTURE ? 'operator-supplied WAV' : 'macOS say → ffmpeg', expectedInitialSilenceMs: 3000, expectedSampleRate: 48000, expectedChannels: 1 },
    provider: 'OpenAI GPT Live', requestedModel: 'gpt-live-1.1', mockedModelResponses: false, outcome: 'failed',
  };
  await context.addInitScript(() => {
    if (window !== window.top) return;
    localStorage.setItem('present:name', 'Synthetic voice proof');
    const proof: VoiceProof = { startedAt: 0, tracks: [], peers: [], audio: [], events: [] };
    (window as unknown as ProofWindow).__voiceProof = proof;
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await capture(constraints);
      proof.tracks.push(...stream.getTracks());
      return stream;
    };
    const Original = window.RTCPeerConnection;
    const OriginalAudio = window.Audio;
    window.Audio = new Proxy(OriginalAudio, { construct(target, args) {
      const audio = new target(...args); proof.audio.push(audio); return audio;
    } });
    window.RTCPeerConnection = new Proxy(Original, {
      construct(target, args) {
        const peer = new target(...args);
        proof.peers.push(peer);
        peer.addEventListener('track', event => {
          if (event.track.kind !== 'audio' || proof.recording || !MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) return;
          const recorder = new MediaRecorder(new MediaStream([event.track]), { mimeType: 'audio/webm;codecs=opus' });
          const chunks: Blob[] = []; recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
          proof.recording = { recorder, chunks }; recorder.start(1000);
        });
        const createChannel = peer.createDataChannel.bind(peer);
        peer.createDataChannel = (label, options) => {
          const channel = createChannel(label, options);
          channel.addEventListener('message', message => {
            try {
              const event = JSON.parse(String(message.data));
              if (typeof event.type !== 'string') return;
              if (proof.events.length < 2000) proof.events.push({ type: event.type, elapsedMs: Math.round(performance.now() - proof.startedAt), nestedType: event.type === 'response.event' ? event.event?.type : undefined, status: event.event?.response?.status });
              if (event.type === 'session.started') proof.providerModel = event.session?.model;
            } catch { /* Ignore non-JSON packets; never alter a provider response. */ }
          });
          return channel;
        };
        return peer;
      },
    });
  });
  const page = await context.newPage();
  const peerContext = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await peerContext.addInitScript(() => { if (window === window.top) localStorage.setItem('present:name', 'Independent voice observer'); });
  const peerPage = await peerContext.newPage();
  let startedAt = 0;
  let failure: unknown;
  let safetyTimer: ReturnType<typeof setTimeout> | undefined;
  const requests: { route: string; status: number; elapsedMs: number; tool?: string }[] = [];
  page.on('response', response => {
    const route = new URL(response.url()).pathname;
    if (!route.startsWith('/api/voice/')) return;
    let tool: string | undefined;
    if (route === '/api/voice/tool') {
      try { tool = response.request().postDataJSON()?.name; } catch { /* No payloads or SDP in evidence. */ }
    }
    requests.push({ route, status: response.status(), elapsedMs: Date.now() - startedAt, tool });
  });
  try {
    await Promise.all([page.goto(`/r/${roomId}`), peerPage.goto(`/r/${roomId}`)]);
    await expect(page.locator('.room-status')).toHaveText('here, together');
    await expect(page.locator('.native-canvas .tl-canvas')).toBeVisible();
    await expect(page.locator('.tl-note__container')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as ProofWindow).__voiceProof.tracks.length)).toBe(0);
    await page.getByRole('button', { name: 'Start listening', exact: true }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Microphone device', exact: true }).click();
    await page.locator('.mic-picker-menu > button').first().click();
    if (conversation) {
      await page.getByRole('button', { name: 'Talk with me', exact: true }).click();
    }
    const sessionResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/voice/session', { timeout: 25_000 });
    startedAt = Date.now();
    await page.evaluate(() => { (window as unknown as ProofWindow).__voiceProof.startedAt = performance.now(); });
    safetyTimer = setTimeout(() => { void browser.close(); }, 80_000);
    await page.getByRole('button', { name: 'Start listening', exact: true }).click();
    expect((await sessionResponse).status()).toBe(200);
    report.sessionResponseMs = Date.now() - startedAt;
    await expect.poll(() => page.evaluate(() => (window as unknown as ProofWindow).__voiceProof.providerModel)).toBe('gpt-live-1.1');
    await expect(page.locator('.voice-panel')).toBeVisible();
    await page.waitForFunction(() => {
      const notes = [...document.querySelectorAll('.tl-note__container .tl-text-content')];
      const transcript = document.querySelector('.voice-transcript')?.textContent || '';
      return !!document.querySelector('.voice-error') ||
        (notes.some(note => /dragon likes tea/i.test(note.textContent || '')) && /dragon likes tea/i.test(transcript));
    }, undefined, { timeout: 40_000 });
    report.noteAndTranscriptVisibleMs = Date.now() - startedAt;
    await expect(page.locator('.voice-error')).toHaveCount(0);
    await expect(page.locator('.voice-transcript')).toContainText(expectedWords);
    await expect(page.locator('.tl-note__container .tl-text-content')).toContainText(expectedWords);
    expect(requests.some(request => request.route === '/api/voice/tool' && request.tool === 'add_note' && request.status === 200)).toBe(true);
    // GPT Live has no legacy response.done spoken-turn event. Backend completion
    // arrives nested; actual TTS playback is checked separately below.
    await expect.poll(() => page.evaluate(() => (window as unknown as ProofWindow).__voiceProof.events.some(event => event.type === 'response.event' && event.nestedType === 'response.completed' && event.status === 'completed')), { timeout: 5000 }).toBe(true);
    if (conversation) {
      await expect.poll(() => page.evaluate(async () => {
        const proof = (window as unknown as ProofWindow).__voiceProof;
        const reports = await Promise.all(proof.peers.map(peer => peer.getStats()));
        const inbound = reports.flatMap(report => [...report.values()]).some(stat => stat.type === 'inbound-rtp' && stat.kind === 'audio' && stat.bytesReceived > 1000 && stat.totalAudioEnergy > 0);
        const playback = proof.audio.some(audio => audio.srcObject && !audio.muted && !audio.paused && audio.currentTime > 0);
        return inbound && playback;
      }), { timeout: 10000 }).toBe(true);
      await expect.poll(() => page.evaluate(() => (window as unknown as ProofWindow).__voiceProof.events.some(event => event.type === 'session.output_transcript.delta'))).toBe(true);
      await expect(page.locator('.voice-transcript .assistant').filter({ hasText: /the note is ready/i })).toBeVisible({ timeout: 20000 });
      await page.waitForTimeout(2000); // Preserve the short confirmation's audio tail before stopping capture.
      report.tts = 'Nonzero received audio energy and active unmuted browser playback; no physical-speaker or intelligibility claim.';
    }
    await expect(peerPage.locator('.tl-note__container .tl-text-content')).toContainText(expectedWords);
    const canonicalResponse = await page.request.get(`/api/room/${roomId}`);
    expect(canonicalResponse.status()).toBe(200);
    const canonical = (await canonicalResponse.json()).room;
    const created = canonical.objects.find((object: { kind: string; data: { text?: string } }) => object.kind === 'note' && expectedWords.test(object.data.text ?? ''));
    expect(created).toBeTruthy();
    report.peer = { contexts: 2, physicalDevices: false, objectId: created.id, observed: true };
    if (process.env.PRESENT_VOICE_DATA_DIRECTORY) {
      const snapshotPath = resolve(process.env.PRESENT_VOICE_DATA_DIRECTORY, 'tldraw', `${roomId}.json`);
      let snapshotBytes = Buffer.alloc(0);
      await expect.poll(() => {
        try {
          snapshotBytes = readFileSync(snapshotPath);
          const snapshot = JSON.parse(snapshotBytes.toString());
          return recordsToRoom(roomId, snapshot.documents.map((document: { state: TLRecord }) => document.state)).objects.find(object => object.id === created.id);
        } catch { return undefined; }
      }).toEqual(created);
      report.disk = { path: snapshotPath, sha256: createHash('sha256').update(snapshotBytes).digest('hex'), objectMatchesCanonical: true };
    }
    await peerPage.reload();
    await expect(peerPage.locator('.room-status')).toHaveText('here, together');
    await expect(peerPage.locator('.tl-note__container .tl-text-content')).toContainText(expectedWords);
    const afterReload = await peerPage.request.get(`/api/room/${roomId}`);
    expect((await afterReload.json()).room.objects.find((object: { id: string }) => object.id === created.id)).toEqual(created);
    report.peerReload = true;
    report.runtime = { node: process.version, browser: browser.version() };
    report.outcome = 'passed';
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    failure = error;
  } finally {
    try {
      if (!page.isClosed()) {
        try {
          report.transcript = await page.locator('.voice-transcript').innerText({ timeout: 2000 }).catch(() => 'Transcript panel unavailable');
          report.notes = await page.locator('.tl-note__container .tl-text-content').allTextContents();
          report.realtime = await page.evaluate(() => {
            const { events, providerModel } = (window as unknown as ProofWindow).__voiceProof;
            return { events, providerModel };
          });
          const recording = await page.evaluate(async () => {
            const recording = (window as unknown as ProofWindow).__voiceProof.recording;
            if (!recording) return null;
            if (recording.recorder.state !== 'inactive') await new Promise<void>(resolve => { recording.recorder.addEventListener('stop', () => resolve(), { once: true }); recording.recorder.stop(); });
            const bytes = new Uint8Array(await new Blob(recording.chunks, { type: 'audio/webm' }).arrayBuffer());
            let binary = ''; for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
            return btoa(binary);
          });
          if (recording) {
            const audioPath = info.outputPath('received-tts-audio.webm');
            await writeFile(audioPath, Buffer.from(recording, 'base64'));
            await info.attach('received-tts-audio', { path: audioPath, contentType: 'audio/webm' });
          }
          await page.screenshot({ path: resolve(evidence, 'voice-live.png'), timeout: 5000 });
        } finally {
          const stop = page.getByRole('button', { name: 'Stop listening', exact: true });
          if (await stop.isVisible()) await stop.click({ timeout: 3000 });
          await expect(page.getByRole('button', { name: 'Start listening', exact: true })).toBeVisible({ timeout: 3000 });
          await expect.poll(() => page.evaluate(() => (window as unknown as ProofWindow).__voiceProof.tracks.every(track => track.readyState === 'ended')), { timeout: 3000 }).toBe(true);
          report.capturedTracksEnded = true;
          report.listeningStoppedMs = Date.now() - startedAt;
        }
      }
    } catch (error) {
      report.outcome = 'failed';
      report.cleanupError = error instanceof Error ? error.message : String(error);
      failure ??= error;
    } finally {
      clearTimeout(safetyTimer);
      await peerContext.close();
      await context.close();
      await browser.close();
      const video = page.video();
      if (video) await info.attach('gpt-live-session-video', { path: await video.path(), contentType: 'video/webm' });
      report.ownBrowserClosed = true;
      report.requests = requests;
      const body = JSON.stringify(report, null, 2);
      await writeFile(resolve(evidence, 'voice-live.json'), `${body}\n`);
      await info.attach('real-voice-proof', { body, contentType: 'application/json' });
    }
  }
  if (failure) throw failure;
});
