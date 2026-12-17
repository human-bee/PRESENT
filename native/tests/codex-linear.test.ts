import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCodexLinear, parseLinearIssues } from '../server/connections/codex-linear';

const appId = 'asdk_app_69a089a326dc8191b32a3f2553f5be2c';
const roomId = 'a'.repeat(32);
const accountRef = createHash('sha256').update('link_fixture').digest('hex');

test('the local Codex connection sends only scoped read lookups using the room’s selected workspace', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'present-codex-linear-'));
  const previous = process.env.PRESENT_DATA_DIRECTORY;
  process.env.PRESENT_DATA_DIRECTORY = directory;
  const calls: { method: string; params: any }[] = [];
  let closeCount = 0;
  let unsafe = false;
  let anotherAppInScope = false;
  let unknownConfig = false;
  const list = {
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: {
      connector_id: appId,
      link_accounts: [
        {
          link_id: 'link_fixture',
          link_name: 'Test workspace',
          profile_email: 'private-fixture@example.com',
        },
        { link_id: 'link_other', link_name: 'Other workspace' },
      ],
    },
  };
  const service = createCodexLinear(() => ({
    async request<T>(method: string, params: unknown) {
      calls.push({ method, params });
      const input = params as { threadId?: string; tool?: string };
      if (method === 'initialize') return {} as T;
      if (method === 'config/read')
        return (unknownConfig
          ? {}
          : {
              config: {
                apps: { another: { enabled: true } },
                mcp_servers: { local: { enabled: true }, 'another.local': { enabled: true } },
              },
            }) as T;
      if (method === 'thread/start') return { thread: { id: 'fixture-thread' } } as T;
      if (method === 'app/installed')
        return {
          apps: [
            { id: appId, enabled: true, callable: true },
            { id: 'another', enabled: !input.threadId, callable: !input.threadId || anotherAppInScope },
          ],
        } as T;
      if (method === 'mcpServerStatus/list')
        return {
          data: [
            {
              name: 'codex_apps',
              tools: {
                'linear.list_issues': unsafe
                  ? { ...list, annotations: { ...list.annotations, readOnlyHint: false } }
                  : list,
                'linear.get_issue': list,
              },
            },
          ],
        } as T;
      if (method === 'mcpServer/tool/call') {
        const issue = {
          id: 'TEST-7',
          title: 'Fixture issue',
          status: 'Open',
          url: 'https://linear.app/example/issue/TEST-7',
          description: 'private unused body',
        };
        return input.tool === 'linear.get_issue'
          ? ({ content: [{ type: 'text', text: JSON.stringify(issue) }] } as T)
          : ({ structuredContent: { issues: [issue] } } as T);
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
    send() {},
    close() {
      closeCount++;
    },
  }));

  try {
    await assert.rejects(service.lookup({ roomId, query: 'viewer' }), /Choose a Linear workspace/);
    const accounts = await service.accounts();
    assert.deepEqual(accounts[0], { accountRef, label: 'Test workspace' });
    assert.doesNotMatch(JSON.stringify(accounts), /private-fixture|link_fixture/);
    assert.deepEqual(await service.connect({ roomId, accountRef }), {
      roomId,
      accountRef,
      label: 'Test workspace',
    });
    assert.doesNotMatch(
      readFileSync(join(directory, 'settings', 'connections.json'), 'utf8'),
      /private-fixture|link_fixture/,
    );
    await assert.rejects(
      service.lookup({ roomId: 'b'.repeat(32), query: 'viewer' }),
      /Choose a Linear workspace/,
    );
    const query = 'canvas scrolling';
    const search = await service.lookup({ roomId, query });
    assert.equal(search.account, 'Test workspace');
    assert.deepEqual(search.items, [
      {
        id: 'TEST-7',
        title: 'Fixture issue',
        status: 'Open',
        url: 'https://linear.app/example/issue/TEST-7',
      },
    ]);
    const lookupCall = calls.filter((call) => call.method === 'mcpServer/tool/call').at(-1)!;
    assert.deepEqual(lookupCall.params, {
      threadId: 'fixture-thread',
      server: 'codex_apps',
      tool: 'linear.list_issues',
      arguments: { query, link_id: 'link_fixture', limit: 8, fields: ['id', 'title', 'status', 'url'] },
    });
    assert.equal((await service.lookup({ roomId, query: 'test-7' })).items[0].id, 'TEST-7');
    const exact = calls.filter((call) => call.method === 'mcpServer/tool/call').at(-1)!;
    assert.equal(exact.params.tool, 'linear.get_issue');
    assert.equal(exact.params.arguments.id, 'TEST-7');

    const thread = calls.find((call) => call.method === 'thread/start')!.params;
    assert.equal(thread.ephemeral, true);
    assert.deepEqual(thread.environments, []);
    assert.equal(thread.config.features.hooks, false);
    assert.equal(thread.config.features.plugins, false);
    assert.equal(thread.config.apps.another.enabled, false);
    assert.equal(thread.config.apps[appId].default_tools_enabled, false);
    assert.deepEqual(Object.keys(thread.config.apps[appId].tools), [
      'linear.list_issues',
      'linear.get_issue',
    ]);
    assert.equal(thread.config.mcp_servers.local.enabled, false);
    assert.equal(thread.config.mcp_servers['another.local'].enabled, false);
    assert.ok(!calls.some((call) => call.method === 'turn/start'));

    unsafe = true;
    await assert.rejects(service.lookup({ roomId, query }), /approved read-only scope/);
    unsafe = false;
    anotherAppInScope = true;
    await assert.rejects(service.lookup({ roomId, query }), /app-only scope/);
    anotherAppInScope = false;
    unknownConfig = true;
    await assert.rejects(service.lookup({ roomId, query }), /could not verify its local tool configuration/);
    assert.equal(calls.filter((call) => call.method === 'mcpServer/tool/call').length, 2);
    assert.equal(calls.filter((call) => call.method === 'initialize').length, closeCount);
  } finally {
    if (previous === undefined) delete process.env.PRESENT_DATA_DIRECTORY;
    else process.env.PRESENT_DATA_DIRECTORY = previous;
    rmSync(directory, { recursive: true, force: true });
  }
});

test('only projected issue fields and HTTPS Linear links leave the lookup', () => {
  assert.deepEqual(
    parseLinearIssues(
      {
        structuredContent: {
          issues: [
            {
              id: 'TEST-3',
              title: 'A title',
              description: 'unpublished',
              url: 'https://bad.example/checkout',
            },
          ],
        },
      },
      false,
    ),
    [{ id: 'TEST-3', title: 'A title' }],
  );
  assert.throws(
    () =>
      parseLinearIssues({ isError: true, content: [{ type: 'text', text: 'private details' }] }, false),
    /could not complete/,
  );
});
