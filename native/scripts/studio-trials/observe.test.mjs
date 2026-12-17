import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { installPolicy } from './observe.mjs';

test('the in-page observer keeps native clipping identity separate from source type', () => {
  const box = { x: 10, y: 10, width: 120, height: 120, top: 10, left: 10, right: 130, bottom: 130 };
  const visible = { getBoundingClientRect: () => box };
  const clip = {
    ...visible,
    dataset: { kind: 'news', testid: 'canvas-source' },
    querySelector(sel) {
      if (sel === '[data-testid=canvas-snippet]') return { ...visible, textContent: 'An excerpt' };
      if (sel === '[data-testid=canvas-crop]') return { ...visible, complete: true, naturalWidth: 160 };
      if (sel === 'footer a[href]') return { href: 'https://example.org/story' };
      if (sel === 'a[href]') return { href: 'data:image/png;base64,AA==' };
    },
  };
  const shape = { id: 'shape:example', props: { kind: 'widget', data: { capability: 'debate-source' } } };
  const proof = { events: [] };
  // Evaluate in isolation, like the page's injected observation function. No
  // actual browser, app server or provider is needed for this regression test.
  runInNewContext('(' + installPolicy.toString() + ')()', {
    window: {
      proof,
      __presentEditor: { getCurrentPageShapes: () => [shape], store: { get: () => null, listen() {} } },
    },
    performance: { timeOrigin: 0, now: () => 0 },
    document: {
      addEventListener() {},
      querySelector() {},
      getElementById: () => ({ querySelector: () => clip }),
    },
    innerWidth: 1440,
    innerHeight: 960,
    MutationObserver: class {
      observe() {}
    },
    requestAnimationFrame() {},
  });
  const cards = proof.visual().widgets.filter((item) => item.kind === 'clippings');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].sourceKind, 'news');
  assert.equal(cards[0].url, 'https://example.org/story');
  assert.equal(cards[0].crop, true);
  assert.equal(cards[0].excerpt, true);
  assert.equal(cards[0].visible, true);
});
