import assert from 'node:assert/strict';
import test from 'node:test';
import { followCamera, pinLimit, pinPosition, readPins, readPresentation } from '../src/view/viewport';

test('presentation metadata only accepts bounded shape references and corners', () => {
  const pin = { id: 'shape:clock', corner: 'bottom-left' };
  assert.deepEqual(readPresentation({ token: 'live', pins: [
    { ...pin, title: 'Private', mode: 'hidden', data: { text: 'not shared' } },
    null, { id: 'document:document', corner: 'top-left' }, pin, { id: 'shape:a', corner: 'no' },
  ] }), { token: 'live', pins: [pin] });
  assert.equal(readPresentation({ token: '', pins: [pin] }), undefined);
  assert.equal(readPins(Array.from({ length: 64 }, (_, i) => ({ ...pin, id: 'shape:' + i }))).length, pinLimit);
});

test('follower fits a landscape view on a phone and keeps its focus through local zoom and clamping', () => {
  const driver = { x: -240, y: 110, z: 2 };
  const screen = { w: 1440, h: 900 }, ours = { w: 360, h: 780 };
  for (const [factor, expected] of [[1, .5], [2, 1], [.1, .2], [10, 3]]) {
    const camera = followCamera(driver, screen, ours, factor, .2, 3);
    assert.ok(camera);
    assert.equal(camera.z, expected);
    assert.equal(ours.w / (2 * camera.z) - camera.x, screen.w / (2 * driver.z) - driver.x);
    assert.equal(ours.h / (2 * camera.z) - camera.y, screen.h / (2 * driver.z) - driver.y);
  }
  assert.equal(followCamera({ ...driver, z: 0 }, screen, ours, 1, .2, 3), undefined);
});

test('free placement is normalized and bounded for each viewer', () => {
  const free = { id: 'shape:camera', corner: 'free', x: .43, y: .17 };
  assert.deepEqual(readPins([{ ...free, title: 'private' }]), [free]);
  for (const x of [NaN, Infinity, 2, -.1, '0.2', undefined]) assert.deepEqual(readPins([{ ...free, x }]), []);
  assert.deepEqual(pinPosition(.43, .17, true), { corner: 'free', x: .43, y: .17 });
  assert.deepEqual(pinPosition(1.2, -.2, true), { corner: 'free', x: 1, y: 0 });
  assert.deepEqual(pinPosition(.24, .87, false), { corner: 'bottom-left' });
});
