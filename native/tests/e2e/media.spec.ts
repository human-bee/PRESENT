import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';

type CaptureProof = { calls: number; tracks: MediaStreamTrack[]; peers: RTCPeerConnection[]; roomSockets: WebSocket[] };
type ProofWindow = Window & { __mediaProof: CaptureProof };

async function observeMedia(context: BrowserContext, name: string, hideMicrophones = false) {
  await context.addInitScript(({ name, hideMicrophones }) => {
    if (window !== window.top) return;
    localStorage.setItem('present:name', name);
    const proof: CaptureProof = { calls: 0, tracks: [], peers: [], roomSockets: [] };
    (window as unknown as ProofWindow).__mediaProof = proof;
    let revealed = !hideMicrophones;
    const enumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
    if (hideMicrophones) navigator.mediaDevices.enumerateDevices = async () => revealed ? enumerate() : [];
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      proof.calls += 1;
      if (hideMicrophones && proof.calls === 1) throw new DOMException('Fixture denied microphone access', 'NotAllowedError');
      const stream = await capture(constraints);
      proof.tracks.push(...stream.getTracks());
      if (stream.getAudioTracks().length) revealed = true;
      return stream;
    };
    const Original = window.RTCPeerConnection;
    window.RTCPeerConnection = new Proxy(Original, {
      construct(target, args) {
        const peer = new target(...args);
        proof.peers.push(peer);
        return peer;
      },
    });
    const OriginalSocket = window.WebSocket;
    window.WebSocket = new Proxy(OriginalSocket, {
      construct(target, args: ConstructorParameters<typeof WebSocket>) {
        const socket = new target(...args);
        const url = new URL(socket.url);
        if (url.pathname === '/connect' && url.searchParams.has('room') && url.searchParams.has('sessionId')) proof.roomSockets.push(socket);
        return socket;
      },
    });
  }, { name, hideMicrophones });
}

const captureState = (page: Page) => page.evaluate(() => {
  const proof = (window as unknown as ProofWindow).__mediaProof;
  return { calls: proof.calls, tracks: proof.tracks.map(track => ({ kind: track.kind, readyState: track.readyState })), peers: proof.peers.length };
});

async function incomingStats(page: Page) {
  return page.evaluate(async () => {
    const reports = await Promise.all((window as unknown as ProofWindow).__mediaProof.peers.map(peer => peer.getStats()));
    return reports.flatMap(report => [...report.values()].filter(stat => stat.type === 'inbound-rtp').map(stat => ({
      kind: stat.kind, bytesReceived: stat.bytesReceived ?? 0, framesDecoded: stat.framesDecoded ?? 0,
    })));
  });
}

test('joining and using the canvas does not capture any device or start a call', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await observeMedia(context, 'Quiet visitor');
  const page = await context.newPage();
  const tokens: string[] = [];
  page.on('request', request => { if (request.url().includes('/api/media/token')) tokens.push(request.url()); });
  try {
    await page.goto(`/r/${randomBytes(16).toString('hex')}`);
    await expect(page.locator('.room-status')).toHaveText('here, together');
    await expect(page.locator('.native-canvas .tl-canvas')).toBeVisible();
    await page.getByRole('button', { name: 'Add to room', exact: true }).click();
    await page.getByRole('button', { name: 'A thought Native sticky note', exact: true }).click();
    await page.locator('.tl-note__container').dblclick({ position: { x: 80, y: 70 } });
    await page.locator('.tl-note__container [contenteditable="true"]').fill('A quiet beginning.');
    await page.keyboard.press('Escape');
    await expect(page.locator('.tl-note__container .tl-text-content')).toContainText('A quiet beginning.');
    await page.getByRole('button', { name: "Place Quiet visitor's camera on the canvas" }).click();
    await expect(page.locator('[data-media-capability="participant"]')).toContainText('Join the call to view this tile.');
    await expect(page.getByRole('button', { name: 'Turn microphone on' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
    expect(await captureState(page)).toEqual({ calls: 0, tracks: [], peers: 0 });
    expect(tokens).toEqual([]);
  } finally { await context.close(); }
});

test('the microphone picker requests access on demand, handles denial and releases its probe', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await observeMedia(context, 'New microphone user', true);
  const page = await context.newPage();
  const connections: string[] = [];
  page.on('request', request => { if (/\/api\/(?:media\/token|voice\/session)/.test(request.url())) connections.push(request.url()); });
  try {
    await page.goto(`/r/${randomBytes(16).toString('hex')}`);
    await expect(page.locator('.room-status')).toHaveText('here, together');
    await page.getByRole('button', { name: 'Start listening', exact: true }).click({ button: 'right' });
    const trigger = page.getByRole('button', { name: 'Microphone device', exact: true });
    await expect(trigger).toContainText('Choose microphone');
    expect((await captureState(page)).calls).toBe(0);

    await trigger.click();
    const menu = page.getByRole('group', { name: 'Choose microphone' });
    await expect(menu.getByRole('status')).toContainText('Microphone access was blocked');
    expect(await captureState(page)).toEqual({ calls: 1, tracks: [], peers: 0 });
    await menu.getByRole('button', { name: 'Retry microphone access' }).click();
    const microphone = menu.locator('button[aria-pressed]').first();
    await expect(microphone).toBeVisible();
    const name = await microphone.innerText();
    await microphone.click();
    await expect(trigger).toContainText(name.trim());
    await expect(menu).toHaveCount(0);
    expect(await captureState(page)).toEqual({ calls: 2, tracks: [{ kind: 'audio', readyState: 'ended' }], peers: 0 });
    expect(connections).toEqual([]);
  } finally { await context.close(); }
});

test('two people exchange synthetic LiveKit video and audio, then stop every captured track', async ({ browser, baseURL, request }, info) => {
  test.setTimeout(90_000);
  const room = randomBytes(16).toString('hex');
  const configured = await request.post('/api/media/token', { data: { roomId: room, identity: 'e2e-config-probe', name: 'Test' } });
  const configurationMissing = configured.status() === 503 && (await configured.json()).error === 'Calls are not configured on this server yet.';
  test.skip(configurationMissing, 'LiveKit is not configured on the test server.');
  expect(configured.status()).toBe(200);
  const a = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  const b = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  await Promise.all([observeMedia(a, 'Alex'), observeMedia(b, 'River')]);
  const [alex, river] = await Promise.all([a.newPage(), b.newPage()]);
  try {
    await Promise.all([alex.goto(`/r/${room}`), river.goto(`/r/${room}`)]);
    await expect(alex.locator('.native-canvas .tl-canvas')).toBeVisible();
    await expect(river.locator('.native-canvas .tl-canvas')).toBeVisible();
    await expect(alex.locator('.person-name', { hasText: 'River' })).toBeVisible();
    expect((await captureState(alex)).calls).toBe(0);
    expect((await captureState(river)).calls).toBe(0);
    for (const page of [alex, river]) {
      await page.getByRole('button', { name: 'Start listening', exact: true }).click({ button: 'right' });
      await page.getByRole('button', { name: 'Microphone device', exact: true }).click();
      await page.locator('.mic-picker-menu > button').first().click();
      await page.keyboard.press('Escape');
    }
    const permissionChecks = await Promise.all([alex, river].map(captureState));
    for (const check of permissionChecks) expect(check.tracks.every(track => track.readyState === 'ended')).toBe(true);
    await alex.getByRole('button', { name: 'Turn camera on' }).click();
    await river.getByRole('button', { name: 'Turn camera on' }).click();
    await expect(alex.getByRole('button', { name: 'Turn camera off' })).toBeVisible({ timeout: 30_000 });
    await expect(river.getByRole('button', { name: 'Turn camera off' })).toBeVisible({ timeout: 30_000 });
    await alex.getByRole('button', { name: 'Turn microphone on' }).click();
    await river.getByRole('button', { name: 'Turn microphone on' }).click();
    await expect(alex.locator('.person video')).toHaveCount(2, { timeout: 30_000 });
    await expect(river.locator('.person video')).toHaveCount(2, { timeout: 30_000 });
    await alex.getByRole('button', { name: 'Room settings', exact: true }).click();
    for (const layout of ['right', 'corners', 'gallery', 'floating']) {
      await alex.getByLabel('Video layout').selectOption(layout);
      await expect(alex.locator('.people')).toHaveAttribute('data-layout', layout);
      await expect(alex.locator('.person video')).toHaveCount(2);
      await expect(river.locator('.people')).toHaveAttribute('data-layout', 'floating');
    }
    await alex.getByLabel('Close settings').click();
    await alex.getByRole('button', { name: "Place Alex's camera on the canvas" }).click();
    await alex.getByRole('button', { name: 'Show people previews', exact: true }).click();
    await alex.getByRole('button', { name: "Place River's camera on the canvas" }).click();
    await alex.getByRole('button', { name: 'Show people previews', exact: true }).click();
    for (const page of [alex, river]) {
      await expect(page.locator('[data-media-capability="participant"] video')).toHaveCount(2);
      await expect.poll(async () => (await incomingStats(page)).some(s => s.kind === 'video' && s.framesDecoded > 10), { timeout: 30_000 }).toBe(true);
      await expect.poll(async () => (await incomingStats(page)).some(s => s.kind === 'audio' && s.bytesReceived > 1000), { timeout: 30_000 }).toBe(true);
      await expect.poll(() => page.locator('.person video, [data-media-capability="participant"] video').evaluateAll(elements => elements.every(element => (element as HTMLVideoElement).videoWidth > 0))).toBe(true);
    }
    // Interrupt only the native tldraw transport; the real LiveKit call stays live.
    const socketsBefore = await alex.evaluate(() => (window as unknown as ProofWindow).__mediaProof.roomSockets.length);
    expect(socketsBefore).toBeGreaterThan(0);
    const framesBefore = (await incomingStats(alex)).reduce((sum, stat) => sum + stat.framesDecoded, 0);
    await alex.evaluate(() => (window as unknown as ProofWindow).__mediaProof.roomSockets.at(-1)?.close());
    await expect.poll(() => alex.evaluate(() => (window as unknown as ProofWindow).__mediaProof.roomSockets.length)).toBeGreaterThan(socketsBefore);
    await expect(alex.locator('.room-status')).toHaveText('here, together');
    await expect(alex.locator('.person video')).toHaveCount(2);
    await expect(river.locator('.person video')).toHaveCount(2);
    await expect(alex.locator('[data-media-capability="participant"] video')).toHaveCount(2);
    await expect(river.locator('[data-media-capability="participant"] video')).toHaveCount(2);
    await expect.poll(async () => (await incomingStats(alex)).reduce((sum, stat) => sum + stat.framesDecoded, 0)).toBeGreaterThan(framesBefore);
    expect((await captureState(alex)).calls).toBe(permissionChecks[0].calls + 2);
    expect((await captureState(alex)).tracks.slice(permissionChecks[0].tracks.length).every(track => track.readyState === 'live')).toBe(true);
    await alex.screenshot({ path: info.outputPath('livekit-two-way-fake-media.png') });
    const statsPath = info.outputPath('real-webrtc-stats.json');
    await writeFile(statsPath, JSON.stringify({ alex: await incomingStats(alex), river: await incomingStats(river) }, null, 2));
    await info.attach('real-webrtc-stats', { path: statsPath, contentType: 'application/json' });
    for (const [index, page] of [alex, river].entries()) {
      await page.getByRole('button', { name: 'Turn camera off' }).click();
      await page.getByRole('button', { name: 'Turn microphone off' }).click();
      await expect(page.getByRole('button', { name: 'Turn microphone on' })).toBeVisible();
      await expect.poll(async () => (await captureState(page)).tracks.every(track => track.readyState === 'ended')).toBe(true);
      expect((await captureState(page)).tracks.slice(permissionChecks[index].tracks.length).map(track => track.kind).sort()).toEqual(['audio', 'video']);
    }
    await expect(alex.locator('.person video')).toHaveCount(0);
    await expect(river.locator('.person video')).toHaveCount(0);
    await expect(alex.locator('[data-media-capability="participant"] video')).toHaveCount(0);
    await expect(river.locator('[data-media-capability="participant"] video')).toHaveCount(0);
    await expect(alex.locator('[data-media-capability="participant"] [role="status"]')).toHaveText(['Camera is off or unavailable.', 'Camera is off or unavailable.']);
  } finally { await Promise.all([a.close(), b.close()]); }
});
