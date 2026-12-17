import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

async function enter(page: Page) {
  const room = randomBytes(16).toString('hex');
  await page.goto(`/r/${room}`);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  return room;
}

async function launch(page: Page, kind: 'Standup' | 'Debate') {
  await page.getByRole('button', { name: '◈ Activities', exact: true }).click();
  await page
    .locator('.activity-template-grid button')
    .filter({ has: page.getByText(kind, { exact: true }) })
    .click();
  const dialog =
    kind === 'Debate'
      ? page.locator('.native-canvas').getByRole('region', { name: 'Debate activity', exact: true })
      : page.getByRole('dialog', { name: 'Standup room' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Adapt activity', exact: true }).click();
  await dialog.getByLabel('Follow the conversation', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Save adaptation', exact: true }).click();
  return dialog;
}

test('Standup keeps a prepared task tied to its meeting statement', async ({ page }) => {
  const room = await enter(page);
  const dialog = await launch(page, 'Standup');
  const read = async () =>
    (await (await page.request.get(`/api/activity/state?roomId=${room}`)).json()).activities[0];
  await expect.poll(async () => (await read()).seats.length).toBeGreaterThan(0);
  const statement = 'The demo can go out once the mock is ready.';
  await dialog.getByLabel('Add to the conversation', { exact: true }).fill(statement);
  await dialog.getByRole('button', { name: 'Add thought ↗', exact: true }).click();
  await expect(dialog.getByText(statement, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '+ Blocker', exact: true }).click();
  await dialog.getByLabel('Blocker', { exact: true }).fill('Mock review');
  await dialog.getByLabel('Owner', { exact: true }).selectOption({ index: 0 });
  await dialog.getByRole('button', { name: 'Track blocker', exact: true }).click();
  await expect.poll(async () => (await read()).meeting.blockers.length).toBe(1);
  await dialog.getByRole('button', { name: '+ Dependent work', exact: true }).click();
  await dialog.getByLabel('Deliverable title', { exact: true }).fill('Send demo');
  await dialog.getByLabel('Exact work for Codex', { exact: true }).fill('Update the demo intro.');
  await dialog.getByRole('combobox', { name: 'Human owner', exact: true }).selectOption({ index: 0 });
  await dialog.getByLabel('Due date', { exact: true }).fill('2026-12-18');
  await dialog.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('urgent');
  await dialog.getByRole('combobox', { name: 'Meeting statement', exact: true }).selectOption({ index: 1 });
  await dialog.getByRole('checkbox', { name: 'Mock review', exact: true }).check();
  await dialog.getByRole('button', { name: 'Prepare commitment', exact: true }).click();
  await expect(dialog.getByText('Due 2026-12-18 · Urgent priority')).toBeVisible();
  await dialog.getByText('Original meeting statement', { exact: true }).click();
  await expect(dialog.locator('.commitment-card blockquote')).toHaveText(statement);
  const saved = (await read()).meeting.commitments[0];
  expect(saved.source.quote).toBe(statement);
  expect(saved.status).toBe('blocked');
  expect(saved.jobId).toBeNull();
});

test('Debate attaches manual evidence, scores a claim and filters saved bookmarks', async ({ page }) => {
  const room = await enter(page);
  const dialog = await launch(page, 'Debate');
  const claim = 'The route is longer.';
  await dialog.getByLabel('Add to the conversation', { exact: true }).fill(claim);
  await dialog.getByRole('button', { name: 'Add thought ↗', exact: true }).click();
  await dialog.getByRole('button', { name: 'Capture claim', exact: true }).click();
  const card = dialog.locator('.claim-card').filter({ hasText: claim });
  await card.getByText('Evidence and score', { exact: true }).click();
  await card.getByLabel('Claim score', { exact: true }).fill('78');
  await card.getByRole('button', { name: 'Save claim score', exact: true }).click();
  await expect(card.getByText('Evidence and score · 78/100', { exact: true })).toBeVisible();
  await card.getByLabel('Source URL', { exact: true }).fill('https://example.com/survey');
  await card.getByLabel('Exact quote', { exact: true }).fill('The route is 4 km.');
  await card.getByRole('button', { name: 'Attach evidence', exact: true }).click();
  await expect(card.getByText('The route is 4 km.', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Bookmark source', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Remove bookmark', exact: true })).toBeVisible();
  await card.getByRole('button', { name: /Check sources/ }).click();
  await dialog.getByRole('button', { name: 'Evidence & comparisons', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'Fact-check queue' })).toContainText(claim);
  await dialog.getByLabel('Filter sources').selectOption('bookmarked');
  await expect(
    dialog
      .getByRole('region', { name: 'Debate sources' })
      .getByText('The route is 4 km.', { exact: true }),
  ).toBeVisible();
  const os = await (await page.request.get(`/api/activity/state?roomId=${room}`)).json();
  expect(os.activities[0].claims[0].score.value).toBe(78);
  expect(os.activities[0].sourceBookmarks).toContain('https://example.com/survey');
});

test('Room Memory imports and explicitly selects a shared document for the composer', async ({
  page,
}) => {
  await page.route('**/api/agents', (route) =>
    route.fulfill({
      json: {
        defaultProvider: 'sol',
        providers: [
          {
            id: 'sol',
            name: 'Sol',
            model: 'gpt-6.2-sol',
            configured: true,
            reasoning: ['low'],
            fast: false,
          },
        ],
      },
    }),
  );
  await page.route('**/api/agents/generate', (route) =>
    route.fulfill({ json: { kind: 'canvas', provider: 'sol', elapsedMs: 9 } }),
  );
  const room = await enter(page);
  await page.getByRole('button', { name: 'Room memory', exact: true }).click();
  const sources = page.getByRole('region', { name: 'Context sources', exact: true });
  await sources.getByRole('button', { name: 'Add source', exact: true }).click();
  await sources
    .getByLabel('Text or Markdown file')
    .setInputFiles({
      name: 'Roadmap.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from('# Plan\nUse the blue variant.'),
    });
  await expect(sources.getByLabel('Source title')).toHaveValue('Roadmap');
  await sources.getByRole('button', { name: 'Save as shared document', exact: true }).click();
  await sources.getByRole('checkbox', { name: 'Use Roadmap as context', exact: true }).check();
  const readSource = async () => {
    const data = await (await page.request.get(`/api/room/${room}`)).json();
    return data.room.objects.find((object: { title: string }) => object.title === 'Roadmap');
  };
  await expect
    .poll(async () => (await readSource())?.data.state.markdown)
    .toContain('Use the blue variant.');
  const saved = await readSource();
  await page.getByRole('button', { name: 'Room memory', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await page
    .getByRole('textbox', { name: 'Ask the room' })
    .fill('Use the selected source to draft a plan.');
  const request = page.waitForRequest((req) => new URL(req.url()).pathname === '/api/agents/generate');
  await page.getByRole('button', { name: 'Create with agent', exact: true }).click();
  const submitted = (await request).postDataJSON();
  expect(submitted.contextSourceIds).toContain(saved.id);
  expect(submitted.selection).not.toContain(saved.id);
});

test('YouTube transcript timestamps seek the existing player and accept imported captions', async ({
  page,
}) => {
  await page.route(/\/embed\/[a-f0-9]+\/[^/]+/, async (route) => {
    if (new URL(route.request().url()).searchParams.has('captions'))
      return route.fulfill({
        json: { cues: [{ start: 12.25, text: 'The demo begins.' }], truncated: false },
      });
    if (route.request().method() === 'HEAD') return route.fulfill({ status: 200 });
    return route.fulfill({
      contentType: 'text/html',
      body: `<script>addEventListener('message',e=>{
      const p=e.data;if(p?.type==='present:video-command')
      parent.postMessage({type:'present:video-result',requestId:p.requestId,ready:p.command==='status'||p.command==='seek',seconds:p.seconds},location.origin);
    });</script>`,
    });
  });
  await enter(page);
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('textbox', { name: 'YouTube link' }).fill('https://youtu.be/b7aK9X5T5EE');
  await page.getByRole('button', { name: 'Add video', exact: true }).click();
  await page.getByRole('button', { name: 'Transcript', exact: true }).click();
  const transcript = page.getByRole('region', { name: 'YouTube transcript' });
  await expect(transcript.getByText('The demo begins.')).toBeVisible();
  const timestamp = transcript.getByRole('button', { name: 'Seek to 00:12' });
  await timestamp.click();
  await expect(timestamp).toHaveAttribute('aria-current', 'time');
  await transcript
    .getByLabel('Import captions')
    .setInputFiles({
      name: 'fixture.srt',
      mimeType: 'application/x-subrip',
      buffer: Buffer.from('1\n00:00:22,000 --> 00:00:24,000\nImported line.\n'),
    });
  await expect(transcript.getByText('Imported line.')).toBeVisible();
  await expect(transcript.getByRole('button', { name: 'Seek to 00:22' })).toBeVisible();
});
