import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { claimListener } from '../src/view/device-link';
import { personalView } from '../server/personal-view';
import { viewRequest, type PersonalView, type ViewRequest } from '../shared/personal-view';

test('verified devices share listening without sharing a layout until opt-in', async t => {
  const previous = process.env.PRESENT_DATA_DIRECTORY;
  const tmp = mkdtempSync(join(tmpdir(), 'present-private-'));
  process.env.PRESENT_DATA_DIRECTORY = tmp;
  t.after(() => {
    if (previous === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = previous;
    rmSync(tmp, { recursive: true, force: true });
  });
  const room = randomUUID(), owner = 'a'.repeat(64), other = 'b'.repeat(64);
  const key = 'account';
  const a = randomUUID(), b = randomUUID();
  const view: PersonalView = {
    camera: { page: 'page:one', focus: true, x: 0, y: 1, z: 1, w: 1000, h: 800 },
    layout: { pins: [{ id: 'shape:clock', corner: 'bottom-left' }], sizes: {}, modes: {} },
  };
  const call = (request: ViewRequest, token = owner) => personalView(room, request, 1000, token);
  await assert.rejects(() => personalView(room, { action: 'enable', key, view }, 1000), /private Tailscale room/);
  assert.equal(viewRequest.safeParse({ action: 'offer', key, view }).success, false);
  assert.equal((await call({ action: 'claim', key, listener: a })).listener, 'granted');
  assert.equal((await call({ action: 'claim', key, listener: b }, other)).listener, 'granted');
  assert.equal((await call({ action: 'watch', key, listener: a })).listener, 'granted');
  assert.equal((await call({ action: 'claim', key, listener: b })).listener, 'waiting');
  assert.equal((await call({ action: 'watch', key, listener: a })).listener, 'stop');
  assert.deepEqual(readdirSync(tmp), []);
  await call({ action: 'enable', key, view });
  const second = await call({ action: 'enable', key, view: { ...view, camera: { ...view.camera, x: 10 } } });
  assert.deepEqual(second.view, view);
  await assert.rejects(() => call({ action: 'load', key }, other), /unavailable/);
  await assert.rejects(() => personalView(randomUUID(), { action: 'load', key }, 1000, owner), /unavailable/);
  await assert.rejects(() => personalView(room, { action: 'load', key }, 1000), /private Tailscale room/);
});

test('a refreshed tab retries its lost release before claiming voice, without releasing its successor', async t => {
  const room = randomUUID(), key = 'account', owner = 'a'.repeat(64);
  const old = randomUUID(), next = randomUUID(), tab = new EventTarget();
  const storage = new Map<string, string>();
  const install = (name: string, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    });
  };
  install('window', tab);
  install('document', new EventTarget());
  install('sessionStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, value: string) => storage.set(k, value),
    removeItem: (k: string) => storage.delete(k),
  });
  const calls: string[] = [];
  const server = (input: ViewRequest) => personalView(room, input, Date.now(), owner);
  let drop = true;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const input = viewRequest.parse(JSON.parse(String(init.body)));
    if (!('listener' in input)) throw new Error('Unexpected view request');
    calls.push(input.action + ':' + input.listener);
    if (input.action === 'release' && drop && init.keepalive) {
      drop = false;
      throw new Error('Page unloaded before the request reached the server');
    }
    return Response.json(await server(input));
  });
  const before = new AbortController(), after = new AbortController();
  t.after(() => { before.abort(); after.abort(); });
  const finish = await claimListener(room, key, old, before.signal, assert.fail);
  before.abort(); // The transport stops local capture before async caption cleanup.
  tab.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(calls, ['claim:' + old, 'release:' + old]);
  assert.equal((await server({ action: 'watch', key, listener: old })).listener, 'granted');
  const stop = await claimListener(room, key, next, after.signal, assert.fail);
  assert.deepEqual(calls.slice(2), ['release:' + old, 'claim:' + next]);
  await finish();
  await server({ action: 'release', key, listener: old });
  assert.equal((await server({ action: 'watch', key, listener: next })).listener, 'granted');
  assert.equal(storage.size, 0);
  after.abort();
  await stop();
  assert.equal((await server({ action: 'watch', key, listener: next })).listener, 'stop');
  assert.equal(storage.size, 0);
});
