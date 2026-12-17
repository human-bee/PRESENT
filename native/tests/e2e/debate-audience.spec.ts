import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('one linked ballot updates both debate views and survives reload without voting for a judge', async ({
  browser,
  baseURL,
}) => {
  const host = await browser.newPage({ baseURL }),
    guest = await browser.newPage({ baseURL });
  const url = '/r/' + randomBytes(16).toString('hex');
  try {
    await Promise.all([host.goto(url), guest.goto(url)]);
    await expect(host.locator('.person')).toHaveCount(2);
    await guest.getByRole('button', { name: 'Add to room', exact: true }).click();
    await guest.getByRole('button', { name: 'A question Vote together' }).click();
    const ballot = guest.getByTestId('poll');
    await expect(ballot).toBeVisible();
    await host.getByRole('button', { name: 'Add to room', exact: true }).click();
    await host.getByRole('button', { name: /^Debate Collect/ }).click();
    const audience = host.getByTestId('debate-audience');
    const scores = host.getByTestId('scorecard-audience');
    await expect(scores).toHaveCount(0);
    await audience.getByLabel('Audience poll').selectOption({ index: 1 });
    await audience.getByLabel('Simulated audience').check();
    await expect(scores).toHaveAttribute('data-simulated', 'true');
    await expect(scores).toHaveAttribute('data-total', '0');
    await ballot.getByRole('button', { name: 'Vote for Explore a little' }).click();
    if (await ballot.locator('.poll-board').count()) await ballot.getByRole('button', { name: 'Confirm vote' }).click();
    await expect(audience).toHaveAttribute('data-counts', '1,0,0');
    await expect(scores).toHaveAttribute('data-counts', '1,0,0');
    await host.reload();
    await expect(audience).toHaveAttribute('data-simulated', 'true');
    await expect(audience).toHaveAttribute('data-total', '1');
    await ballot.getByRole('button', { name: 'Vote for Make something' }).click();
    if (await ballot.locator('.poll-board').count()) await ballot.getByRole('button', { name: 'Confirm vote' }).click();
    await expect(audience).toHaveAttribute('data-counts', '0,1,0');
    await ballot.getByRole('button', { name: 'Close poll' }).click();
    await expect(scores).toHaveAttribute('data-closed', 'true');
    await host.getByRole('button', { name: 'Claims & scores' }).click();
    const download = host.waitForEvent('download');
    await host.getByRole('button', { name: 'Export scorecard' }).click();
    const saved = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    expect(saved.audiencePoll).toMatchObject({
      total: 1,
      counts: [0, 1, 0],
      shares: [0, 100, 0],
      closed: true,
      simulated: true,
    });
    expect(saved.scores.map((s: { manualScore: number }) => s.manualScore)).toEqual([0, 0]);
    expect(JSON.stringify(saved.audiencePoll)).not.toContain('vote:');
    await host.getByRole('button', { name: 'The floor' }).click();
    await audience.getByLabel('Audience poll').selectOption({ index: 0 });
    await expect(scores).toHaveCount(0);
  } finally {
    await host.close();
    await guest.close();
  }
});
