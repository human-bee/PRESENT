import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createCodexApps } from '../server/connections/codex-apps';
import { LINEAR_APP } from '../server/connections/codex-linear';
import { askThroughCodex } from '../server/connections/codex-app-model';
import { record, type WireMessage } from '../server/agents/codex-wire';
import { appRequestSchema } from '../shared/codex-apps';
import { resolveVoiceCanvas } from '../src/voice/canvas-tool';

const roomId = 'a'.repeat(32);
const app = { id: 'app_github', name: 'GitHub' };
const ordinary = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const owned = [
  { link_id: 'link_demo', link_name: 'PRESENT App', email: 'private@example.test' },
  { link_id: 'link_second', link_name: 'Second workspace' },
];
const workspace = createHash('sha256').update('link_demo').digest('hex');
const read = {
  title: 'Search issues', description: 'Find issues and search titles.',
  annotations: ordinary,
  _meta: { connector_id: app.id },
  inputSchema: { type: 'object', required: ['query'], properties: { query: { type: 'string' } } },
};
const write = {
  title: 'Create issue', description: 'Create an issue with a title.',
  annotations: { ...ordinary, readOnlyHint: false },
  _meta: { connector_id: app.id },
  inputSchema: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } },
};

function fixture(linked = false, linear = false) {
  const installed = [
    { id: app.id, runtimeName: app.name, callable: true, enabled: true },
    ...(linear ? [{ id: LINEAR_APP, runtimeName: 'Linear', callable: true, enabled: true }] : []),
    ...Array.from({ length: 37 }, (_, i) => ({ id: `app_${i}`, runtimeName: `Fixture app ${i}`, callable: true, enabled: true })),
    { id: 'disabled_app', runtimeName: 'Unavailable', callable: false, enabled: false },
  ];
  const calls: { method: string; parameters: Record<string, unknown> }[] = [];
  const dynamicResults: unknown[] = [];
  const service = createCodexApps({ ask: askThroughCodex, wire: handle => {
    const listeners = new Set<(message: WireMessage) => void>();
    const scoped = new Map<string, string>();
    const notify = (message: WireMessage) => {
      for (const listener of listeners) listener(message);
    };
    return {
      listeners, send() {}, close() {},
      async request<T>(method: string, params: unknown) {
        const parameters = record(params);
        calls.push({ method, parameters });
        if (method === 'initialize') return {} as T;
        if (method === 'app/installed') return { apps: typeof parameters.threadId === 'string'
          ? installed.map(item => ({ ...item, callable: item.id === scoped.get(String(parameters.threadId)) }))
          : installed } as T;
        if (method === 'config/read') return { config: {
          apps: { [app.id]: { tools: { 'github.hidden': { enabled: false } } } },
          mcp_servers: { 'personal-local': {} },
        } } as T;
        if (method === 'model/list') return { data: [{ model: 'gpt-6.2-sol', supportedReasoningEfforts: [{ reasoningEffort: 'low' }] }] } as T;
        if (method === 'thread/start') {
          const config = record(parameters.config);
          const allowed = Object.entries(record(config.apps)).filter(([, value]) => record(value).enabled === true);
          assert.equal(record(record(config.mcp_servers)['personal-local']).enabled, false);
          assert.deepEqual(parameters.environments, []);
          assert.equal(parameters.ephemeral, true);
          const planner = Array.isArray(parameters.dynamicTools) && parameters.dynamicTools.length > 0;
          assert.equal(allowed.length, planner ? 0 : 1);
          const threadId = planner ? 'planner' : 'transport';
          if (allowed[0]) scoped.set(threadId, allowed[0][0]);
          return { thread: { id: threadId }, model: parameters.model } as T;
        }
        if (method === 'mcpServerStatus/list') {
          const searchTool = linked ? { ...read, _meta: { connector_id: app.id, link_accounts: owned },
            inputSchema: { properties: { query: { type: 'string' }, link_id: { type: 'string' } }, required: ['query', 'link_id'] } } : read;
          return { data: [{ name: 'codex_apps', tools: {
            ...(linear ? { 'linear.save_issue': {
              ...write, title: 'Update issue', _meta: { connector_id: LINEAR_APP, link_accounts: owned },
              inputSchema: { properties: { id: {}, state: {}, link_id: {} }, required: ['id', 'state', 'link_id'] },
            } } : {}),
            'github.search_issues': searchTool,
            'github.create_issue': write,
            'github.hidden': read,
            'other.search_issues': { ...read, _meta: { connector_id: 'app_0' } },
          } }] } as T;
        }
        if (method === 'turn/start') {
          assert.equal(parameters.threadId, 'planner');
          const input = (parameters.input as { text: string }[])[0].text;
          const toolCall = async (callId: string, args: object) => {
            const response = await handle({ id: callId, method: 'item/tool/call', params: {
              threadId: 'planner', turnId: 'first-turn', tool: 'connected_app', callId, arguments: args,
            } });
            dynamicResults.push(response);
          };
          await assert.rejects(handle({ id: 1, method: 'item/tool/call', params: {
            threadId: 'transport', tool: 'connected_app', callId: 'foreign', arguments: { action: 'find' },
          } }), /does not match/);
          await toolCall('find', { action: 'find', query: 'issue' });
          const create = input.startsWith('Create');
          const name = linear ? 'linear.save_issue' : create ? 'github.create_issue' : 'github.search_issues';
          await toolCall('describe', { action: 'describe', name });
          await toolCall('hidden', { action: 'call', name: 'github.hidden', arguments: { query: 'secret' } });
          await toolCall('unscoped', { action: 'call', name: 'other.search_issues', arguments: { query: 'secret' } });
          const exact = { action: 'call', name, arguments: linear ? {id:'FIX-7',state:'In Review'} : create ? { title: 'PRESENT sync' } : { query: 'PRESENT sync' } };
          await toolCall('exact', exact);
          await toolCall('exact', exact);
          notify({ method: 'item/completed', params: { threadId: 'planner', item: { type: 'agentMessage', text: create ? 'Ready to review.' : 'Found the fixture issue.' } } });
          notify({ method: 'turn/completed', params: { threadId: 'planner', turn: { id: 'first-turn', status: 'completed' } } });
          return { turn: { id: 'first-turn' } } as T;
        }
        if (method === 'mcpServer/tool/call') {
          assert.equal(parameters.threadId, 'transport');
          assert.equal(parameters.server, 'codex_apps');
          return { structuredContent: { issue: 'FIX-7', access_token: 'private-fixture-token' } } as T;
        }
        throw new Error(`Unexpected RPC ${method}`);
      },
    };
  } });
  return { service, calls, dynamicResults, invoked: () => calls.filter(call => call.method === 'mcpServer/tool/call') };
}

test('a fully specified Linear move uses the agent but keeps account review and single-use approval', async () => {
  const { service, calls, invoked } = fixture(true, true);
  const plan = await service.run({
    roomId, app: LINEAR_APP, accountRef: workspace, prompt: 'Move issue FIX-7 in PRESENT App. In Review',
  });
  assert.equal(plan.status, 'review');
  if (plan.status !== 'review') assert.fail('Expected review');
  assert.deepEqual(plan.approval.parameters, { id: 'FIX-7', state: 'In Review' });
  assert.equal(plan.approval.account, 'PRESENT App');
  assert.doesNotMatch(JSON.stringify(plan), /link_demo/);
  assert.equal(calls.some(call => call.method === 'turn/start'), true);
  assert.equal(invoked().length, 0);
  const input = { roomId, approvalId: plan.approval.approvalId };
  await service.approve(input);
  await assert.rejects(service.approve(input), /no longer available/);
  assert.deepEqual(invoked().map(call => [call.parameters.tool, call.parameters.arguments]), [
    ['linear.save_issue', { id: 'FIX-7', state: 'In Review', link_id: 'link_demo' }],
  ]);
});

test('the live catalog is projected for the picker and the model can call tools only from the requested app', async () => {
  const { service, calls, dynamicResults, invoked } = fixture();
  const list = await service.list();
  assert.equal(list.length, 38);
  assert.deepEqual(list.find(item => item.name === app.name), app);
  assert.ok(!calls.some(call => call.method === 'turn/start'));
  await assert.rejects(service.run({ roomId, app: 'Unavailable', prompt: 'List issues' }), /available app/);
  assert.deepEqual(await service.run({ roomId, app: 'Git Hub', prompt: 'Find issue PRESENT sync' }), {
    status: 'complete', app, model: 'gpt-6.2-sol', summary: 'Found the fixture issue.',
  });
  assert.deepEqual(invoked().map(call => [call.parameters.tool, call.parameters.arguments]), [
    ['github.search_issues', { query: 'PRESENT sync' }],
  ]);
  const outputs = JSON.stringify(dynamicResults);
  assert.match(outputs, /FIX-7/);
  assert.doesNotMatch(outputs, /private-fixture-token/);
  assert.match(outputs, /unavailable in the selected app/);
});

test('non-read-only tools require exact review and may run once in the original room', async () => {
  const { service, invoked } = fixture();
  const plan = await service.run({ roomId, app: app.id, prompt: 'Create the issue PRESENT sync' });
  assert.equal(plan.status, 'review');
  if (plan.status !== 'review') assert.fail('Expected app approval');
  assert.equal(invoked().length, 0);
  assert.deepEqual(plan.approval.parameters, { title: 'PRESENT sync' });
  await assert.rejects(service.approve({ roomId: 'b'.repeat(32), approvalId: plan.approval.approvalId }), /no longer available/);
  assert.equal((await service.approve({ roomId, approvalId: plan.approval.approvalId })).status, 'complete');
  await assert.rejects(service.approve({ roomId, approvalId: plan.approval.approvalId }), /no longer available/);
  assert.deepEqual(invoked().map(call => [call.parameters.tool, call.parameters.arguments]), [
    ['github.create_issue', { title: 'PRESENT sync' }],
  ]);
});

test('multiple linked accounts require a choice and the raw link stays inside the connector call', async () => {
  const { service, calls, dynamicResults, invoked } = fixture(true);
  const input = { roomId, app: app.id, prompt: 'Find issue PRESENT sync' };
  const options = await service.run(input);
  assert.equal(options.status, 'choose_account');
  assert.doesNotMatch(JSON.stringify(options), /link_demo|private@example.test/);
  assert.ok(!calls.some(call => call.method === 'turn/start'));
  assert.equal((await service.run({ ...input, accountRef: workspace })).status, 'complete');
  assert.equal(record(invoked()[0].parameters.arguments).link_id, 'link_demo');
  assert.doesNotMatch(JSON.stringify(dynamicResults), /link_id|link_demo/);
});

test('the composer form and the voice canvas tool hand off only the selected app and explicit request', () => {
  const request = { app: 'GitHub', prompt: 'find the open canvas issues' };
  assert.deepEqual(appRequestSchema.parse(request),request);
  assert.deepEqual(resolveVoiceCanvas({ action: 'codex_app', app: request.app, text: request.prompt }, null),
    { name: 'run_codex_app', args: request });
});
