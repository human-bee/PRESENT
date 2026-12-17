import { randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';

const entries: Record<string, string> = {
  RetroTimerEnhanced: '[role="timer"]',
  ActionItemTracker: 'iframe[title="Task board"]',
  MeetingSummaryWidget: 'iframe[title="Meeting brief"]',
  LinearKanbanBoard: '[aria-label="Linear issue lookup"]',
  DocumentEditor: 'iframe[title="Shared document"]',
  ResearchPanel: 'iframe[title="Research panel MCP App"]',
  MemoryRecallWidget: '.memory-search',
  InfographicWidget: '[aria-label="Infographic studio"]',
  ContextFeeder: '.memory-sources form',
  CodexRemoteWidget: '.widget-title-bar',
  McpAppWidget: 'form[aria-label="Add MCP App"]',
  AIImageGenerator: '[aria-label="Image studio"]',
  YoutubeEmbed: '.video-link-entry input',
  YoutubeSearchEnhanced: 'iframe[title="YouTube search MCP App"]',
  WeatherForecast: 'iframe[title="Weather forecast MCP App"]',
  LivekitRoomConnector: '.classic-box-body',
  LivekitParticipantTile: '.classic-box-body',
  LivekitScreenShareTile: '.classic-box-body',
  LiveCaptions: '.shared-captions',
  CrowdPulseWidget: 'iframe[title="Audience Q&A"]',
  DebateScorecard: '.room-activity-debate',
  DiceWidget: 'iframe[title="Dice table"]',
  CardWidget: 'iframe[title="Shared deck"]',
  OnboardingGuide: '.classic-box-body',
  ComponentToolbox: '.classic-shortcuts',
};
async function enter(page: Page, tool: string) {
  await page.goto('/r/' + randomBytes(16).toString('hex'));
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: /^Classic library/ }).click();
  await expect(page.locator('[data-classic]')).toHaveCount(25);
  await page.locator('[data-classic="' + tool + '"]').click();
}

test('Classic library opens each tool without activating devices or paid providers', async ({ page }) => {
  test.setTimeout(150000);
  const errors: string[] = [],
    requested: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    const pathname = new URL(r.url()).pathname;
    if (
      [
        '/api/instruments/image',
        '/api/instruments/write',
        '/api/voice/session',
        '/api/media/token',
        '/api/mcp/call',
        '/api/work/start',
        '/api/agents/generate',
      ].includes(pathname)
    )
      requested.push(pathname);
  });
  for (const [key, selector] of Object.entries(entries))
    await test.step(key, async () => {
      await enter(page, key);
      await expect(page.locator(selector).first(), key).toBeVisible();
      if (selector.startsWith('iframe') && selector.includes('MCP App'))
        await expect(
          page.frameLocator(selector).frameLocator('iframe[title="MCP App view"]').locator('input').first(),
        ).toBeVisible();
    });
  expect(requested).toEqual([]);
  expect(errors).toEqual([]);
});

test('image studio keeps a draft, explicitly places it and restores history on reload', async ({ page }) => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6lQAAAABJRU5ErkJggg==',
    'base64',
  );
  const src = '/api/assets/' + 'a'.repeat(64) + '.png';
  let count = 0;
  await page.route('**/api/instruments/models', (route) =>
    route.fulfill({ json: { models: ['gpt-image-2'] } }),
  );
  await page.route('**' + src, (route) => route.fulfill({ body: png, contentType: 'image/png' }));
  await page.route('**/api/instruments/image', (route) => {
    count++;
    const input = route.request().postDataJSON();
    return route.fulfill({
      json: {
        src,
        width: 1,
        height: 1,
        prompt: input.prompt,
        mime: 'image/png',
        model: input.model,
        at: Date.now(),
      },
    });
  });
  await enter(page, 'AIImageGenerator');
  await page.getByLabel('Image prompt', { exact: true }).fill('Blue boat');
  await page.getByRole('button', { name: 'Generate image', exact: true }).click();
  await expect(page.getByAltText('Blue boat', { exact: true })).toBeVisible();
  await expect(page.locator('[data-shape-type="image"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Place on canvas' }).click();
  await expect(page.locator('[data-shape-type="image"]')).toHaveCount(1);
  await expect
    .poll(async () => {
      const id = new URL(page.url()).pathname.slice(3);
      const { room } = await (await page.request.get('/api/room/' + id)).json();
      return room.objects.length;
    })
    .toBe(2);
  await page.reload();
  await expect(page.getByLabel('Draft history')).toBeVisible();
  expect(count).toBe(1);
});

test('multi-card deal honors suit, rank and shared face state', async ({ page }) => {
  await enter(page, 'CardWidget');
  const frame = page.frameLocator('iframe[title="Shared deck"]');
  await frame.getByText('Deck settings', { exact: true }).click();
  await frame.getByLabel('Cards per deal').selectOption('3');
  await frame.getByLabel('Highest rank').fill('4');
  await frame.getByLabel('Include hearts').uncheck();
  await frame.getByText('Apply to deck', { exact: true }).click();
  await expect(frame.locator('#count')).toHaveText('12 in deck');
  await frame.getByText('Draw card', { exact: true }).click();
  await expect(frame.locator('.deck-card')).toHaveCount(3);
  await frame.getByText('Reveal', { exact: true }).first().click();
  await expect(frame.locator('.card-face.back')).toHaveCount(2);
});

test('two participants share a live pulse and keep the review score', async ({ page, browser, baseURL }) => {
  await enter(page, 'CrowdPulseWidget');
  const peer = await browser.newPage({ baseURL });
  try {
    await peer.goto(page.url());
    const a = page.frameLocator('iframe[title="Audience Q&A"]'),
      b = peer.frameLocator('iframe[title="Audience Q&A"]');
    for (const p of [a, b]) await p.getByText('Live pulse and scoreboard', { exact: true }).click();
    await a.getByText('Raise my hand', { exact: true }).click();
    await expect(b.getByText('1 raised')).toBeVisible();
    await b.getByText('Raise my hand', { exact: true }).click();
    await expect(a.getByText('2 raised')).toBeVisible();
    await a.getByText('Lock count').click();
    await expect(b.getByText('Lower my hand')).toBeDisabled();
    await a.getByLabel('Score label').fill('Team Blue');
    await a.getByText('Add score', { exact: true }).click();
    await b.getByText('+1', { exact: true }).click();
    await expect(a.locator('#scores strong')).toHaveText('1');
    await page.reload();
    await a.getByText('Live pulse and scoreboard', { exact: true }).click();
    await expect(a.locator('#scores strong')).toHaveText('1');
  } finally {
    await peer.close();
  }
});
