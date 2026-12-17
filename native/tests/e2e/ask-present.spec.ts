import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

async function enterRoom(page: Page) {
  await page.goto('/r/' + randomBytes(16).toString('hex'));
  await expect(page.locator('.room-status')).toHaveText('here, together');
  const tools = page.locator('.tlui-main-toolbar__inner');
  const ask = page.getByRole('button', { name: 'Ask PRESENT', exact: true });
  const input = page.getByRole('textbox', { name: 'Ask the room' });
  const dock = page.locator('.bottom-area');
  await expect(tools).toBeVisible();
  await expect(ask).toBeVisible();
  await expect(input).toBeHidden();
  const left = await tools.boundingBox(), right = await dock.boundingBox();
  expect(left!.x + left!.width).toBeLessThan(right!.x);
  expect(Math.abs(left!.y + left!.height - right!.y - right!.height)).toBeLessThan(1);
  return { tools, ask, input, dock };
}

test('Ask previews on hover and native Focus Mode preserves its position and draft', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { tools, ask, input, dock } = await enterRoom(page);
  const anchor = await ask.boundingBox(), toolbar = await tools.boundingBox(), strip = await dock.boundingBox();
  await ask.hover();
  await expect(input).toBeVisible();
  await expect(input).not.toBeFocused();
  await page.mouse.move(300, 300);
  await expect(input).toBeHidden();
  await ask.hover();
  await input.fill('Keep this draft');
  await page.mouse.move(300, 300);
  await expect(input).toBeFocused();
  expect(await dock.boundingBox()).toEqual(strip);
  expect(await tools.boundingBox()).toEqual(toolbar);
  await page.keyboard.press('ControlOrMeta+Period');
  await expect(page.locator('.tlui-focus-button')).toBeVisible();
  await expect(page.locator('.topbar')).toBeHidden();
  await expect(page.getByLabel('Add to room', { exact: true })).toBeHidden();
  await expect(input).toBeHidden();
  expect(await ask.boundingBox()).toEqual(anchor);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(input).toHaveValue('Keep this draft');
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Period');
  await expect(tools).toBeVisible();
  expect(await ask.boundingBox()).toEqual(anchor);
  await expect(page.locator('.topbar')).toBeVisible();
});

test.describe('iPad landscape', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1180, height: 820 } });
  test('one tap opens Ask, a canvas tap dismisses it, and focus can be exited by touch', async ({ page }) => {
    const { tools, ask, input, dock } = await enterRoom(page);
    const anchor = await ask.boundingBox(), strip = await dock.boundingBox();
    await ask.tap();
    await expect(input).toBeFocused();
    expect(await dock.boundingBox()).toEqual(strip);
    await input.fill('Keep this too');
    await page.touchscreen.tap(320, 320);
    await expect(input).toBeHidden();
    await page.keyboard.press('ControlOrMeta+Period');
    const exit = page.locator('.tlui-focus-button');
    await expect(exit).toBeVisible();
    expect(await ask.boundingBox()).toEqual(anchor);
    await ask.tap();
    await expect(input).toHaveValue('Keep this too');
    await exit.tap();
    await expect(tools).toBeVisible();
    await expect(input).toBeHidden();
    expect(await ask.boundingBox()).toEqual(anchor);
    await page.getByRole('button', { name: 'More room controls' }).tap();
    await expect(page.getByRole('button', { name: 'Room settings', exact: true })).toBeVisible();
  });
});

test('the camera pin and Ask follow the canvas theme in Focus Mode', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.emulateMedia({ colorScheme: 'light' });
  const { ask, dock, input } = await enterRoom(page);
  const room = page.locator('.present-room');
  const canvas = page.locator('.tl-container').first();
  const checkTheme = async (theme: 'dark' | 'light') => {
    await expect(canvas).toHaveClass(new RegExp('tl-theme__' + theme));
    await expect(room).toHaveAttribute('data-theme', theme);
  };
  await checkTheme('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await checkTheme('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await checkTheme('light');

  // An explicit choice should survive a reload, even on a light device.
  await page.locator('.tlui-menu-zone button').first().click();
  await page.getByText('Preferences', { exact: true }).last().hover();
  await page.getByText('Theme', { exact: true }).last().hover();
  await page.getByText('Dark', { exact: true }).last().click();
  await checkTheme('dark');
  await page.reload();
  await checkTheme('dark');
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: /Place .+'s camera on the canvas/ }).click();
  await page.locator('.media-widget').click({ button: 'right' });
  await page.getByText('Pin to view', { exact: true }).hover();
  await page.getByText('Bottom right', { exact: true }).click();
  const pin = page.locator('.pin-card');
  await expect(pin).toBeVisible();
  const surface = await dock.evaluate(el => getComputedStyle(el).backgroundColor);
  await expect(pin).toHaveCSS('background-color', surface);
  const before = await pin.boundingBox();
  await page.keyboard.press('ControlOrMeta+Period');
  await expect(page.locator('.tlui-focus-button')).toBeVisible();
  await expect(ask).toHaveCSS('background-color', surface);
  await ask.hover();
  await expect(input).toBeVisible();
  const composer = page.locator('.composer');
  await expect(composer).toHaveCSS('background-color', surface);
  expect(await pin.boundingBox()).toEqual(before);
  expect(before!.y + before!.height).toBeLessThan((await composer.boundingBox())!.y);
});
