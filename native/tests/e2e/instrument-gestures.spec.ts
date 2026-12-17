import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';

test('an agenda drag changes time in place and a peer can pass the floor', async ({ browser, baseURL }) => {
  const owner = await browser.newPage({ baseURL }),
    peer = await browser.newPage({ baseURL });
  try {
    const url = '/r/' + randomBytes(16).toString('hex');
    await Promise.all([owner.goto(url), peer.goto(url)]);
    await expect(owner.locator('.person')).toHaveCount(2);
    await owner.getByRole('button', { name: 'Add to room', exact: true }).click();
    await owner.getByRole('button', { name: /^A moment\b/ }).click();
    const first = owner.getByTestId('agenda-timer'),
      second = peer.getByTestId('agenda-timer');
    await first.getByRole('button', { name: 'Edit agenda' }).click();
    await first.getByRole('button', { name: 'Split into three' }).click();
    await first.getByRole('button', { name: 'Save agenda' }).click();
    await expect(second).toHaveAttribute('data-phase-label', 'Check in');
    const grip = first.locator('.pt-knob,.pt-grip,.pt-slider');
    const variant = await grip.getAttribute('class');
    const box = (await grip.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    const [dx, dy] = variant === 'pt-knob' ? [0, 55] : variant === 'pt-grip' ? [0, -65] : [70, 0];
    await owner.mouse.move(x, y);
    await owner.mouse.down();
    await owner.mouse.move(x + dx, y + dy, { steps: 10 });
    await owner.mouse.up();
    const inspect = async () =>
      (await peer.request.get('/api/room/' + url.slice(3))).json().then((r) => r.room.objects[0].data);
    await expect.poll(async () => (await inspect()).agenda[0].seconds).toBeGreaterThan(75);
    const actual = await inspect();
    if (variant === 'pt-grip') expect(actual.durationMs).toBeGreaterThan(300000);
    else expect(actual.durationMs).toBe(300000);
    await second.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(first).toHaveAttribute('data-running', 'true');
    await first.getByRole('button', { name: 'Next agenda item' }).click();
    await expect(second).toHaveAttribute('data-phase-label', 'Discussion');
    await second.getByRole('button', { name: 'Pause', exact: true }).click();
    await owner.reload();
    await expect(first).toHaveAttribute('data-running', 'false');
    await expect(first).toHaveAttribute('data-phase-label', 'Discussion');
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});

test('a human can drag a vote and the other client sees the outcome', async ({ browser, baseURL }) => {
  const owner = await browser.newPage({ baseURL }),
    peer = await browser.newPage({ baseURL });
  try {
    const url = '/r/' + randomBytes(16).toString('hex');
    await Promise.all([owner.goto(url), peer.goto(url)]);
    await expect(owner.locator('.person')).toHaveCount(2);
    await owner.getByRole('button', { name: 'Add to room', exact: true }).click();
    await owner.getByRole('button', { name: 'A question Vote together' }).click();
    const a = owner.getByTestId('poll'),
      b = peer.getByTestId('poll');
    await a.getByRole('button', { name: 'Edit poll' }).click();
    await a.getByRole('button', { name: 'River crossing' }).click();
    await a.getByRole('button', { name: 'Save poll' }).click();
    const ferry = a.getByRole('button', { name: 'Vote for Electric ferry' }),
      bike = a.getByRole('button', { name: 'Vote for Bicycle bridge' });
    const confirm = async () => {
      if (await a.locator('.poll-board').count())
        await a.getByRole('button', { name: 'Confirm vote' }).click();
    };
    await ferry.click();
    await confirm();
    await expect(b.locator('.option strong')).toHaveText(['0', '1', '0']);
    const from = (await ferry.locator('strong').boundingBox())!;
    const to = (await bike.locator('strong').boundingBox())!;
    await owner.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await owner.mouse.down();
    await owner.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 15,
    });
    await owner.mouse.up();
    await confirm();
    await expect(b.locator('.option strong')).toHaveText(['0', '0', '1']);
    await b.getByRole('button', { name: 'Close poll' }).click();
    await expect(a).toHaveAttribute('data-closed', 'true');
    await expect(ferry).toBeDisabled();
  } finally {
    await Promise.all([owner.close(), peer.close()]);
  }
});
