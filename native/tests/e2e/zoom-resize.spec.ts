import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('resize a camera at overview zoom with the corner, S-drag and S-arrows', async ({ page }) => {
  await page.goto('/r/' + randomBytes(16).toString('hex'));
  await page.getByRole('button', { name: /Place .+'s camera on the canvas/ }).click();
  const camera = page.locator('.tl-shapes .media-widget');
  await expect(camera).toBeVisible();
  await page.mouse.click(100, 155);
  await camera.click();
  const width = async () => Math.round((await camera.boundingBox())!.width);
  const full = await width();
  const pin = camera.locator('.widget-pin');
  const pinWidth = async () => Math.round((await pin.boundingBox())!.width);
  const controlSize = await pinWidth();
  expect(controlSize).toBeGreaterThanOrEqual(28);
  for (const factor of [.5, .25]) {
    await page.keyboard.press('ControlOrMeta+-');
    await expect.poll(width).toBe(Math.round(full * factor));
    await expect.poll(pinWidth).toBe(controlSize);
  }
  const box = (await camera.boundingBox())!;
  const drag = async (x: number, y: number, dx = 54, dy = 37) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
  };
  const undoResize = async () => {
    await expect.poll(width).toBeGreaterThan(box.width + 30);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(width).toBe(Math.round(box.width));
  };
  await drag(box.x + box.width, box.y + box.height);
  await undoResize();

  await page.keyboard.down('s');
  await expect(page.locator('.selection-resize')).toBeVisible();
  await drag(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up('s');
  await undoResize();

  // A corner follows both axes. A side should ignore any perpendicular drift.
  const delta = async () => {
    const current = (await camera.boundingBox())!;
    return [current.x - box.x, current.y - box.y, current.width - box.width, current.height - box.height].map(Math.round);
  };
  for (const [x, y, dx, dy, expected] of [
    [.15, .15, -24, -15, [-24, -15, 24, 15]],
    [.15, .5, 18, -12, [18, 0, -18, 0]],
    [.5, .15, 12, -16, [0, -16, 0, 16]],
    [.5, .5, -26, -18, [-26, -18, 26, 18]],
  ] as const) {
    await page.keyboard.down('s');
    await expect(page.locator('.selection-resize')).toBeVisible();
    await drag(box.x + x * box.width, box.y + y * box.height, dx, dy);
    await page.keyboard.up('s');
    await expect.poll(delta).toEqual(expected);
    expect(await pinWidth()).toBe(controlSize);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(delta).toEqual([0, 0, 0, 0]);
  }

  await page.keyboard.down('s');
  await page.keyboard.press('ArrowUp');
  await expect.poll(width).toBe(Math.round(box.width * 1.1));
  await page.keyboard.press('ArrowDown');
  await page.keyboard.up('s');
  await expect(page.locator('.selection-resize')).toHaveCount(0);
  await expect.poll(width).toBe(Math.round(box.width));
  // After releasing S, a regular drag still moves the widget.
  await drag(box.x + box.width / 2, box.y + 4);
  await expect.poll(async () => (await camera.boundingBox())!.x).toBeGreaterThan(box.x + 30);
  expect(await width()).toBe(Math.round(box.width));
});
