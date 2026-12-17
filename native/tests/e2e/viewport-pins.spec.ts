import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { TLShape } from 'tldraw';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function menu(page: Page) {
  await button(page, 'Room settings').click();
  await button(page, 'Pins and presentation').click();
}
const camera = (page: Page) => page.locator('.tl-shapes').first().evaluate(el => {
  const matrix = new DOMMatrix(getComputedStyle(el).transform);
  return { z: matrix.a, x: (innerWidth / 2 - matrix.e) / matrix.a, y: (innerHeight / 2 - matrix.f) / matrix.a };
});

test('a pinned clock follows the presenter without sharing the follower’s camera or local visibility', async ({ page, browser, baseURL }) => {
  const id = randomBytes(16).toString('hex'), url = new URL('/r/' + id, baseURL).href;
  const peer = await browser.newPage({ hasTouch: true, viewport: { width: 820, height: 1024 } });
  const shapes = async (): Promise<TLShape[]> => {
    const { snapshot } = await (await page.request.get('/api/room/' + id + '/document')).json();
    return snapshot.documents.map(({ state }: { state: TLShape }) => state).filter((s: TLShape) => s.typeName === 'shape');
  };
  const distance = async () => {
    const a = await camera(page), b = await camera(peer);
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  try {
    await page.addInitScript(() => localStorage.setItem('present:name', 'Alex'));
    await page.goto(url);
    await expect(page.locator('.room-status')).toHaveText('here, together');
    await button(page, 'Add to room').click();
    await page.getByRole('button', { name: /^A moment/ }).click();
    await button(page, 'Start').click();
    await expect.poll(async () => {
      const [shape] = await shapes();
      return shape?.type === 'present-widget' && typeof shape.props.data.endsAt === 'number';
    }).toBe(true);
    const before = await shapes();
    await page.mouse.click(160, 235);
    await page.getByTestId('agenda-timer').click({ button: 'right' });
    await page.getByText('Pin to view', { exact: true }).hover();
    await page.getByText('Bottom left', { exact: true }).click();
    const pin = page.locator('.pin-card');
    await expect(pin).toHaveAttribute('data-pin-id', before[0].id);
    await expect(pin.getByRole('timer')).toBeVisible();
    const box = await pin.boundingBox();
    if (!box) throw new Error('The pinned timer is missing.');
    expect(box.x).toBeLessThan(30);
    expect(box.y).toBeGreaterThan(await page.evaluate(() => innerHeight / 2));
    const clock = await pin.getByRole('timer').innerText();
    await menu(page);
    const share = page.getByRole('checkbox', { name: 'Share pins with followers' });
    await expect(share).not.toBeChecked();
    await button(page, 'Present my view').click();
    await peer.goto(url);
    await expect(button(peer, 'Follow Alex')).toBeVisible();
    await expect(peer.locator('.pin-card')).toHaveCount(0);
    await button(peer, 'Follow Alex').click();
    await expect(button(peer, 'Stop following')).toBeVisible();
    await expect(peer.locator('.pin-card')).toHaveCount(0);
    await menu(page);
    await share.check();
    await button(page, 'Close view menu').click();
    await expect(peer.locator('.pin-card')).toHaveAttribute('data-pin-id', before[0].id);
    await page.mouse.move(645, 380);
    await page.mouse.wheel(470, 515);
    await expect.poll(distance).toBeLessThan(6);
    const initial = await camera(peer);
    await button(peer, 'Zoom in while following').click();
    await expect.poll(async () => (await camera(peer)).z).toBeGreaterThan(initial.z);
    await expect.poll(distance).toBeLessThan(6);
    await peer.setViewportSize({ width: 390, height: 844 });
    await expect.poll(distance).toBeLessThan(6);
    await button(peer, 'Minimize A little focus').click();
    await expect(peer.locator('.pin-card')).toHaveAttribute('data-mode', 'mini');
    await expect(peer.getByRole('timer')).toBeVisible();
    await button(peer, 'Hide A little focus').click();
    await expect(peer.locator('.pin-card')).toHaveCount(0);
    await expect(pin).toHaveAttribute('data-mode', 'full');
    await button(peer, 'Manage pins').click();
    await button(peer, 'Show').click();
    await button(peer, 'Close view menu').click();
    await peer.mouse.move(170, 380);
    await peer.mouse.wheel(0, 310);
    await expect(button(peer, 'Rejoin Alex')).toBeVisible();
    const parked = await camera(peer);
    await page.mouse.wheel(700, 485);
    await expect.poll(distance).toBeGreaterThan(250);
    expect(await camera(peer)).toEqual(parked);
    await button(peer, 'Rejoin Alex').click();
    await expect.poll(distance).toBeLessThan(6);
    await expect(pin.getByRole('timer')).not.toHaveText(clock);
    expect(await pin.boundingBox()).toEqual(box);
    await pin.hover();
    await button(page, 'Unpin A little focus').click();
    await expect(peer.locator('.pin-card')).toHaveCount(0);
    await expect(page.locator('.tl-shapes .tl-shape')).toHaveAttribute('data-shape-id', before[0].id);
    await expect(page.getByRole('timer')).toBeVisible();
    await button(page, 'Stop').click();
    await expect(peer.locator('.view-ribbon')).toHaveCount(0);
    await menu(page);
    await expect(share).not.toBeChecked();
    expect(await shapes()).toEqual(before);
  } finally { await peer.close(); }
});

test('a camera can be pinned, dragged freely, re-docked and returned to the same shape', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 880 });
  await page.goto('/r/' + randomBytes(16).toString('hex'));
  await expect(page.locator('.room-status')).toHaveText('here, together');
  await expect(page.locator('.topbar .view-trigger')).toHaveCount(0);
  await page.getByRole('button', { name: /Place .+'s camera on the canvas/ }).click();
  const camera = page.locator('.tl-shapes .media-widget');
  const pin = page.locator('.pin-card');
  await camera.hover();
  const id = await camera.getAttribute('id');
  await camera.locator('.widget-pin').click();
  await expect(pin).toHaveAttribute('data-pin-id', id!);
  await page.mouse.move(150, 300);
  await expect(pin.locator('.pin-actions')).toHaveCSS('opacity', '0');
  await expect(pin.locator('header')).toHaveCount(0);

  const drag = async (x: number, y: number, shift = false) => {
    const box = (await pin.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 6 });
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
  };
  await drag(520, 317, true);
  await expect(pin).toHaveAttribute('data-free', 'true');
  const free = (await pin.boundingBox())!;
  expect(Math.abs(free.x + free.width / 2 - 520)).toBeLessThan(1);
  expect(Math.abs(free.y + free.height / 2 - 317)).toBeLessThan(1);
  const before = await page.locator('.tl-shapes').first().evaluate(el => getComputedStyle(el).transform);
  await page.mouse.move(255, 250);
  await page.mouse.wheel(310, 220);
  await expect.poll(() => page.locator('.tl-shapes').first().evaluate(el => getComputedStyle(el).transform)).not.toBe(before);
  expect(await pin.boundingBox()).toEqual(free);
  await page.reload();
  await expect(pin).toBeVisible();
  expect(await pin.boundingBox()).toEqual(free);
  await drag(165, 140);
  await expect(page.locator('.pin-stack[data-corner=top-left] .pin-card')).toBeVisible();
  await pin.hover();
  await pin.locator('.pin-handle').click();
  await expect(pin).toHaveCount(0);
  await expect(camera).toHaveAttribute('id', id!);
  await camera.click({ button: 'right' });
  await page.getByText('Pin to view', { exact: true }).hover();
  await page.getByText('Place anywhere', { exact: true }).click();
  await page.mouse.click(520, 317);
  await expect(pin).toBeVisible();
  expect(await pin.boundingBox()).toEqual(free);
});

test('agent pins keep native geometry and a custom draft on screen without changing the document', async ({ page }) => {
  const id = randomBytes(16).toString('hex');
  await page.setViewportSize({ width: 1440, height: 940 });
  await page.addInitScript(() => {
    const tools: Record<string, (input: unknown) => Promise<unknown>> = {};
    Object.defineProperty(document, 'modelContext', { configurable: true, value: {
      registerTool(tool: { name: string; execute: (input: unknown) => Promise<unknown> }) {
        tools[tool.name] = tool.execute;
      },
    } });
    Object.assign(window, { pinTools: tools });
  });
  await page.goto('/r/' + id);
  await expect(page.locator('.room-status')).toHaveText('here, together');
  const call = (name: string, input: object) => page.evaluate(
    ({ name, input }) => (window as any).pinTools[name](input), { name, input });
  const control = (input: object) => call('present_native_controls', input);
  const shapes = async (): Promise<TLShape[]> => {
    const { snapshot } = await (await page.request.get('/api/room/' + id + '/document')).json();
    return snapshot.documents.map(({ state }: { state: TLShape }) => state).filter((s: TLShape) => s.typeName === 'shape');
  };
  const { pageId } = await call('present_read_canvas', {});
  await call('present_canvas_command', { pageId, commands: [
    { type: 'create_geo', x: 200, y: 170, w: 160, h: 120, geo: 'ellipse', color: 'green', fill: 'solid' },
  ] });
  await button(page, 'Add to room').click();
  await button(page, 'Request a feature').click();
  const board = page.locator('.tl-shape .request-board');
  const draft = 'Keep my draft while pinned';
  await board.getByRole('textbox', { name: 'What should change?' }).fill(draft);
  const boardId = await board.getAttribute('id');
  await expect.poll(async () => JSON.stringify(await shapes())).toContain(draft);
  const before = await shapes();
  const geoId = before.find(s => s.type === 'geo')!.id;
  const ids = [geoId, boardId];
  await expect(control({ command: 'pin', ids: [geoId, 'shape:missing'], corner: 'top-left' })).rejects.toThrow(/missing/);
  await expect(page.locator('.pin-card')).toHaveCount(0);
  const results = await Promise.all([
    control({ command: 'pin', ids: [geoId], corner: 'top-left' }),
    control({ command: 'pin', ids: [boardId], corner: 'bottom-right' }),
  ]);
  expect(results.map(result => result.status)).toEqual(['verified', 'verified']);
  const geo = page.locator('.pin-stack[data-corner=top-left] .pin-card');
  const pinned = page.locator('.pin-stack[data-corner=bottom-right] .pin-card');
  await expect(geo).toHaveAttribute('data-pin-id', geoId);
  await expect(pinned).toHaveAttribute('data-pin-id', boardId!);
  await expect(pinned.getByRole('textbox', { name: 'What should change?' })).toHaveValue(draft);
  const position = async () => Promise.all([geo.boundingBox(), pinned.boundingBox()]);
  const original = await position();
  const initial = await camera(page);
  await page.mouse.move(700, 440);
  await page.mouse.wheel(940, 700);
  await expect.poll(async () => (await camera(page)).x).not.toBe(initial.x);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -190);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await camera(page)).z).not.toBe(initial.z);
  expect(await position()).toEqual(original);
  expect((await call('present_read_canvas', {})).viewportPins).toHaveLength(2);
  expect(await control({ command: 'unpin', ids })).toMatchObject({ status: 'verified', shapeIds: ids, viewportPins: [] });
  await expect(page.locator('.pin-card')).toHaveCount(0);
  await expect(board.getByRole('textbox', { name: 'What should change?' })).toHaveValue(draft);
  expect(await shapes()).toEqual(before);
});

test('linked screens restore pin size and Focus Mode without resizing the timer', async ({ page, browser, baseURL }) => {
  const id = randomBytes(16).toString('hex');
  const url = new URL('/r/' + id, baseURL).href;
  const peer = await browser.newPage({ hasTouch: true, viewport: { width: 1024, height: 820 } });
  const openLink = async (client: Page) => {
    if (await button(client, 'More room controls').isVisible()) await button(client, 'More room controls').click();
    await menu(client);
    await client.locator('.device-link summary').click();
  };
  const timer = async () => {
    const { snapshot } = await (await page.request.get('/api/room/' + id + '/document')).json();
    return snapshot.documents.map(({ state }: { state: TLShape }) => state)
      .find((s: TLShape) => s.type === 'present-widget' && s.props.kind === 'timer');
  };
  try {
    await page.setViewportSize({ width: 1440, height: 940 });
    await page.goto(url);
    await peer.goto(url);
    for (const client of [peer, page]) await expect(client.locator('.room-status')).toHaveText('here, together');
    await button(page, 'Add to room').click();
    await page.getByRole('button', { name: /^A moment/ }).click();
    await button(page, 'Start').click();
    await expect.poll(async () => typeof (await timer())?.props.data.endsAt).toBe('number');
    const before = await timer();
    const pin = page.locator('.pin-card');
    const dock = async () => {
      await page.getByTestId('agenda-timer').click({ button: 'right' });
      await page.getByText('Pin to view', { exact: true }).hover();
      await page.getByText('Top left', { exact: true }).click();
      await expect(pin).toHaveAttribute('data-pin-id', before.id);
    };
    await dock();
    const width = (loc: typeof pin) => loc.evaluate(node => node.getBoundingClientRect().width);
    const original = await width(pin);
    await pin.hover();
    await pin.locator('.pin-resize').press('ArrowRight');
    const resized = await width(pin);
    expect(resized).toBeGreaterThan(original);
    await pin.locator('.pin-handle').click();
    await expect(pin).toHaveCount(0);
    await dock();
    await expect.poll(() => width(pin)).toBe(resized);
    await expect(peer.locator('.pin-card')).toHaveCount(0);
    await openLink(page);
    await button(page, 'Create link code').click();
    const code = await page.locator('.device-link strong').innerText();
    await button(page, 'Close view menu').click();
    await openLink(peer);
    await peer.getByLabel('Device link code').fill(code);
    await button(peer, 'Link device').click();
    await expect(peer.locator('.pin-card')).toHaveAttribute('data-pin-id', before.id);
    await expect.poll(() => width(peer.locator('.pin-card'))).toBe(resized);
    await page.mouse.click(600, 380);
    await page.keyboard.press('Meta+Period');
    await expect(page.locator('.present-room')).toHaveAttribute('data-focus-mode', 'true');
    await expect.poll(() => peer.evaluate(async room => {
      const key = localStorage.getItem('present:linked-view:' + room);
      const res = await fetch('/api/room/' + room + '/personal-view', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'load', key }),
      });
      return (await res.json()).view?.camera.focus;
    }, id)).toBe(true);
    await peer.reload();
    await expect(peer.locator('.present-room')).toHaveAttribute('data-focus-mode', 'true');
    await expect(peer.locator('.pin-card')).toHaveAttribute('data-pin-id', before.id);
    expect(await timer()).toEqual(before);
  } finally { await peer.close(); }
});
