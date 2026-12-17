import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { ConnectionSettings } from '../../shared/connections';

test('the room has one place to connect Linear and discover usable canvas apps', async ({ page }) => {
  let status: ConnectionSettings = { linear: 'disconnected', mcp: [] };
  const sent: { action: string; body: unknown }[] = [];
  await page.route('**/api/connections**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET') return route.fulfill({ json: status });
    if (request.method() === 'PUT' || request.method() === 'POST') {
      sent.push({ action: path, body: request.postDataJSON() });
    }
    if (path === '/api/connections/linear') {
      status = { ...status, linear: request.method() === 'DELETE' ? 'disconnected' : 'settings' };
    } else if (path === '/api/connections/mcp/discover') {
      return route.fulfill({
        json: {
          tools: [
            { name: 'inspect', title: 'Inspect record', hasView: true },
            { name: 'notes', title: 'List notes', hasView: false },
          ],
        },
      });
    } else if (path === '/api/connections/mcp') {
      status = {
        ...status,
        mcp: [{ id: 'fixture', title: 'Demo toolkit', tools: ['inspect'], source: 'settings' }],
      };
    }
    return route.fulfill({ json: status });
  });
  await page.route('**/api/mcp/profiles', (route) => route.fulfill({ json: { profiles: status.mcp } }));
  await page.goto(`/r/${randomBytes(16).toString('hex')}`);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: 'Room settings', exact: true }).click();
  const roomSettings = page.getByLabel('Room settings', { exact: true });
  await roomSettings.getByRole('button', { name: 'Connected apps', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Connected apps', exact: true });
  const linear = panel.getByRole('region', { name: 'Linear', exact: true });
  await linear.getByText('Standup profile lookup', { exact: true }).click();
  const key = linear.getByLabel('Read-only Linear API key', { exact: true });
  await expect(key).toHaveAttribute('type', 'password');
  await key.fill('fixture-key');
  await linear.getByRole('button', { name: 'Connect Linear', exact: true }).click();
  await expect(panel.getByRole('status')).toHaveText('Linear is ready for Standup profile lookup.');
  await expect(key).toHaveValue('');
  await expect(
    linear.getByText('Read-only profile lookup is available from Standup → Connect my work.'),
  ).toBeVisible();
  expect(sent[0]).toEqual({ action: '/api/connections/linear', body: { token: 'fixture-key' } });

  await panel.getByText('Connect a custom MCP App', { exact: true }).click();
  await panel.getByLabel('App name', { exact: true }).fill('Demo toolkit');
  await panel.getByLabel('MCP endpoint', { exact: true }).fill('https://example.com/mcp');
  await panel.getByRole('button', { name: 'Discover tools' }).click();
  const connect = panel.getByRole('button', { name: 'Connect MCP App', exact: true });
  await panel.getByRole('checkbox', { name: 'List notes', exact: true }).check();
  await expect(connect).toBeDisabled();
  await panel.getByRole('checkbox', { name: 'Inspect record Canvas view' }).check();
  await connect.click();
  await expect(panel.getByRole('status')).toHaveText(
    'The app is available under Add to room → Connected app.',
  );
  expect(sent[2]).toEqual({
    action: '/api/connections/mcp',
    body: {
      endpoint: 'https://example.com/mcp',
      title: 'Demo toolkit',
      tools: ['notes', 'inspect'],
    },
  });
  await panel.getByRole('button', { name: 'Close connected apps' }).click();
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: /^Connected app Choose/ }).click();
  await expect(page.getByRole('combobox', { name: 'MCP app profile' })).toHaveValue('fixture');
  await expect(page.getByRole('combobox', { name: 'MCP app tool' })).toHaveValue('inspect');
  await page.getByRole('button', { name: 'Manage connected apps', exact: true }).click();
  await expect(panel.getByText('Demo toolkit', { exact: true })).toBeVisible();
});
