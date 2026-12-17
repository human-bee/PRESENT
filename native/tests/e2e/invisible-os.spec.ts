import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { initialSnapshot } from '../../server/tldraw-persistence';

const room = () => `/r/${randomBytes(16).toString('hex')}`;

test('one canvas keeps the same editor, timer and undo when using room settings', async ({ page }) => {
  const path = room();
  await page.goto(path);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await expect(page.locator('.view-menu, .compare-views, .welcome')).toHaveCount(0);
  await expect(page.locator('.tlui-main-toolbar--horizontal')).toHaveCount(1);
  await expect(page.locator('.tlui-style-panel').first()).toBeVisible();
  const canvas = await page.locator('.tl-canvas').first().elementHandle();
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: /^A moment/ }).click();
  const timer = page.getByRole('timer').first();
  await expect(timer).toHaveText('5:00');
  await page.getByLabel('Timer duration').selectOption('60000');
  await expect(timer).toHaveText('1:00');
  await page.getByRole('button', { name: 'Room settings', exact: true }).click();
  await page.getByLabel('Video layout').selectOption('corners');
  await page.getByRole('button', { name: 'Version history', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Version history' })).toBeVisible();
  await page.getByLabel('Close version history').click();
  await page.getByRole('button', { name: 'Previous rooms', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Previous rooms' })).toBeVisible();
  await page.getByLabel('Close previous rooms').click();
  await expect(page.getByLabel('Video layout')).toHaveValue('corners');
  await page.getByLabel('Close settings').click();
  await expect(timer).toHaveText('1:00');
  expect(await canvas?.evaluate(element => element.isConnected)).toBe(true);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(timer).toHaveText('5:00');
});

function checkIn(page: Page) {
  return page.frameLocator('iframe[title*="Standup check-in"]').frameLocator('iframe[title="MCP App view"]');
}

test('old comparison and room links open one room and share live standup updates', async ({ page, browser, baseURL }) => {
  const path = room();
  const peer = await browser.newPage({ baseURL });
  try {
    await page.goto(path + '?view=compare');
    await peer.goto(path + '?view=roomos&pane=roomos');
    for (const client of [page, peer]) {
      await expect(client.locator('.room-status')).toHaveText('here, together');
      await expect(client).toHaveURL(path);
      await expect(client.locator('.tl-canvas')).toHaveCount(1);
      await expect(client.getByRole('button', { name: /Switch view/ })).toHaveCount(0);
    }
    await page.getByRole('button', { name: 'Add to room', exact: true }).click();
    await page.getByRole('button', { name: /^Standup check-in/ }).click();
    const input = checkIn(page);
    await input.getByLabel('Your name').fill('Avery');
    await input.getByLabel('Yesterday').fill('Made the first prototype');
    await input.getByLabel('Next').fill('Get feedback from the group');
    await input.getByRole('button', { name: 'Share update' }).click();
    await expect(checkIn(peer).getByText('Made the first prototype')).toBeAttached();
    await peer.getByRole('button', { name: 'Add to room', exact: true }).click();
    await peer.getByRole('button', { name: /^A moment/ }).click();
    await expect(page.getByRole('timer').first()).toHaveText('5:00');
    await page.reload();
    await expect(checkIn(page).getByText('Get feedback from the group')).toBeAttached();
  } finally { await peer.close(); }
});

async function importClassic(page: Page, path: string, fixtures: readonly (readonly [string, object])[]) {
  const original = initialSnapshot();
  const shapes = fixtures.map(([type, props], i) => ({
    id: `shape:compat${i}`, typeName: 'shape', type, parentId: 'page:page', index: `a${i + 1}`,
    x: 450 * (i % 2), y: 350 * Math.floor(i / 2), rotation: 0, opacity: 1, isLocked: false,
    meta: {}, props: { ...props, w: 420, h: 318 },
  }));
  const records = [...original.documents.map(item => item.state), ...shapes];
  const store = Object.fromEntries(records.map(record => [record.id, record]));
  await page.setViewportSize({ width: 1536, height: 1024 });
  await page.goto(path);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: 'Room settings', exact: true }).click();
  await page.getByLabel('Import a .tldr file').setInputFiles({
    name: 'Classic.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ document: { schema: original.schema, store } })),
  });
  await expect(page.locator('.classic-box')).toHaveCount(fixtures.length);
}

test('Classic shape families import as editable objects and persist while changing layout', async ({ page }) => {
  const path = room();
  await importClassic(page, path, [
    ['custom', { name: 'RetroTimerEnhanced', customComponent: 'clock-1', state: { durationSeconds: 60, remainingSeconds: 60 }, pinned: false, pinnedX: 0, pinnedY: 0, userResized: false }],
    ['mermaid_stream', { name: 'Project map', mermaidText: 'graph LR\n A[Plan] --> B[Review]', compileState: 'ok', keepLastGood: true }],
    ['infographic', {}],
    ['toolbox', { name: 'Instruments' }],
  ]);
  await expect(page.locator('.classic-box img')).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText('1:00');
  await page.getByLabel('Chart values').fill('Design 18\nCode 25');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: 'Room settings', exact: true }).click();
  await page.getByLabel('Video layout').selectOption('gallery');
  await page.getByLabel('Close settings').click();
  await expect(page.getByText('Design', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.getByRole('button', { name: 'Look up Linear issues', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Linear issue lookup' })).toBeVisible();
  await expect.poll(async () => {
    const { snapshot } = await (await page.request.get(`/api/room/${path.split('/').at(-1)}/document`)).json();
    return snapshot.documents.map(({ state }: { state: { type?: string } }) => state.type).filter(Boolean).sort();
  }).toEqual(['custom', 'infographic', 'mermaid_stream', 'toolbox']);
});

test('Classic claims and task copies use the current room tools without deleting either source', async ({ page }) => {
  await importClassic(page, room(), [
    ['custom', { name: 'ActionItemTracker', customComponent: 'tasks', state: { items: [{
      id: 'one', title: 'Edit the agenda', assignee: 'Morgan', dueDate: '2026-12-18', priority: 'urgent', status: 'blocked',
    }] } }],
    ['custom', { name: 'DebateScorecard', customComponent: 'score', state: { topic: 'Remote standups',
      claims: [{ id: 'topic', side: 'NEG', quote: 'Time zones can make live check-ins difficult.' }],
    } }],
  ]);
  await page.getByRole('button', { name: 'Copy tasks to a task board' }).click();
  const board = page.frameLocator('iframe[title="Task board"]');
  await expect(board.getByLabel('Task title')).toHaveValue('Edit the agenda');
  await expect(board.getByLabel('Task owner')).toHaveValue('Morgan');
  await expect(board.getByLabel('Task status')).toHaveValue('Blocked');
  await page.getByRole('button', { name: 'Fit everything', exact: true }).click();
  await page.getByRole('button', { name: /^Bring 1 claim/ }).click();
  const debate = page.getByRole('region', { name: 'Debate activity', exact: true });
  await expect(debate.locator('.claim-card')).toContainText('Time zones can make live check-ins difficult.');
  await page.getByRole('button', { name: 'Fit everything', exact: true }).click();
  await expect(page.locator('.classic-box')).toHaveCount(2);
  await expect(board.getByLabel('Task owner')).toHaveValue('Morgan');
});
