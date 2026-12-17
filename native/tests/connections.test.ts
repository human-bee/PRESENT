import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createConnectionHandler } from '../server/connections/routes';
import { readConnections } from '../server/connections/store';
import { configuredMcpProfiles, summarizeMcpProfiles } from '../server/mcp/profiles';
import { AgentError } from '../server/agents/contract';
import { fetchLinearProfile } from '../server/activities/linear';
import { publicMcpFetch } from '../server/mcp/public-transport';
import { startMcpFixture } from '../server/mcp/fixture';

test('local settings verify connections, keep keys private, and restrict canvas choices to advertised views', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'present-connections-'));
  const before = {
    data: process.env.PRESENT_DATA_DIRECTORY,
    key: process.env.LINEAR_API_KEY,
    profiles: process.env.PRESENT_MCP_PROFILES_FILE,
    mode: process.env.PRESENT_ACCESS_MODE,
  };
  process.env.PRESENT_DATA_DIRECTORY = directory;
  process.env.PRESENT_ACCESS_MODE = 'local';
  delete process.env.LINEAR_API_KEY;
  delete process.env.PRESENT_MCP_PROFILES_FILE;
  let checked = 0;
  const discover = async () => [
    { name: 'overview', hasView: true },
    { name: 'lookup', hasView: false },
  ];
  let dispatch: ReturnType<typeof createConnectionHandler>;
  const server = createServer((req, res) => {
    void dispatch(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  dispatch = createConnectionHandler(origin, {
    discover,
    checkLinearKey: async (key) => {
      checked++;
      if (key !== 'private-linear-fixture')
        throw new AgentError('This key could not read its Linear profile.', 400);
    },
  });
  const send = (path = '', method = 'GET', data?: unknown, from = origin) =>
    fetch(origin + '/api/connections' + path, {
      method,
      headers: { Origin: from, 'Content-Type': 'application/json' },
      ...(data !== undefined && { body: JSON.stringify(data) }),
    });

  try {
    assert.deepEqual(await (await send()).json(), { linear: 'disconnected', mcp: [] });
    assert.equal(
      (await send('/linear', 'PUT', { token: 'private-linear-fixture' }, 'https://unrelated.example'))
        .status,
      403,
    );
    assert.equal(checked, 0);
    assert.equal((await send('/linear', 'PUT', { token: 'invalid-key' })).status, 400);
    assert.equal(readConnections().linear, undefined);

    const connected = await send('/linear', 'PUT', { token: 'private-linear-fixture' });
    assert.deepEqual(await connected.json(), { linear: 'settings', mcp: [] });
    assert.equal(statSync(join(directory, 'settings', 'connections.json')).mode & 0o777, 0o600);
    const query = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://api.linear.app/graphql');
      assert.equal(new Headers(init.headers).get('Authorization'), 'private-linear-fixture');
      assert.doesNotMatch(String(init.body), /mutation/);
      return Response.json({
        data: {
          user: {
            id: 'account',
            name: 'Fixture person',
            url: 'https://linear.app/x/profiles/fixture',
            teams: { nodes: [{ name: 'Demo team' }] },
            assignedIssues: { nodes: [] },
          },
        },
      });
    });
    try {
      assert.equal(
        (await fetchLinearProfile('guest', 'viewer', AbortSignal.timeout(1000))).name,
        'Fixture person',
      );
      assert.equal(query.mock.callCount(), 1);
    } finally {
      query.mock.restore();
    }
    assert.equal((await send('/linear', 'DELETE')).status, 200);
    assert.equal(readConnections().linear, undefined);

    const candidate = {
      title: 'Demo canvas app',
      endpoint: 'https://example.com/mcp',
      token: 'private-app-fixture',
    };
    assert.deepEqual(await (await send('/mcp/discover', 'POST', candidate)).json(), {
      tools: await discover(),
    });
    assert.equal((await send('/mcp', 'PUT', { ...candidate, tools: ['lookup'] })).status, 400);
    assert.equal(
      (await send('/mcp', 'PUT', { ...candidate, tools: ['overview', 'missing'] })).status,
      409,
    );
    const saved = await send('/mcp', 'PUT', { ...candidate, tools: ['overview', 'lookup'] });
    assert.equal(saved.status, 200);
    const response = await saved.text();
    assert.ok(!response.includes('private-app-fixture'));
    const savedProfile = JSON.parse(response).mcp[0];
    assert.deepEqual(savedProfile, {
      id: savedProfile.id,
      title: 'Demo canvas app',
      tools: ['overview'],
      source: 'settings',
    });
    const [profile] = configuredMcpProfiles();
    assert.equal(profile.publicEndpoint, true);
    assert.equal(profile.headers.Authorization, 'Bearer private-app-fixture');
    assert.deepEqual(profile.tools, ['overview', 'lookup']);
    assert.deepEqual(summarizeMcpProfiles([profile])[0].tools, ['overview']);
    assert.equal((await send(`/mcp?id=${savedProfile.id}`, 'DELETE')).status, 200);
    assert.deepEqual(configuredMcpProfiles(), []);

    process.env.LINEAR_API_KEY = 'environment-fixture';
    process.env.PRESENT_MCP_PROFILES_FILE = join(directory, 'existing.json');
    writeFileSync(
      process.env.PRESENT_MCP_PROFILES_FILE,
      JSON.stringify({
        profiles: [
          {
            id: 'operator',
            title: 'Operator app',
            url: 'http://127.0.0.1:9200/mcp',
            tools: ['hello'],
            headers: { Authorization: 'private-operator-fixture' },
          },
        ],
      }),
    );
    const old = await (await send()).json();
    assert.equal(old.linear, 'server');
    assert.deepEqual(old.mcp, [
      { id: 'operator', title: 'Operator app', tools: ['hello'], source: 'server' },
    ]);
    assert.equal((await send('/linear', 'DELETE')).status, 409);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    for (const [name, value] of Object.entries({
      PRESENT_DATA_DIRECTORY: before.data,
      LINEAR_API_KEY: before.key,
      PRESENT_MCP_PROFILES_FILE: before.profiles,
      PRESENT_ACCESS_MODE: before.mode,
    })) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

test('managed MCP transport works with the SDK and uses the checked endpoint address', async () => {
  const fixture = await startMcpFixture();
  const publicUrl = 'https://example.com/mcp';
  let pinned = 0;
  const safeFetch = publicMcpFetch(publicUrl, {
    lookup: async (host) => {
      assert.equal(host, 'example.com');
      return [{ address: '93.184.216.34', family: 4 }];
    },
    request: (target, options, listener) => {
      assert.equal(target.href, publicUrl);
      const lookup = options.lookup;
      assert.ok(lookup);
      lookup('example.com', { family: 4 }, (error, address) => {
        assert.ifError(error);
        assert.equal(address, '93.184.216.34');
        pinned++;
      });
      return request(
        new URL(fixture.url),
        { method: options.method, headers: options.headers, signal: options.signal },
        listener,
      );
    },
  });
  const client = new Client({ name: 'fixture', version: '0.1.0' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(publicUrl), {
        fetch: safeFetch,
        requestInit: { headers: { 'X-Fixture-Secret': 'local-fixture-secret' } },
      }),
    );
    const list = await client.listTools();
    assert.ok(list.tools.some((tool) => tool.name === 'fixture_counter'));
    assert.ok(pinned > 0);
    await assert.rejects(safeFetch('https://other.example/mcp'), /changed endpoints/);
  } finally {
    await client.close();
    await fixture.close();
  }
});

test('private addresses cannot be reached when discovering a UI-managed app', async () => {
  const url = 'https://127.0.0.1/mcp';
  await assert.rejects(publicMcpFetch(url)(url), /public IPv4/);
});
