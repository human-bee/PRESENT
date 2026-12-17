import { randomBytes } from 'node:crypto';
import { test, expect } from '@playwright/test';

// Two seconds of generated silence, local to the browser.
function silence() {
  const w = Buffer.alloc(32044);
  w.write('RIFF');
  w.writeUInt32LE(w.length - 8, 4);
  w.write('WAVEfmt ', 8);
  w.writeUInt32LE(16, 16);
  w.writeUInt16LE(1, 20);
  w.writeUInt16LE(1, 22);
  w.writeUInt32LE(8000, 24);
  w.writeUInt32LE(16000, 28);
  w.writeUInt16LE(2, 32);
  w.writeUInt16LE(16, 34);
  w.write('data', 36);
  w.writeUInt32LE(w.length - 44, 40);
  return w;
}

test('work through a disputed crossing with the edition controls', async ({ page, browser, baseURL }) => {
  const room = '/r/' + randomBytes(16).toString('hex');
  await page.goto(room);
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: /^Debate Collect/ }).click();
  const root = page.locator('.room-activity-debate').first();
  await root.getByRole('button', { name: 'Adapt activity' }).click();
  await root.getByLabel('Room topic').fill('How should we cross the river?');
  await root.getByLabel('Follow the conversation').uncheck();
  await root.getByLabel('Bring in sources automatically').uncheck();
  await root.getByRole('button', { name: 'Save adaptation' }).click();
  const panel = root.locator('[data-debate-edition]');
  await root.getByLabel('New claim', { exact: true }).fill('Walk to the bridge.');
  await root.getByLabel('Claim side', { exact: true }).selectOption({ label: 'For' });
  await root.getByRole('button', { name: 'Add claim', exact: true }).click();
  await expect(panel).toHaveAttribute('data-claims', '1');
  await root.getByRole('button', { name: 'The floor', exact: true }).click();
  const other = await browser.newPage({ baseURL });
  try {
    await other.goto(room);
    await expect(other.locator('[data-debate-edition]')).toHaveAttribute('data-claims', '1');
    if (await panel.getByLabel('Ferry wait in minutes').count()) {
      await panel.getByLabel('Ferry wait in minutes').press('Home');
      await expect(other.getByText('Ferry saves 2 min')).toBeVisible();
      await other.reload();
      await expect(other.getByLabel('Ferry wait in minutes')).toHaveValue('0');
      await panel.getByRole('button', { name: 'Change times' }).click();
      await panel.locator('input[name=ride]').fill('4');
      await panel.getByRole('button', { name: 'Save times' }).click();
      await expect(other.getByText('Same arrival time')).toBeVisible();
    } else {
      const uploads: string[] = [];
      page.on('request', (r) => {
        if (r.method() === 'POST' && r.postDataBuffer()?.includes('RIFF')) uploads.push(r.url());
      });
      await panel.getByLabel('Choose local recording').setInputFiles({
        name: 'clip.wav',
        mimeType: 'audio/wav',
        buffer: silence(),
      });
      const slider = panel.getByLabel('Recording position');
      await expect(slider).toBeEnabled();
      await panel.getByLabel('Play recording').click();
      await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(0);
      await panel.getByLabel('Pause recording').click();
      const value = Number(await slider.inputValue());
      await panel.getByLabel('Mark cue').click();
      await slider.press('End');
      await panel.getByLabel('Jump to mark').click();
      await expect.poll(async () => Math.abs(value - Number(await slider.inputValue()))).toBeLessThan(0.12);
      await expect(other.getByLabel('Recording position')).toHaveCount(0);
      await panel.getByLabel('Remove recording').click();
      await expect(slider).toHaveCount(0);
      expect(uploads).toEqual([]);
    }
  } finally {
    await other.close();
  }
});
