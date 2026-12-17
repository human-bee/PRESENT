import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Editor, TLShapeId } from 'tldraw';

type NativeWindow = Window & { __presentEditor: Editor };

test('move and order real saved request cards in place without submission or an index', async ({ page }) => {
  const attempts: string[] = [];
  for (const path of ['feature-requests', 'agents/generate']) {
    await page.route('**/api/' + path, (route) => {
      attempts.push(path);
      return route.abort();
    });
  }
  await page.route('**/api/feature-requests/history', (route) => route.fulfill({ json: [] }));
  await page.goto('/r/' + randomBytes(16).toString('hex'));
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await page.getByRole('button', { name: 'Add to room', exact: true }).click();
  await page.getByRole('button', { name: 'Request a feature', exact: true }).click();
  const board = page.locator('.tl-shape .request-board');
  const titles = ['First saved draft', 'Second saved draft', 'Third saved draft'];
  for (const [i, title] of titles.entries()) {
    if (i) await board.getByText('New draft').click();
    await board.getByRole('textbox', { name: 'What should change?' }).fill(title);
    await board.getByText('Save draft').click();
    await expect(page.locator('.request-piece[data-status=saved]')).toHaveCount(i + 1);
  }
  const ids = await Promise.all(
    titles.map((title) => page.locator('.request-piece').filter({ hasText: title }).getAttribute('id')),
  );
  const select = (selection: (string | null)[]) =>
    page.evaluate((values) => {
      (window as unknown as NativeWindow).__presentEditor.setSelectedShapes(values as TLShapeId[]);
    }, selection);
  const snapshot = () =>
    page.evaluate(() =>
      (window as unknown as NativeWindow).__presentEditor
        .getCurrentPageShapes()
        .sort((a, b) => a.id.localeCompare(b.id)),
    );
  const ask = async (command: string) => {
    await page.getByRole('button', { name: 'Ask PRESENT', exact: true }).click();
    await page.getByRole('textbox', { name: 'Ask the room' }).fill(command);
    await page.getByRole('button', { name: 'Create with agent' }).click();
  };
  await select([ids[0]]);
  const before = await snapshot();
  const first = before.find((s) => s.id === ids[0])!;
  await ask('Move this saved draft card down 700 pixels.');
  await expect.poll(async () => (await snapshot()).find((s) => s.id === first.id)?.y).toBeCloseTo(first.y + 700);
  await select([ids[2], ids[0], ids[1]]);
  await ask('Arrange these three draft cards chronologically.');
  await expect(page.getByText(/Arranged 3 saved drafts oldest to newest/)).toBeVisible();
  const after = await snapshot();
  const content = (shapes: typeof before) => shapes.map((s) => (ids.includes(s.id) ? { ...s, x: 0, y: 0 } : s));
  expect(content(after)).toEqual(content(before));
  const boxes = await page.evaluate(
    (values) =>
      values.map((id) => {
        const b = (window as unknown as NativeWindow).__presentEditor.getShapePageBounds(id as TLShapeId)!;
        return { x: b.x, y: b.y, bottom: b.maxY };
      }),
    ids,
  );
  expect(boxes.every((b) => b.x === boxes[0].x)).toBe(true);
  expect(boxes[0].bottom).toBeLessThan(boxes[1].y);
  expect(boxes[1].bottom).toBeLessThan(boxes[2].y);
  await expect(page.locator('.request-piece[data-status=saved]')).toHaveCount(3);
  expect(attempts).toEqual([]);
});
