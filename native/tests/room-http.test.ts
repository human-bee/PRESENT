import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { privateRoomRedirect, privateRoomUrl } from '../server/private-room';
import { isLocalRequest } from '../server/http.js';

test('HTTP and WebSocket origin guard rejects foreign hosts and origins', () => {
  const request = (host: string, origin?: string) => ({ headers: { host, origin } }) as IncomingMessage;
  assert.equal(isLocalRequest(request('127.0.0.1:4317', 'http://127.0.0.1:4317'), 4317), true);
  assert.equal(isLocalRequest(request('localhost:4317', 'http://localhost:4317'), 4317), true);
  assert.equal(isLocalRequest(request('127.0.0.1:4317'), 4317), true);
  assert.equal(isLocalRequest(request('evil.example:4317'), 4317), false);
  assert.equal(isLocalRequest(request('127.0.0.1:4317', 'https://evil.example'), 4317), false);
  assert.equal(isLocalRequest(request('127.0.0.1:4317', 'null'), 4317), false);
  assert.equal(isLocalRequest(request('127.0.0.1:9999'), 4317), false);
});

test('private room redirects only its own loopback page and home, preserving focus and local recovery', () => {
  const path = '/r/' + 'a'.repeat(32);
  const home = 'https://mini.example.ts.net:8450' + path;
  const room = privateRoomUrl(home)!;
  const redirect = (route: string, dest = 'document', method = 'GET') =>
    privateRoomRedirect(room, { method, headers: { 'sec-fetch-dest': dest } }, new URL(route, 'http://127.0.0.1:4317'));
  assert.equal(redirect('/'), home);
  assert.equal(redirect(path + '?focus=shape%3Ahello'), home + '?focus=shape%3Ahello');
  assert.equal(redirect(path + '/'), home);
  assert.equal(redirect(path + '?local=1'), undefined);
  assert.equal(redirect('/r/' + 'b'.repeat(32)), undefined);
  assert.equal(redirect('/api/profile'), undefined);
  assert.equal(redirect(path, 'iframe'), undefined);
  assert.equal(redirect('/', 'document', 'POST'), undefined);
  assert.equal(privateRoomUrl(), undefined);
  for (const url of ['http://mini.example.ts.net' + path, 'https://other.test' + path, home + '?local=1', home + '#invite']) {
    assert.throws(() => privateRoomUrl(url));
  }
});
