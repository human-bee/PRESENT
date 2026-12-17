import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { PrivateGuests } from '../server/private-guests';
import { AccessError } from '../server/access/store';
import { json } from '../server/http';
import { attachRoomSocket } from '../server/room-socket';
import { RoomStore } from '../server/room-store';
import { presentSchema } from '../shared/tldraw-schema';
import { makeObject } from '../shared/room';
import { objectToShape } from '../shared/tldraw-adapter';

test('private preview binds one guest, enforces the role on native sync and revokes active sessions', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'present-guest-')), key = randomBytes(32);
  const room = 'b'.repeat(32), url = new URL('https://preview.example.ts.net:8450/r/' + room);
  const store = new RoomStore({ directory: join(dir, 'docs') });
  const guests = new PrivateGuests(url, key, dir);
  const server = createServer(async (req, res) => {
    try { await guests.handle(req, res); }
    catch (e) { json(res, e instanceof AccessError ? e.status : 500, {}); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = (server.address() as { port: number }).port;
  const origin = 'http://127.0.0.1:' + port;
  const close = attachRoomSocket(server, port, { getTldrawRoom: store.getTldrawRoom.bind(store) }, undefined, guests);
  t.after(async () => {
    close(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    store.close(); rmSync(dir, { force: true, recursive: true });
  });
  function headers(name: string) {
    const visitor = name === 'owner' ? name : Buffer.from(name).toString('base64url');
    const proof = createHmac('sha256', key).update(JSON.stringify(['present-visitor-v1', room, visitor])).digest('base64url');
    return { 'x-present-visitor': visitor, 'x-present-proof': proof, 'content-type': 'application/json' };
  }
  const request = (name: string, input: object, join = false) => fetch(origin + '/api/private-guests' + (join ? '/join' : ''),
    { method: 'POST', headers: headers(name), body: JSON.stringify(input) });
  const invite = async (role: string) => {
    const response = await request('owner', { action: 'invite', role });
    assert.equal(response.status, 201);
    const entry = (await response.json()).guests[0];
    assert.equal(new URL(entry.link).pathname, url.pathname);
    return { id: entry.id as string, token: new URLSearchParams(new URL(entry.link).hash.substring(1)).get('invite')! };
  };
  assert.equal((await request('owner', { action: 'invite', role: 'owner' })).status, 400);
  const unused = await invite('editor');
  assert.equal((await request('owner', { action: 'revoke', id: unused.id })).status, 200);
  assert.equal((await request('reader', { action: 'join', token: unused.token }, true)).status, 403);
  const viewer = await invite('viewer');
  const accept = (name: string) => request(name, { action: 'join', token: viewer.token }, true);
  const claims = await Promise.all([accept('anna'), accept('fern')]);
  assert.deepEqual(claims.map(r => r.status).sort(), [200, 403]);
  const name = claims[0].ok ? 'anna' : 'fern';
  assert.equal((await request(name, { action: 'invite', role: 'editor' })).status, 403);
  assert.equal((await fetch(origin + '/api/private-guests', { headers: { ...headers(name), 'x-present-visitor': 'owner' } })).status, 403);
  const restored = new PrivateGuests(url, key, dir);
  const mock = { headers: headers(name) } as unknown as import('node:http').IncomingMessage;
  assert.throws(() => restored.scope(mock, 'a'.repeat(32)));
  const member = restored.scope(mock, room);
  assert.equal(member.check().role, 'viewer');
  assert.throws(() => member.check('tools'));
  assert.throws(() => member.check('write'));
  const ws = new WebSocket('ws://127.0.0.1:' + port + '/connect?room=' + room + '&sessionId=fixture', {
    origin, headers: headers(name),
  });
  await once(ws, 'open');
  const next = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'connect', connectRequestId: randomUUID(), lastServerClock: 0, protocolVersion: 8, schema: presentSchema.serialize() }));
  const ready = JSON.parse((await next)[0].toString());
  assert.equal(ready.type, 'connect');
  const shape = objectToShape({ ...makeObject('note', name, { x: 1, y: 2 }, { text: 'Read-only' }), id: 'blocked-note' });
  const pong = new Promise<void>(resolve => ws.on('message', raw => { if (raw.toString().includes('"pong"')) resolve(); }));
  ws.send(JSON.stringify({ type: 'push', clientClock: 1, diff: { [shape.id]: ['put', shape] } }));
  ws.send(JSON.stringify({ type: 'ping' }));
  await pong;
  assert.equal(store.getRoom(room).objects.length, 0);
  const ended = once(ws, 'close');
  assert.equal((await request('owner', { action: 'revoke', id: viewer.id })).status, 200);
  assert.equal((await ended)[0], 1008);
  assert.throws(() => guests.scope(mock, room));
  assert.equal((await accept(name)).status, 403);
});
