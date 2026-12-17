import { expect, test } from '@playwright/test';

test('Connected apps exposes the signed-in catalog and reviews external actions in the room', async ({ page }) => {
  const github = { id: 'github_fixture', name: 'GitHub' };
  const apps = [github, ...Array.from({ length: 37 }, (_, i) => ({ id: `app_${i}`, name: `App ${i + 1}` }))];
  let approvals = 0;
  let originalRoom: string | undefined;
  await page.route('**/api/connections/codex-apps', route => route.fulfill({ json: { apps } }));
  await page.route('**/api/connections/codex-apps/run', route => {
    const request = route.request().postDataJSON();
    originalRoom ??= request.roomId;
    expect(request.roomId).toBe(originalRoom);
    expect(['GitHub', github.id]).toContain(request.app);
    if (request.prompt.startsWith('Find')) return route.fulfill({ json: {
      status: 'complete', app: github, summary: 'Found one open canvas issue.',
    } });
    expect(request.prompt).toBe('Create an issue titled Canvas zoom');
    return route.fulfill({ json: {
      status: 'review', app: github, summary: 'Ready to create the requested GitHub issue.',
      approval: { approvalId: 'approval-fixture', action: 'Create issue', tool: 'github.create_issue', parameters: { title: 'Canvas zoom' } },
    } });
  });
  await page.route('**/api/connections/codex-apps/approve', route => {
    approvals++;
    expect(route.request().postDataJSON()).toEqual({ approvalId: 'approval-fixture', roomId: originalRoom });
    return route.fulfill({ json: { status: 'complete', app: github, summary: 'Created issue FIX-9.' } });
  });
  await page.goto('/');
  await expect(page.getByText('here, together')).toBeVisible();
  await page.getByRole('button', { name: 'Room settings' }).click();
  await page.getByRole('button', { name: 'Connected apps', exact: true }).click();
  await page.getByRole('button', { name: 'Browse Codex apps' }).click();
  const panel = page.getByRole('region', { name: 'Codex apps' });
  await expect(panel.getByText('38 available through your Codex sign-in')).toBeVisible();
  const picker = panel.getByRole('combobox', { name: 'Codex app' });
  await expect(picker.locator('option')).toHaveCount(39);
  await picker.selectOption(github.id);
  await panel.getByLabel('What should the app do?').fill('Find the open canvas issues');
  await panel.getByRole('button', { name: 'Run app request' }).click();
  await expect(panel.getByText('Found one open canvas issue.')).toBeVisible();
  await panel.getByRole('button', { name: 'Close Codex apps' }).click();

  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('textbox', { name: 'Ask the room' }).fill('Use GitHub to Create an issue titled Canvas zoom');
  await page.getByRole('button', { name: 'Create with agent' }).click();
  const review = panel.getByRole('region', { name: 'Review app action' });
  await expect(review.getByText(/Canvas zoom/)).toBeVisible();
  expect(approvals).toBe(0);
  await review.getByRole('button', { name: 'Approve app action' }).click();
  await expect(panel.getByText('Created issue FIX-9.')).toBeVisible();
  expect(approvals).toBe(1);
});

test('a delegated voice app request opens its private result without speaking the result back', async ({ page, context }) => {
  await context.grantPermissions(['microphone']);
  await page.route(url => url.pathname.startsWith('/api/voice/'), route =>
    new URL(route.request().url()).pathname === '/api/voice/session'
      ? route.fulfill({ contentType: 'application/sdp', body: 'v=0\r\n' })
      : route.fulfill({ json: { ok: true } }));
  const app = { id: 'spotify_fixture', name: 'Spotify' };
  await page.route('**/api/connections/codex-apps', route => route.fulfill({ json: { apps: [app] } }));
  await page.route('**/api/connections/codex-apps/run', route => {
    expect(route.request().postDataJSON()).toMatchObject({ app: 'Spotify', prompt: 'find an acoustic playlist' });
    return route.fulfill({ json: { status: 'complete', app, summary: 'Found a private playlist result.' } });
  });
  await page.addInitScript(() => {
    const sent: string[] = [];
    Object.defineProperty(window, 'fixtureVoiceEvents', { value: sent });
    class FixturePeer {
      readonly iceGatheringState = 'complete';
      localDescription: { sdp: string } | undefined;
      channel = {
        readyState: 'open',
        send: (data: string) => {
          sent.push(data);
          if (JSON.parse(data).type === 'session.close') this.emit({ type: 'session.closed' });
        },
        close() {},
        onmessage: (_message: { data: string }) => {},
      };
      emit(event: unknown) { this.channel.onmessage({ data: JSON.stringify(event) }); }
      createDataChannel() { return this.channel; }
      addTrack() {}
      getReceivers() { return []; }
      close() {}
      async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' }; }
      async setLocalDescription(offer: { sdp: string }) { this.localDescription = offer; }
      async setRemoteDescription() {
        this.emit({ type: 'session.started' });
        const receive = (event: object) => this.emit({ type: 'response.event', delegation_id: 'fixture', event });
        const response = { id: 'resp_fixture' };
        receive({ type: 'response.created', response });
        receive({ type: 'response.output_item.done', response, item: {
          type: 'function_call', name: 'room_canvas', call_id: 'call_fixture',
          arguments: JSON.stringify({ action: 'codex_app', app: 'Spotify', text: 'find an acoustic playlist' }),
        } });
        receive({ type: 'response.completed', response });
      }
    }
    Object.defineProperty(window, 'RTCPeerConnection', { value: FixturePeer, configurable: true });
  });
  await page.goto('/');
  await expect(page.getByText('here, together')).toBeVisible();
  await page.getByRole('button', { name: 'Start listening', exact: true }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Microphone device', exact: true }).click();
  await page.locator('.mic-picker-menu > button').first().click();
  await page.getByRole('button', { name: 'Start listening', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Codex apps' }).getByText('Found a private playlist result.')).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { fixtureVoiceEvents: string[] }).fixtureVoiceEvents);
  const response = sent.map(message => JSON.parse(message)).find(event => event.item?.type === 'function_call_output');
  expect(JSON.parse(response.item.output)).toEqual({ status: 'app_request_started', app: 'Spotify', resultLocation: 'connected_apps' });
  expect(sent.join('')).not.toContain('Found a private playlist result.');
  await page.getByRole('button', { name: 'Stop listening' }).click();
});
