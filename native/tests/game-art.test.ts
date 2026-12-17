import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { installGameArt, handleGameArt } from '../server/activities/game-art';
import { RoomStore } from '../server/room-store';
import { collection } from '../shared/assembly';
import { makeObject } from '../shared/room';
import { IMAGE_MODEL } from '../server/agents/image-generation';

// A real 1536 × 1024 solid-color lossless WebP. Tests make no calls to a provider.
const webp =
  'UklGRmYAAABXRUJQVlA4TFoAAAAv/8X/AAfQqhLVrP8BgUCyP/oCRfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//83wE=';
const response = (b64_json = webp) => Response.json({ data: [{ b64_json }] });
const assembly = channel('present.assembly');
const receipts = channel('present.gameart');
type Receipt = { room: string; phase: string; error?: string; url?: string; elapsedMs: number };
function setup(t: TestContext, send: typeof fetch) {
  const dir = mkdtempSync(join(tmpdir(), 'present-art-'));
  const env = {
    PRESENT_ACCESS_MODE: 'local',
    PRESENT_DATA_DIRECTORY: dir,
    PRESENT_GAME_ART: '1',
    OPENAI_API_KEY: 'test-credential',
  };
  for (const [key, value] of Object.entries(env)) {
    const saved = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    });
  }
  const store = new RoomStore({ directory: join(dir, 'native') });
  const jobs: Receipt[] = [];
  const collect = (r: unknown) => jobs.push(r as Receipt);
  receipts.subscribe(collect);
  const install = () =>
    installGameArt({
      send,
      getCanvasRecords: store.getCanvasRecords.bind(store),
      transactCanvas: store.transactCanvas.bind(store),
    });
  let off = install();
  t.after(() => {
    off();
    receipts.unsubscribe(collect);
    store.close();
    rmSync(dir, { force: true, recursive: true });
  });
  function seed() {
    const room = randomBytes(16).toString('hex');
    const part = {
      key: 'map',
      kind: 'motion',
      scene: 'game',
      title: 'Exploration',
      body: '',
      label: '',
      owner: '',
      state: '',
      links: [],
      symbol: '',
      step: 1,
      hp: 0,
      maxHp: 0,
      roll: 0,
      sides: 0,
      done: false,
    };
    const object = makeObject('widget', 'room:assembly', { x: 0, y: 0 }, { capability: 'assembly', part });
    store.applyOperation(room, { type: 'put', object }, 'room:assembly');
    return {
      room,
      scene: 'game',
      id: 'caption1',
      intent: 'apply',
      artPrompt: 'A landscape of floating forests',
      motionId: `shape:${object.id}`,
      motionKey: 'map',
    };
  }
  const submit = async (event: ReturnType<typeof seed>) => {
    const count = jobs.length;
    assembly.publish(event);
    for (let n = 0; n < 80; n++) {
      const r = jobs.slice(count).find((e) => e.room === event.room && e.phase !== 'start');
      if (r) return r;
      await settle();
    }
    throw Error('Missing game art receipt');
  };
  return {
    jobs,
    store,
    seed,
    submit,
    restart: () => {
      off();
      off = install();
    },
    art: join(dir, 'game-art'),
    read: (room: string) => collection(store.getCanvasRecords(room))[0],
  };
}

test('opening dispatch is asynchronous, preserves newer human edits and serves only the persisted terrain', async (t) => {
  let release: (r: Response) => void = () => {};
  let request: Request | undefined;
  const fx = setup(t, async (url, init) => {
    request = new Request(url, init);
    return new Promise<Response>((r) => {
      release = r;
    });
  });
  const e = fx.seed();
  const done = fx.submit(e);
  assert.equal(fx.jobs.length, 0);
  await settle();
  assert.ok(request);
  const body = await request.json();
  assert.equal(request.url, 'https://api.openai.com/v1/images/generations');
  assert.deepEqual(
    [body.model, body.n, body.quality, body.output_format, body.size],
    [IMAGE_MODEL, 1, 'low', 'webp', '1536x1024'],
  );
  assert.ok(body.prompt.includes(e.artPrompt) && !body.prompt.includes(e.room));
  const other = fx.read(e.room);
  fx.store.mutateCanvas(
    e.room,
    {
      updates: [
        {
          id: other.shape.id,
          type: 'present-widget',
          x: 713,
          props: {
            data: {
              ...other.shape.props.data,
              extra: 'retained',
              part: { ...other.part, title: 'Updated', source: 'later' },
            },
          },
        },
      ],
    },
    'teammate',
  );
  release(response());
  const result = await done;
  assert.deepEqual(
    fx.jobs.map((j) => j.phase),
    ['start', 'success'],
  );
  assert.ok(result.url?.match(new RegExp(`^/api/game-art/${e.room}/[a-f0-9]{32}\\.webp$`)));
  assert.ok(result.elapsedMs >= 0);
  const after = fx.read(e.room);
  assert.deepEqual(after.part, { ...other.part, title: 'Updated', source: 'later', art: result.url });
  assert.equal(after.shape.x, 713);
  assert.equal(after.shape.props.data.extra, 'retained');
  const server = createServer((req, res) => {
    if (!handleGameArt(req, res)) res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}${result.url}`;
  const image = await fetch(url);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(webp, 'base64'));
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(url, { method: 'POST' })).status, 405);
  assert.equal((await fetch(`${url}?file=x`)).status, 404);
  assert.equal((await fetch(url.replace(e.room, 'f'.repeat(32)))).status, 404);
  assert.equal((await fetch(url.replace('.webp', '.json'))).status, 404);
  const file = join(fx.art, readdirSync(fx.art).find((s) => s.endsWith('.webp')) ?? 'missing');
  unlinkSync(file);
  symlinkSync(join(fx.art, `${e.room}.reserved`), file);
  assert.equal((await fetch(url)).status, 404);
});

test('off, invite, private prompts and wrong motion never send; quota stays spent across failures and reinstall', async (t) => {
  let calls = 0;
  const fx = setup(t, async () => {
    calls++;
    return new Response('untrusted provider detail test-credential', { status: 429 });
  });
  const first = fx.seed();
  process.env.PRESENT_GAME_ART = '0';
  assembly.publish(first);
  process.env.PRESENT_GAME_ART = '1';
  process.env.PRESENT_ACCESS_MODE = 'invite';
  assembly.publish(first);
  process.env.PRESENT_ACCESS_MODE = 'local';
  assembly.publish({ ...first, artPrompt: 'x'.repeat(321) });
  assembly.publish({ ...first, intent: 'hold' });
  assembly.publish({ ...first, scene: 'standup' });
  await settle();
  assert.equal(calls, 0);
  assert.equal(
    (await fx.submit({ ...first, artPrompt: 'Visit https://bad.invalid' })).error,
    'private-input',
  );
  assert.equal((await fx.submit({ ...first, motionKey: 'mismatch' })).error, 'stale');
  assert.equal((await fx.submit(first)).error, 'http-429');
  fx.restart();
  assert.equal((await fx.submit(first)).error, 'room-limit');
  for (let i = 1; i < 8; i++) assert.equal((await fx.submit(fx.seed())).error, 'http-429');
  assert.equal((await fx.submit(fx.seed())).error, 'server-limit');
  assert.equal(calls, 8);
  assert.ok(!JSON.stringify(fx.jobs).includes('test-credential'));
  assert.equal(readdirSync(fx.art).filter((s) => s.endsWith('.webp')).length, 0);
});

test('never publish invalid bytes, removed motions, changed identities or a user replacement', async (t) => {
  let answer = () => response('AAAA');
  const fx = setup(t, async () => answer());
  const bad = fx.seed();
  assert.equal((await fx.submit(bad)).error, 'invalid-image');
  answer = () => response(Buffer.from(webp, 'base64').subarray(0, 90).toString('base64'));
  assert.equal((await fx.submit(fx.seed())).error, 'invalid-image');
  const deleted = fx.seed();
  answer = () => {
    fx.store.mutateCanvas(deleted.room, { deletes: [deleted.motionId] }, 'user');
    return response();
  };
  assert.equal((await fx.submit(deleted)).error, 'stale');
  for (const mode of ['identity', 'replacement', 'locked']) {
    const e = fx.seed(),
      old = fx.read(e.room);
    answer = () => {
      fx.store.mutateCanvas(
        e.room,
        {
          updates: [
            {
              id: old.shape.id,
              type: 'present-widget',
              isLocked: mode === 'locked',
              props: {
                createdAt: old.shape.props.createdAt + (mode === 'identity' ? 1 : 0),
                data: {
                  ...old.shape.props.data,
                  part: {
                    ...old.part,
                    ...(mode === 'replacement' ? { art: `/api/assets/${'a'.repeat(64)}.png` } : {}),
                  },
                },
              },
            },
          ],
        },
        'player',
      );
      return response();
    };
    assert.equal((await fx.submit(e)).error, 'stale');
  }
  assert.equal(readdirSync(fx.art).filter((s) => s.endsWith('.webp')).length, 0);
});

test('missing key does not spend a reservation, cancellation prevents late artwork', async (t) => {
  let release: (response: Response) => void = () => {};
  let sends = 0;
  const fx = setup(t, async () => {
    sends++;
    return new Promise<Response>((resolve) => {
      release = resolve;
    });
  });
  const first = fx.seed();
  delete process.env.OPENAI_API_KEY;
  assert.equal((await fx.submit(first)).error, 'unconfigured');
  assert.equal(sends, 0);
  process.env.OPENAI_API_KEY = 'test-credential';
  const pending = fx.submit(first);
  await settle();
  assert.equal(sends, 1);
  fx.restart();
  release(response());
  assert.equal((await pending).error, 'cancelled');
  assert.equal((await fx.submit(first)).error, 'room-limit');
  assert.equal(fx.read(first.room).part.art, undefined);
});
