import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createCapability } from '../../src/widgets/packs';

async function enter(page: Page, roomId: string) {
  await page.goto(`/r/${roomId}`);
  await expect(page.locator('.room-status')).toHaveText('here, together');
}
async function readDebate(page: Page, roomId: string) {
  const result = await (await page.request.get(`/api/activity/state?roomId=${roomId}`)).json();
  return result.activities.find((item: { kind: string }) => item.kind === 'debate');
}
async function readObjects(page: Page, roomId: string) {
  return (await (await page.request.get(`/api/room/${roomId}`)).json()).room.objects;
}

test('Add, Activities and old activity links all use the same on-canvas Debate', async ({
  browser,
  baseURL,
}) => {
  const roomId = randomBytes(16).toString('hex');
  const contexts = await Promise.all([browser.newContext({ baseURL }), browser.newContext({ baseURL })]);
  const [writer, peer] = await Promise.all(contexts.map((context) => context.newPage()));
  try {
    await Promise.all([enter(writer, roomId), enter(peer, roomId)]);
    await writer.getByRole('button', { name: 'Add to room', exact: true }).click();
    await writer
      .getByRole('button', { name: 'Debate Collect claims, inspect evidence and score each side.' })
      .click();
    const onCanvas = writer
      .locator('.native-canvas')
      .getByRole('region', { name: 'Debate activity', exact: true });
    await expect(onCanvas).toHaveCount(1);
    await expect(writer.getByRole('dialog', { name: 'Debate room' })).toHaveCount(0);
    await expect(writer.getByRole('button', { name: 'Open Debate', exact: true })).toHaveCount(0);
    await onCanvas
      .getByRole('textbox', { name: 'New claim' })
      .fill('The connector trail saves two minutes.');
    await onCanvas.getByRole('button', { name: 'Add claim', exact: true }).click();
    const card = onCanvas
      .locator('.claim-card')
      .filter({ hasText: 'The connector trail saves two minutes.' });
    await expect(card).toBeVisible();
    const score = onCanvas.getByRole('spinbutton', { name: 'For manual score', exact: true });
    await score.fill('82');
    await score.press('Enter');
    await peer.getByRole('button', { name: '◈ Activities', exact: true }).click();
    await peer
      .locator('.activity-template-grid button')
      .filter({ has: peer.getByText('Debate', { exact: true }) })
      .click();
    const canvasStage = peer
      .locator('.native-canvas')
      .getByRole('region', { name: 'Debate activity', exact: true });
    await expect(
      canvasStage.getByRole('spinbutton', { name: 'For manual score', exact: true }),
    ).toHaveValue('82');
    await expect(peer.getByRole('dialog', { name: 'Debate room' })).toHaveCount(0);
    await expect(canvasStage.getByRole('button', { name: 'Expand debate', exact: true })).toHaveCount(0);
    const peerClaim = canvasStage
      .locator('.claim-card')
      .filter({ hasText: 'The connector trail saves two minutes.' });
    await peerClaim.getByText('Discuss claim', { exact: true }).click();
    await peerClaim.getByRole('combobox', { name: 'Relation', exact: true }).selectOption('challenge');
    await peerClaim
      .getByRole('textbox', { name: 'Contribution', exact: true })
      .fill('Which start point did you use?');
    await peerClaim.getByRole('button', { name: 'Link contribution', exact: true }).click();
    await expect(card.getByText('Discuss claim · 1')).toBeVisible();
    await card.getByText('Discuss claim · 1').click();
    await expect(card.getByText('Which start point did you use?', { exact: true })).toBeVisible();

    const original = await readDebate(writer, roomId);
    await writer.getByRole('button', { name: '◈ Activities', exact: true }).click();
    await writer
      .locator('.activity-template-grid button')
      .filter({ has: writer.getByText('Debate', { exact: true }) })
      .click();
    await expect(
      onCanvas.getByRole('spinbutton', { name: 'For manual score', exact: true }),
    ).toHaveValue('82');
    await expect.poll(async () => (await readObjects(writer, roomId)).length).toBe(1);
    expect((await readDebate(writer, roomId)).id).toBe(original.id);
    await peer.goto(`/r/${roomId}?activity=${original.id}`);
    await expect(canvasStage).toHaveCount(1);
    await expect(peer.getByRole('dialog', { name: 'Debate room' })).toHaveCount(0);
    await expect(
      canvasStage.getByRole('spinbutton', { name: 'For manual score', exact: true }),
    ).toHaveValue('82');
    await expect(
      canvasStage.locator('.claim-proposition').filter({ hasText: /^The connector trail saves two minutes[.]$/ }),
    ).toBeVisible();
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test.describe('portrait touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('an older room with both widgets loads one stage and keeps its Desk entries', async ({
    page,
  }) => {
    const roomId = randomBytes(16).toString('hex');
    const created = await page.request.post('/api/activity/launch', {
      data: { roomId, kind: 'debate', actor: 'avery', requestId: 'existing' },
    });
    expect(created.ok()).toBe(true);
    const { objectId, activityId } = await created.json();
    const desk = createCapability('debate', 'avery', { x: 440, y: 400 });
    desk.title = 'Debate desk';
    desk.data.state = {
      'score:affirmative': 77,
      'claim:legacy': {
        id: 'legacy',
        text: 'The bridge opened in 2010.',
        side: 'Affirmative',
        quotedEvidence: 'The bridge officially opened in 2010.',
        sourceURLs: ['https://example.com/bridge'],
        status: 'verified',
        createdBy: 'avery',
        verifiedBy: 'morgan',
        verifiedAt: 120,
      },
      'contribution:legacy': {
        id: 'legacy',
        text: 'The archive has a dated photograph.',
        createdBy: 'morgan',
      },
    };
    const seeded = await page.request.post(`/api/room/${roomId}/operation`, {
      data: { actor: 'avery', requestId: 'separate-desk', operation: { type: 'put', object: desk } },
    });
    expect(seeded.ok()).toBe(true);
    await page.goto(`/r/${roomId}?activity=${activityId}`);
    await expect(page.locator('.room-status')).toHaveText('here, together');
    await expect
      .poll(async () => (await readObjects(page, roomId)).map((item: { id: string }) => item.id))
      .toEqual([objectId]);
    const debate = page
      .locator('.native-canvas')
      .getByRole('region', { name: 'Debate activity', exact: true });
    await expect(page.getByRole('dialog', { name: 'Debate room' })).toHaveCount(0);
    await expect(debate.getByRole('spinbutton', { name: 'For manual score', exact: true })).toHaveValue(
      '77',
    );
    const card = debate.locator('.claim-card').filter({ hasText: 'The bridge opened in 2010.' });
    await card.getByText('Evidence and score', { exact: true }).tap();
    await expect(card.getByText('Manually verified by a participant', { exact: true })).toBeVisible();
    await debate.getByRole('button', { name: 'Evidence & comparisons', exact: true }).tap();
    await debate.getByText('Saved Debate Desk entries', { exact: true }).tap();
    await expect(debate.getByText('The archive has a dated photograph.', { exact: true })).toBeVisible();
  });
});
