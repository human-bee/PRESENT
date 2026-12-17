import { randomBytes } from 'node:crypto';
import { expect, test, type Locator } from '@playwright/test';

for (const [device, width, height, hasTouch] of [
  ['desktop', 1440, 900, false],
  ['tablet', 820, 1180, true],
  ['phone', 390, 844, true],
] as const) {
  test.describe(device, () => {
    test.use({ viewport: { width, height }, hasTouch, isMobile: hasTouch, colorScheme: device === 'tablet' ? 'light' : 'dark' });
    test('room shortcuts leave the native menu and page picker accessible', async ({ page }) => {
      const press = (item: Locator) => hasTouch ? item.tap() : item.click();
      await page.goto('/r/' + randomBytes(16).toString('hex'));
      const activities = page.locator('.activity-switcher button').first();
      const menu = page.getByTestId('main-menu.button');
      await expect(menu).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const position = await activities.boundingBox();
      await press(activities);
      await expect(page.locator('.activity-menu')).toBeVisible();
      await press(menu);
      await expect(page.locator('.activity-menu')).toBeHidden();
      await expect(page.locator('.invite')).toBeVisible();
      const edit = page.getByRole('menu').getByText('Edit', { exact: true });
      if (hasTouch) await edit.tap();
      else await edit.hover();
      await expect(page.getByRole('menu')).toHaveCount(2);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await expect(activities).toBeVisible();
      expect(await activities.boundingBox()).toEqual(position);

      await press(page.getByTestId('page-menu.button'));
      const firstPage = page.getByTestId('page-menu.item').first();
      await press(firstPage.getByText('Page 1', { exact: true }));
      await expect(firstPage).toHaveAttribute('data-iscurrent', 'true');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('page-menu.list')).toBeHidden();
      await press(activities);
      await expect(page.locator('.activity-menu')).toBeVisible();
    });
  });
}
