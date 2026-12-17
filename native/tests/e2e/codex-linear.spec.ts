import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('a Codex Linear connection stays room-scoped and publishes results only on request', async ({
  page,
}) => {
  const roomId = randomBytes(16).toString('hex');
  const accountRef = 'a'.repeat(64);
  const label = 'Test workspace';
  let selected = false;
  const requests: unknown[] = [];
  await page.route('**/api/connections/codex-linear**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/accounts')) {
      expect(request.postDataJSON()).toEqual({ roomId });
      return route.fulfill({ json: { accounts: [{ accountRef, label }] } });
    }
    if (path.endsWith('/lookup')) {
      requests.push(request.postDataJSON());
      return route.fulfill({
        json: {
          account: label,
          items: [
            {
              id: 'TEST-7',
              title: 'Keep the canvas position',
              status: 'Open',
              url: 'https://linear.app/example/issue/TEST-7',
            },
          ],
        },
      });
    }
    if (request.method() === 'PUT') {
      expect(request.postDataJSON()).toEqual({ roomId, accountRef });
      selected = true;
    }
    return route.fulfill({ json: { connection: selected ? { roomId, accountRef, label } : null } });
  });
  await page.goto(`/r/${roomId}`);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: 'Room settings', exact: true }).click();
  await page
    .getByLabel('Room settings', { exact: true })
    .getByRole('button', { name: 'Connected apps', exact: true })
    .click();
  const settings = page.getByRole('region', { name: 'Connected apps', exact: true });
  await settings.getByRole('button', { name: 'Choose Codex workspace' }).click();
  const workspace = settings.getByRole('combobox', { name: 'Codex Linear workspace' });
  await workspace.selectOption(accountRef);
  await settings.getByRole('button', { name: 'Use workspace' }).click();
  await expect(
    settings.getByText('Codex workspace · Test workspace. Read-only issue lookups.'),
  ).toBeVisible();
  await settings.getByRole('button', { name: 'Look up Linear issues' }).click();
  const lookup = page.getByRole('region', { name: 'Linear issue lookup', exact: true });
  await lookup.getByRole('searchbox', { name: 'Linear issue ID or search' }).fill('TEST-7');
  await lookup.getByRole('button', { name: 'Look up issues' }).click();
  await expect(lookup.getByText('TEST-7 · Keep the canvas position', { exact: true })).toBeVisible();
  expect(requests).toEqual([{ roomId, query: 'TEST-7' }]);
  expect((await (await page.request.get(`/api/room/${roomId}`)).json()).room.objects).toEqual([]);
  await lookup.getByRole('button', { name: 'Add results to canvas' }).click();
  await expect(lookup.getByRole('button', { name: 'Added to canvas' })).toBeDisabled();
  await expect
    .poll(
      async () => (await (await page.request.get(`/api/room/${roomId}`)).json()).room.objects[0]?.title,
    )
    .toBe('Linear issues');
  await lookup.getByRole('button', { name: 'Close Linear lookup' }).click();
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: /^Connected app Choose/ }).click();
  await page.getByRole('button', { name: 'Linear issues via Codex', exact: true }).click();
  await expect(lookup.getByText('Workspace Test workspace', { exact: true })).toBeVisible();
  await lookup.getByRole('searchbox', { name: 'Linear issue ID or search' }).fill('TEST-7');
  await lookup.getByRole('button', { name: 'Look up issues' }).click();
  await lookup.getByRole('button', { name: 'Add issue board to canvas' }).click();
  const board = page.frameLocator('iframe[title="Linear issues MCP App"]').frameLocator('iframe[title="MCP App view"]');
  await expect(board.getByText('Keep the canvas position')).toBeVisible();
  await board.getByLabel('Filter by issue status').selectOption('Open');
  await expect(board.getByText('TEST-7')).toBeVisible();
  await page.reload();
  await expect(board.getByText('Keep the canvas position')).toBeVisible();
  expect(requests).toHaveLength(2);
  await board.getByRole('button', { name:'Group by status' }).click();
  await expect(board.getByRole('heading', {name:'Open'})).toBeVisible();
  await board.getByText('Create, edit or move an issue').click();
  await board.getByLabel('Linear action').selectOption('move');
  await board.getByLabel('Linear issue ID').fill('TEST-7');
  await board.getByLabel('Requested change').fill('In progress');
  await board.getByRole('button',{name:'Prepare change'}).click();
  await expect(page.getByLabel('Ask the room')).toHaveValue(/Use Linear to move issue TEST-7/);
  await board.getByRole('button',{name:'Refresh from Linear'}).click();
  await lookup.getByRole('searchbox').fill('TEST-7');
  await lookup.getByRole('button',{name:'Look up issues'}).click();
  await lookup.getByRole('button',{name:'Share updates on this board'}).click();
  await expect(page.locator('iframe[title="Linear issues MCP App"]')).toHaveCount(1);
  expect(requests).toHaveLength(3);
});
