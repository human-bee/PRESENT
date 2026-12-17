import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('the shared request shape preserves failed sends and only retries on request', async ({ page, browser, baseURL }) => {
  const roomId = randomBytes(16).toString('hex');
  const url = new URL('/r/' + roomId, baseURL).href;
  const text = 'Keep the canvas zoom when I refresh.\nAdd a reset control & keyboard shortcut.';
  const submissions: Array<{ requestId: string; text: string }> = [];
  const receipt = { status: 'submitted', threadId: 'fixture-task', turnId: 'fixture-turn', screenshotAttached: false };
  const summary = 'Canvas zoom is restored after a refresh.';
  let ready = false;
  let verified = false;
  await page.route('**/api/feature-requests/verify', route => {
    const { requests } = route.request().postDataJSON();
    return route.fulfill({ json: requests.map((ref: object) => ({ ...ref, check: {
      status: verified ? 'verified' : 'not_found', threadId: receipt.threadId, turnId: receipt.turnId,
      checkedAt: Date.now(), message: verified ? 'Original message confirmed.' : 'No such thread in Codex.',
    } })) });
  });
  await page.route('**/api/feature-requests', route => {
    submissions.push(route.request().postDataJSON());
    return submissions.length === 1 ? route.fulfill({ status: 503, json: { error: 'Codex unavailable.' } }) :
      route.fulfill({ json: receipt });
  });
  await page.route('**/api/feature-requests/live', route => route.fulfill({ json: {} }));
  await page.route('**/api/feature-requests/status', route => {
    const { requests } = route.request().postDataJSON();
    return route.fulfill({ json: requests.map((ref: object) => ({
      ...ref, threadId: receipt.threadId, fix: ready ? { threadId: receipt.threadId, summary, at: Date.now() } : undefined,
    })) });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value: string) => { (window as any).copiedRequest = value; },
    } });
  });
  await page.goto(url);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  const open = async () => {
    await page.getByRole('button', { name: 'Add to room', exact: true }).click();
    await page.getByRole('button', { name: 'Request a feature', exact: true }).click();
  };
  await open();
  const card = page.locator('.tl-shape .request-board');
  const input = card.getByRole('textbox', { name: 'What should change?' });
  const id = await card.getAttribute('id');
  await expect(card.getByText('Send to Codex')).toBeDisabled();
  await input.fill(text);
  await card.getByText('Copy request').click();
  expect(await page.evaluate(() => (window as any).copiedRequest)).toContain(text);
  await card.getByText('Save draft').click();
  await expect(card.getByText('Saved', { exact: true })).toBeVisible();
  await card.getByText('Resume').click();
  await open();
  await expect(card).toHaveCount(1);
  await expect(input).toHaveValue(text);
  expect(submissions).toHaveLength(0);
  await card.getByText('Send to Codex').click();
  await expect(card.getByText('Codex unavailable.')).toBeVisible();
  await page.goto(url + '?view=roomos&focus=' + id!.slice(6));
  await expect(page).toHaveURL(url + '?focus=' + id!.slice(6));
  await expect(card).toHaveAttribute('id', id!);
  await expect(input).toHaveValue(text);
  await expect(card.getByText('Needs attention')).toBeVisible();
  await card.getByRole('button', { name: 'Report what just happened' }).click();
  await expect(card.getByText('Last voice command')).toBeVisible();
  await card.getByRole('button', { name: /Ready to retest/ }).click();
  await expect(card.getByText('No fixes are waiting for a retest.')).toBeVisible();
  await card.getByRole('button', { name: 'Requests', exact: true }).click();
  await expect(input).toHaveValue(text);
  await card.getByText('Copy request').click();
  expect(await page.evaluate(() => (window as any).copiedRequest)).toContain(text);
  expect(submissions).toHaveLength(1);

  const peer = await browser.newPage();
  try {
    await peer.goto(url);
    const shared = peer.locator('.tl-shape .request-board');
    await expect(shared).toHaveAttribute('id', id!);
    await expect(shared.getByText('Needs attention')).toBeVisible();
    expect(await shared.innerText()).toContain(text);
    await expect(shared.getByText('Copy request')).toBeVisible();
    await expect(shared.getByText('Retry send')).toHaveCount(0);
    await card.getByText('Retry send').click();
    await expect(card.getByText('Submitted', { exact: true })).toBeVisible();
    await expect(shared.getByText('Submitted', { exact: true })).toBeVisible();
    expect(submissions).toHaveLength(2);
    expect(submissions[1].requestId).toBe(submissions[0].requestId);
    const search = card.getByRole('searchbox');
    const link = card.getByRole('link', { name: /Open Codex task/ });
    await expect(card.getByText('Receipt only')).toBeVisible();
    await expect(link).toHaveCount(0);
    await search.fill('unknown-thread');
    await expect(card.getByText('No matching requests.')).toBeVisible();
    await search.fill('KEYBOARD');
    await expect(card.getByText('Receipt only')).toBeVisible();
    await search.fill(receipt.threadId);
    await card.getByRole('button', { name: 'Verify thread' }).click();
    await expect(card.getByText('Thread not found')).toBeVisible();
    await expect(link).toHaveCount(0);
    verified = true;
    await card.getByRole('button', { name: 'Check again' }).click();
    await expect(card.getByText('Verified in Codex')).toBeVisible();
    await expect(link).toHaveAttribute('href', 'codex://threads/fixture-task');
    await search.fill('');
    expect(submissions).toHaveLength(2);

    ready = true;
    await card.getByRole('button', { name: /Ready to retest/ }).click();
    await expect(card.getByText(summary)).toBeVisible();
    await expect(card.getByRole('link', { name: /Open Codex task/ })).toHaveAttribute('href', 'codex://threads/fixture-task');
    await expect(shared.getByText(summary)).toBeVisible();
    await expect(shared.getByText('Needs human testing')).toBeVisible();
    await expect(shared.getByRole('link', { name: /Open Codex task/ })).toHaveCount(0);
    await card.getByRole('button', { name: 'Still broken' }).click();
    await expect(shared.getByText('Still broken')).toBeVisible();
    await card.getByRole('button', { name: 'Passed' }).click();
    await expect(shared.getByText('Retest passed')).toBeVisible();
    await page.reload();
    await expect(card.getByText('Retest passed')).toBeVisible();
    expect(submissions).toHaveLength(2);
    await shared.getByText('New draft').click();
    await shared.locator('textarea').fill('Allow better keyboard control.');
    await shared.getByText('Save draft').click();
    await card.getByRole('button', { name: 'Requests', exact: true }).click();
    await expect(card.getByText('Allow better keyboard control.')).toBeVisible();
    await shared.getByText('Discard', { exact: true }).click();
    await expect(card.getByText('Discarded')).toBeVisible();
    await expect(card.getByText('Allow better keyboard control.')).toHaveCount(0);
    await expect(card.getByText(summary)).toBeVisible();
    expect(submissions).toHaveLength(2);
  } finally { await peer.close(); }
});

test('browser agent can prepare a shared request while an existing human draft stays intact', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const tools: Record<string, (args: { text: string }) => Promise<unknown>> = {};
    Object.defineProperty(window, 'featureTools', { value: tools });
    Object.defineProperty(document, 'modelContext', {
      value: {
        registerTool: (tool: {
          name: string;
          execute: (args: { text: string }) => Promise<unknown>;
        }) => {
          tools[tool.name] = tool.execute;
        },
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const roomId = randomBytes(16).toString('hex');
  await page.goto(`/r/${roomId}`);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.waitForFunction(() => Boolean((window as any).featureTools?.present_draft_feature_request));
  const draft = (text: string) =>
    page.evaluate((text) => (window as any).featureTools.present_draft_feature_request({ text }), text);
  expect(await draft('Add an export for selected notes.')).toEqual({
    status: 'draft_opened',
    sent: false,
  });
  const panel = page.getByRole('region', { name: 'Feature requests', exact: true });
  const input = panel.getByRole('textbox', { name: 'What should change?' });
  await expect(input).toHaveValue('Add an export for selected notes.');
  await input.fill('Export the selected notes as Markdown.');
  expect(await draft('Replace the current request.')).toEqual({
    status: 'existing_draft_preserved',
    sent: false,
  });
  await expect(input).toHaveValue('Export the selected notes as Markdown.');
  const box = await panel.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
  await expect(page.locator('.tl-shape .request-board')).toHaveCount(1);
});


test('room requests converge across separate browser histories, touch edits and refresh', async ({ page, browser, baseURL }) => {
  const url = new URL('/r/' + randomBytes(16).toString('hex'), baseURL).href;
  const tablet = await browser.newPage({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
  const requestId = randomUUID(), sessionId = randomUUID();
  const receipt = { status: 'submitted', threadId: 'private-task', turnId: 'private-turn', screenshotAttached: false };
  const title = 'Restore the last voice command';
  const fix = 'Report now survives a refresh.';
  let sends = 0;
  try {
    for (const client of [page, tablet]) {
      await client.route('**/api/feature-requests', route => { sends++; return route.abort(); });
      await client.route('**/api/feature-requests/history', route => route.fulfill({ json: client === page
        ? [{ requestId, sessionId, status: 'submitted', title, text: title, submittedAt: Date.now(), receipt }] : [] }));
      await client.route('**/api/feature-requests/status', route => route.fulfill({ json: client === page
        ? [{ requestId, sessionId, threadId: receipt.threadId, fix: { threadId: receipt.threadId, summary: fix, at: 123 } }] : [] }));
    }
    await page.goto(url);
    await page.getByRole('button', { name: 'Add to room', exact: true }).click();
    await page.getByRole('button', { name: 'Request a feature', exact: true }).click();
    const board = page.locator('.tl-shape .request-board');
    const other = tablet.locator('.tl-shape .request-board');
    await expect(board.locator('.request-row[data-status=ready]')).toHaveCount(1);
    await tablet.goto(url);
    await expect(other).toHaveAttribute('id', (await board.getAttribute('id'))!);
    const ready = (root: typeof board) => root.getByRole('button', { name: /Ready to retest 1/ });
    await expect(ready(other)).toBeVisible();
    await ready(other).tap();
    await expect(other.getByText(fix)).toBeVisible();
    await expect(other.getByText(/private-task|private-turn|Receipt only/)).toHaveCount(0);
    await expect(other.getByRole('button', { name: 'Passed' })).toHaveCount(0);
    await other.getByText('New draft').tap();
    await Promise.all([board.locator('textarea').fill('Desktop request'), other.locator('textarea').fill('Tablet request')]);
    await Promise.all([board.getByText('Save draft').click(), other.getByText('Save draft').tap()]);
    const titles = (root: typeof board) => root.locator('.request-headline').allTextContents();
    await expect.poll(() => titles(board)).toHaveLength(3);
    await expect.poll(() => titles(other)).toEqual(await titles(board));
    await other.getByRole('button', { name: 'Constellation' }).tap();
    const pieces = page.locator('.request-piece');
    await expect(pieces).toHaveCount(3);
    const linked = tablet.locator('.request-piece').filter({ hasText: title });
    await linked.getByRole('button', { name: 'Expand request' }).tap();
    await expect(page.locator('.request-piece[data-expanded=true]')).toContainText(fix);
    await linked.getByRole('button', { name: 'Back to requests' }).tap();
    await expect(tablet.locator('.request-piece[data-expanded=true]')).toHaveCount(0);
    const pieceIds = () => pieces.evaluateAll(shapes => shapes.map(s => s.id).sort());
    const original = await pieceIds();
    await other.getByRole('button', { name: 'Fold', exact: true }).tap();
    await expect(pieces).toHaveCount(0);
    await other.getByRole('button', { name: 'Constellation' }).tap();
    await expect.poll(pieceIds).toEqual(original);
    await tablet.reload();
    await expect(ready(other)).toBeVisible();
    await expect.poll(() => titles(other)).toEqual(await titles(board));
    await ready(board).click();
    await board.getByRole('button', { name: 'Passed' }).click();
    await expect(other.locator('.request-row[data-status=passed]')).toHaveCount(1);
    await expect(tablet.locator('.request-piece[data-status=passed]')).toHaveCount(1);
    await expect(other.getByRole('button', { name: /Ready to retest 0/ })).toBeVisible();
    expect(sends).toBe(0);
  } finally { await tablet.close(); }
});
