import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dataPath } from '../server/data-path';
import type {WireMessage} from '../server/agents/codex-wire';
import { projectMessages, workspaceRequest } from '../server/agents/canvas-codex';
import { projectTurn } from '../server/agents/thread-feed';
import { mergeTurns, turnMatches } from '../shared/thread-feed';
import {createThreadConversation} from '../src/threads/conversation';
import {viewerRequest} from '../src/threads/thread-intent';
import { workspaceFolder, workspacePath } from '../shared/codex-workspace';
import { publicEvidence } from '../server/agents/research';
import { createRealtimeEvents } from '../src/voice/realtime-events';
import { createVoiceTiming } from '../src/voice/timing';

const roomId = 'a'.repeat(32),
  threadId = randomUUID(),
  cwd = '/project',
  model = 'demo';
const open = { roomId, action: 'open', threadId, host: 'macbook' };
const thread = { id: threadId, cwd, name: 'A native project thread', model };
type Connect = NonNullable<Parameters<typeof workspaceRequest>[2]>;
function fixture(respond: (method: string, params: any) => unknown,listeners?:Set<(event:WireMessage)=>void>) {
  const calls: string[] = [];
  const connect: Connect = async (host, use) => {
    assert.equal(host, 'macbook');
    return use(
      {
        listeners,
        request: async <T>(method: string, params: unknown) => {
          calls.push(method);
          return respond(method, params) as T;
        },
      },
      [cwd, '/other'],
      [{ model, hidden: false, supportedReasoningEfforts: [] }],
    );
  };
  return { calls, request: (input: object) => workspaceRequest(input, roomId, connect) };
}

test('live send verifies exact committed input before history catches up and suppresses new-ID retries',async t=>{
 const listeners=new Set<(event:WireMessage)=>void>();
 const input={...open,host:'macbook' as const,action:'continue' as const,requestId:randomUUID(),approved:true as const,cwd,model,text:randomUUID(),dispatch:{mode:'send' as const,voice:true as const,revision:0,latest:null}};
 t.after(()=>assert.equal(existsSync(dataPath('private-thread-controls', roomId, input.host, threadId + '.json.voice')),false));
 const f=fixture((m,p)=>{
   if(m==='thread/read'||m==='thread/resume')return {thread,cwd,model,sandbox:{type:'readOnly'}};
   if(m==='thread/turns/list')return {data:[]};
   assert.equal(m,'turn/start');
   for(const listener of listeners)listener({method:'item/completed',params:{threadId,turnId:'new',item:{type:'userMessage',clientId:p.clientUserMessageId,content:p.input}}});
   return {turn:{id:'new',status:'inProgress'}};
 },listeners);
 const r=await f.request(input);
 assert.equal(r.status,'delivered');
 assert.deepEqual(r.deliveryReceipt,{source:'event',threadId,host:input.host,turnId:'new',requestId:input.requestId});
 assert.equal(listeners.size,0);
 assert.equal((await f.request(input)).status,'delivered');
 const retry=await f.request({...input,requestId:randomUUID()});
 assert.equal(retry.status,'unverifiable');assert.match(retry.message,/recently attempted/);
 assert.equal(f.calls.filter(m=>m==='turn/start').length,1);
});

test('exact live receipt wins while a history read is still waiting',{timeout:1500},async()=>{
 const listeners=new Set<(event:WireMessage)=>void>();
 const requestId=randomUUID(),text='Confirm once';
 const f=fixture((m,p)=>{
   if(m==='thread/read'||m==='thread/resume')return {thread,cwd,model};
   if(m==='turn/start')return {turn:{id:'exact'}};
   if(p.itemsView==='summary')return {data:[]};
   queueMicrotask(()=>{
     for(const listener of listeners)listener({method:'item/completed',params:{threadId,turnId:'exact',item:{type:'userMessage',clientId:requestId,content:[{type:'text',text}]}}});
   });
   return new Promise(()=>{});
 },listeners);
 const r=await f.request({...open,action:'continue',approved:true,cwd,model,text,requestId});
 assert.equal(r.deliveryReceipt?.source,'event');
 assert.equal(listeners.size,0);
 assert.equal(f.calls.filter(m=>m==='turn/start').length,1);
});

test('even matching client and turn IDs cannot verify another message body',async()=>{
 const requestId=randomUUID();
 const f=fixture((m,p)=>{
   if(m==='thread/read'||m==='thread/resume')return {thread,cwd,model};
   if(m==='turn/start')return {turn:{id:'other'}};
   return {data:p.itemsView==='summary'?[]:[{id:'other',items:[{type:'userMessage',clientId:requestId,content:[{type:'text',text:'Other'}]}]}]};
 });
 const r=await f.request({...open,action:'continue',requestId,approved:true,cwd,model,text:'Original'});
 assert.equal(r.status,'accepted');assert.equal(r.deliveryReceipt,undefined);
 assert.equal(f.calls.filter(m=>m==='turn/start').length,1);
});

test('native history requires only read methods and no local receipt', async () => {
  const f = fixture((m, p) => {
    if (m === 'thread/list') return { data: [thread, { ...thread, cwd: '/excluded' }] };
    assert.equal(p.threadId, threadId);
    if (m === 'thread/read') return { thread };
    return { data: [{ turnId: 't', item: { type: 'agentMessage', text: 'History' } }], nextCursor: '2' };
  });
  const listed = await f.request({ roomId, action: 'list', host: 'macbook', query: 'native' });
  assert.equal(listed.rows?.length, 1);
  const result = await f.request(open);
  assert.equal(result.status, 'verified');
  assert.equal(result.history?.[0].text, 'History');
  assert.equal(result.cursor, '2');
  assert.deepEqual(f.calls, ['thread/list', 'thread/read', 'thread/items/list']);
});

test('missing, disconnected, denied and mismatch never resume, send or change destination', async () => {
  for (const [out, expected] of [
    [new Error('rpc', { cause: { message: 'thread not loaded' } }), 'no_match'],
    [new Error('rpc', { cause: { message: 'Permission denied' } }), 'unauthorized'],
    [new Error('Connection closed'), 'disconnected'],
    [{ thread: { ...thread, cwd: '/elsewhere' } }, 'unauthorized'],
    [{ thread: { ...thread, id: randomUUID() } }, 'unverifiable'],
  ] as const) {
    const f = fixture(() => {
      if (out instanceof Error) throw out;
      return out;
    });
    assert.equal((await f.request(open)).status, expected);
    assert.deepEqual(f.calls, ['thread/read']);
  }
  assert.equal(
    (
      await workspaceRequest(open, roomId, async () => {
        throw Error('permission denied');
      })
    ).status,
    'unauthorized',
  );
  assert.equal(
    (
      await workspaceRequest(open, roomId, async () => {
        throw Error('not configured');
      })
    ).status,
    'disconnected',
  );
  const f = fixture(() => null);
  assert.equal((await f.request({ ...open, roomId: 'b'.repeat(32) })).status, 'unauthorized');
  assert.equal((await f.request({ ...open, threadId: 'bad' })).status, 'unverifiable');
  assert.deepEqual(f.calls, []);
});

test('a reviewed continuation is host, model and text bound and a receipt does not prove delivery', async () => {
  const input = { ...open, action: 'continue', requestId: randomUUID(), cwd, model, text: 'A follow-up' };
  const f = fixture((m, p) => {
    assert.equal(p.threadId, threadId);
    if (m === 'thread/read' || m === 'thread/resume') return { thread, cwd, model };
    if (m === 'turn/start') return { turn: { id: 'new-turn', status: 'inProgress' } };
    if (m === 'thread/turns/list')
      return {
        data: p.itemsView === 'summary' ? [] : [{ id: 'new-turn', items: [{ type: 'userMessage', content: [{ type: 'text', text: input.text }] }] }],
      };
    throw Error('unexpected');
  });
  assert.equal((await f.request(input)).status, 'unverifiable');
  assert.deepEqual(f.calls, []);
  const approved = { ...input, approved: true };
  assert.equal((await f.request({ ...approved, cwd: '/other' })).status, 'unverifiable');
  assert.equal((await f.request(approved)).status, 'delivered');
  assert.equal((await f.request(approved)).status, 'delivered');
  assert.equal((await f.request({ ...approved, text: 'different' })).status, 'unverifiable');
  assert.equal(f.calls.filter((m) => m === 'turn/start').length, 1);
  const r = fixture((m) => (m === 'turn/start' ? { turn: { id: 'receipt' } } : { thread, cwd, model, data: [] }));
  assert.equal((await r.request({ ...approved, requestId: randomUUID() })).status, 'accepted');
});

test('restrict imports, omit internal items and reject symlinks before reading', async () => {
  for (const path of [
    '.env',
    'docs/../secrets.txt',
    'docs/foo.env.md',
    'docs/secret/file.md',
    'public/.ssh/id.png',
    '/project/docs/file.md',
    'public/code.js',
  ]) {
    assert.equal(workspacePath(path) || workspaceFolder(path), false, path);
  }
  const f = fixture(() => ({ isDirectory: true, isSymlink: true }));
  assert.equal(
    (await f.request({ roomId, action: 'file', host: 'macbook', root: 0, path: 'docs/sample.md' })).status,
    'unauthorized',
  );
  assert.deepEqual(f.calls, ['fs/getMetadata']);
  const out = projectMessages(
    [
      { type: 'commandExecution', text: 'internal' },
      { type: 'reasoning', text: 'hidden' },
      {
        type: 'userMessage',
        content: [
          { type: 'text', text: 'https://example.com' },
          { type: 'localImage', path: cwd + '/docs/sample.png' },
        ],
      },
      { type: 'imageGeneration', result: 'iVBORw0KGgo=' },
      { type: 'fileChange', changes: [{ path: '/outside/README.md' }] },
    ].map((item) => ({ item })),
    cwd,
  );
  assert.deepEqual(
    out.flatMap((m) => m.assets.map((a) => a.kind)),
    ['file', 'link', 'image', 'reference'],
  );
  assert.ok(!JSON.stringify(out).includes('internal'));
});

test('public research is opt-in, separates private data and has an unavailable outcome', async () => {
  const run=createThreadConversation({personal:true,current:()=>true,post:async()=>assert.fail(),context:()=>({read:()=>null,workspace:async x=>{assert.deepEqual(x,{tab:'web',query:'lunar tides',share:true});return {status:'opened',message:'ok'};}})});
  const reply=await run({id:randomUUID(),at:1,text:'Search the web for lunar tides and add the findings to the canvas'},{action:'workspace',workspaceCommand:'web',query:'lunar tides',share:true});
  assert.equal(reply.status,'opened');
  const input = { roomId, action: 'research', query: 'lunar tides' };
  const r = await workspaceRequest(input, roomId, undefined, async (q) => {
    assert.equal(q, input.query);
    throw Error();
  });
  assert.equal(r.status, 'unavailable');
  assert.equal((await workspaceRequest({ ...input, selection: ['secret'] }, roomId)).status, 'unverifiable');
  for (const text of [
    'look up codex://threads/' + threadId,
    'open /Users/local/private',
    'find shape:abc',
    'read https://example.ts.net/room',
  ]) {
    await assert.rejects(
      publicEvidence(text, new AbortController().signal, {
        apiKey: () => 'fixture',
        fetch: async () => {
          throw Error('leaked');
        },
        now: Date.now,
      }),
      /Remove private/,
    );
  }
});

test('late queue caption uses the selection from speech start and executes once', async () => {
  let selection: any = { selectedIds: ['old'], objects: [] };
  const results: any[] = [];
  const ev = createRealtimeEvents({
    current: () => true,
    mode: () => 'ambient',
    send: () => {},
    record: () => {},
    status: () => {},
    error: (e) => {
      throw e;
    },
    warning: () => {},
    selection: () => selection,
    execute: async (_, args, id, speech) => {
      results.push(speech);
      return { status: 'queued' };
    },
    timing: createVoiceTiming(),
  });
  await ev({ type: 'input_audio_buffer.speech_started' });
  selection = null;
  const event = (e: any) => ev({ type: 'response.event', delegation_id: 'd', event: e });
  await event({ type: 'response.created', response: { id: 'r' } });
  const call = {
    type: 'response.output_item.done',
    response: { id: 'r' },
    item:{type:'function_call',call_id:'c',name:'room_canvas',arguments:'{"action":"followup","delivery":"queue"}'},
  };
  await event(call);
  await new Promise((resolve) => setTimeout(resolve, 25));
  await ev({ type: 'session.input_transcript.delta', event_id: 'words', delta: 'Queue this prompt as a follow-up.' });
  await event(call);
  await event({ type: 'response.completed', response: { id: 'r' } });
  assert.equal(results.length, 1);
  assert.deepEqual(results[0].selection.selectedIds, ['old']);
  ev.close();
});

test('thread view projects only public phases and bounded tool output', () => {
  const items = projectTurn([
    { type: 'userMessage', content: [{ type: 'text', text: 'Find this' }] },
    { type: 'agentMessage', phase: 'commentary', text: 'Checking' },
    { type: 'agentMessage', phase: 'analysis', text: 'internal' },
    { type: 'reasoning', summary: ['internal'], content: ['internal'] },
    { type: 'agentMessage', moderation: { moderated: true }, text: 'internal' },
    { type: 'commandExecution', command: 'internal', aggregatedOutput: 'Done', exitCode: 0 },
    {
      type: 'mcpToolCall',
      server: 'docs',
      tool: 'lookup',
      arguments: { secret: 'internal' },
      result: { content: [{ type: 'text', text: 'Useful result' }] },
    },
    { type: 'dynamicToolCall', tool: 'scan', contentItems: [{ type: 'inputText', text: 'Authorization: internal' }] },
    { type: 'agentMessage', phase: 'final_answer', text: 'Finished' },
  ]);
  assert.doesNotMatch(JSON.stringify(items), /internal/);
  assert.deepEqual(
    items.map((i) => i.kind),
    ['user', 'progress', 'unavailable', 'unavailable', 'tool', 'tool', 'tool', 'reply'],
  );
  assert.match(items[4].result!, /Done/);
  const latest = { id: 't1', items };
  const before = { id: 't1', items: items.slice(0, 1) };
  const history = mergeTurns(mergeTurns([before], [latest]), [before, { id: 't0', items: [] }], true);
  assert.deepEqual(
    history.map((t) => t.id),
    ['t1', 't0'],
  );
  assert.ok(turnMatches(history[0], 'USEFUL result'));
  assert.ok(turnMatches(history[0], 't1'));
  assert.equal(turnMatches(history[0], 'internal'), false);
});

test('watch and citation pin the host and recheck access, with no resume or send', async () => {
  const f = fixture((m, p) => {
    assert.equal(p.threadId, threadId);
    if (m === 'thread/read') return { thread };
    if (m === 'thread/turns/list') {
      assert.equal(p.itemsView, 'full');
      return { data: [{ id: 't1', items: [] }], nextCursor: 'older' };
    }
    assert.equal(p.turnId, 't1');
    return {
      data: [{ turnId: 't1', item: { type: 'agentMessage', text: p.cursor ? 'second' : 'first' } }],
      nextCursor: p.cursor ? null : 'second',
    };
  });
  const r = await f.request({ ...open, action: 'watch' });
  assert.equal(r.page?.cursor, 'older');
  const source = await f.request({ ...open, action: 'turn', turnId: 't1' });
  assert.deepEqual(
    source.page?.turns[0].items.map((i) => i.text),
    ['first', 'second'],
  );
  assert.deepEqual(f.calls, [
    'thread/read',
    'thread/turns/list',
    'thread/read',
    'thread/items/list',
    'thread/items/list',
  ]);
  const bad = fixture((m) =>
    m === 'thread/read' ? { thread } : { data: [{ turnId: 't2', item: { type: 'agentMessage', text: 'wrong' } }] },
  );
  assert.equal((await bad.request({ ...open, action: 'turn', turnId: 't1' })).status, 'unavailable');
  const denied = fixture(() => ({ thread: { ...thread, cwd: '/elsewhere' } }));
  assert.equal((await denied.request({ ...open, action: 'watch' })).status, 'unauthorized');
  assert.deepEqual(denied.calls, ['thread/read']);
});

test('widget and citation actions open a viewer or an unsent draft',async()=>{
 const calls:unknown[]=[];
 const run=createThreadConversation({personal:true,current:()=>true,post:async()=>assert.fail(),context:()=>({read:()=>null,workspace:async x=>{calls.push(x);return {status:'opened',message:'ok'};}})});
 const text='codex://threads/'+threadId;
 await run({id:randomUUID(),text,at:1},{action:'workspace',workspaceCommand:'openWidget'});
 const cite={action:'workspace',workspaceCommand:'linkedTurn'} as const;
 assert.equal((await run({id:randomUUID(),text:'Reference',at:1},cite)).status,'unavailable');
 await run({id:randomUUID(),text:'Reference',at:1,selection:{pageId:'page:a',selectedIds:['shape:p'],objects:[]}},cite);
 assert.deepEqual(calls,[{tab:'threads',widget:true,query:text},{tab:'threads',citation:{promptId:'shape:p'}}]);
});

test('only the forwarded Codex message becomes searchable, never the source or unrelated tool envelopes', () => {
  const incoming = {
    type: 'functionCallOutput',
    name: 'send_message_to_thread',
    namespace: 'codex_app',
    output:
      '<codex_delegation>\n  <source_thread_id>' +
      threadId +
      '</source_thread_id>\n  <input>Acceptance test\nFollow-up</input>\n</codex_delegation>',
  };
  const items = projectTurn([
    incoming,
    { ...incoming, namespace: 'other' },
    { ...incoming, output: 'private ' + incoming.output },
    { ...incoming, name: 'read_thread' },
  ]);
  assert.deepEqual(items, [{ id: 'item-0', kind: 'user', via: 'codex', text: 'Acceptance test\nFollow-up' }]);
  const history = projectMessages([{ turnId: 't1', item: incoming }], cwd);
  assert.equal(history[0]?.role, 'forwarded');
  assert.equal(history[0]?.text, items[0].text);
});

test('a detached incomplete head is uncertain, a confirmed interruption stays interrupted, and completion replaces it', async () => {
  const head = {
    id: 'latest',
    items: [{ type: 'agentMessage', phase: 'commentary', text: 'Checking' }],
    status: 'interrupted',
    completedAt: null,
    durationMs: null,
  };
  const f = fixture((m) =>
    m === 'thread/read' ? { thread } : { data: [head, { ...head, id: 'ended', completedAt: 123 }] },
  );
  const read = () => f.request({ ...open, action: 'watch' });
  const r = await read();
  assert.deepEqual(
    r.page?.turns.map((t) => t.status),
    ['unconfirmed', 'interrupted'],
  );
  assert.equal(
    (
      await f.request({
        ...open,
        action: 'continue',
        model,
        cwd,
        text: 'test',
        approved: true,
        requestId: randomUUID(),
      })
    ).status,
    'busy',
  );
  head.status = 'completed';
  head.items.push({ type: 'agentMessage', phase: 'final_answer', text: 'Done' });
  const complete = await read();
  assert.equal(complete.page?.turns[0].status, 'completed');
  assert.equal(complete.page?.turns[0].items.at(-1)?.text, 'Done');
  assert.ok(!f.calls.includes('turn/start'));
});

test('structured user inputs and public replies omit desktop markup and private attachment paths', () => {
  const shown = projectTurn([
    {
      type: 'userMessage',
      content: [
        {
          type: 'text',
          text: '# Files mentioned by the user:\n## x.png: /private/x.png\n\n## My request:\nKeep the screenshot',
        },
        { type: 'localImage', path: '/private/x.png' },
      ],
    },
    { type: 'agentMessage', phase: 'commentary', text: '::browser-complete{title="Hidden noise"}' },
    {
      type: 'agentMessage',
      phase: 'final_answer',
      text: '**Done**\n<oai-mem-citation>private note</oai-mem-citation>',
    },
  ]);
  assert.deepEqual(
    shown.map((i) => i.text),
    ['Keep the screenshot', '**Done**'],
  );
  assert.equal(shown[0].assets?.[0].title, 'x.png');
  assert.doesNotMatch(JSON.stringify(shown), /private|Hidden noise/);
});

test('owner queue, preferences and exact follow-up are separate operations', async () => {
  const id = randomUUID(),
    requestId = randomUUID(),
    dest = { ...open, threadId: randomUUID() };
  const options = { model: 'fast-model', access: 'workspace-write', speed: 'priority', effort: 'medium' };
  const called: string[] = [];
  const connect: Connect = async (_host, use) =>
    use(
      {
        request: async <T>(method: string, raw: unknown) => {
          called.push(method);
          const p = raw as any;
          assert.equal(p.threadId, dest.threadId);
          const current = { ...thread, id: dest.threadId };
          if (method === 'thread/read') return { thread: current } as T;
          if (method === 'thread/resume') {
            assert.equal(p.model, options.model);
            assert.equal(p.sandbox, options.access);
            assert.equal(p.allowProviderModelFallback, false);
            return { thread: current, cwd, model: p.model, sandbox: { type: 'workspaceWrite' } } as T;
          }
          if (method === 'turn/start') {
            assert.equal(p.effort, options.effort);
            assert.equal(p.serviceTierForTurn, 'priority');
            assert.equal(p.sandboxPolicy.networkAccess, false);
            assert.equal(p.input[0].text, 'edited');
            return { turn: { id: 'next', status: 'inProgress' } } as T;
          }
          assert.equal(method, 'thread/turns/list');
          return {
            data: [
              {
                id: called.includes('turn/start') ? 'next' : 'first',
                status: 'completed',
                items: [{ type: 'userMessage', clientId: requestId, content: [{ type: 'text', text: 'edited' }] }],
              },
            ],
          } as T;
        },
      },
      [cwd],
      [
        { model, hidden: false, supportedReasoningEfforts: [] },
        {
          model: options.model,
          supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
          serviceTiers: [{ id: 'priority', name: 'Fast', description: '' }],
        },
      ],
    );
  const update = (revision: number, change: object) =>
    workspaceRequest({ ...dest, action: 'controls', revision, change }, roomId, connect);
  assert.equal(
    (await update(0, { op: 'settings', options: { ...options, model: 'invented' } })).status,
    'unverifiable',
  );
  assert.equal((await update(0, { op: 'settings', options })).status, 'saved');
  assert.equal((await update(1, { op: 'queue', id, text: 'draft' })).status, 'queued');
  assert.equal((await update(1, { op: 'remove', id })).status, 'unverifiable');
  assert.equal((await update(2, { op: 'queue', id, text: 'edited' })).controls?.queue.length, 1);
  assert.deepEqual(new Set(called), new Set(['thread/read']));
  const q = (await workspaceRequest({ ...dest, action: 'watch' }, roomId, connect)).controls!;
  assert.equal(q.queue[0].text, 'edited');
  assert.deepEqual(q.options, options);
  const send = {
    ...dest,
    action: 'continue',
    cwd,
    model: options.model,
    requestId,
    text: 'edited',
    dispatch: { mode: 'send', latest: 'first', revision: q.revision, queuedId: id },
  };
  assert.equal((await workspaceRequest(send, roomId, connect)).status, 'unverifiable');
  assert.equal(
    (await workspaceRequest({ ...send, approved: true, requestId: randomUUID(), text: 'wrong' }, roomId, connect))
      .status,
    'unverifiable',
  );
  assert.ok(!called.includes('thread/resume'));
  const result = await workspaceRequest({ ...send, approved: true }, roomId, connect);
  assert.equal(result.status, 'delivered');
  assert.equal(result.controls?.queue.length, 0);
  assert.equal(called.filter((m) => m === 'turn/start').length, 1);
});

test('App Server Queue matches exact receipts, coalesces retries and never starts, holds or steers', async () => {
  for (const scenario of ['ok', 'missing', 'mismatch', 'changed', 'denied']) {
    const requestId = randomUUID(),
      text = 'Continue later.';
    const f = fixture((method, params) => {
      if (method === 'thread/read') return { thread };
      if (method === 'thread/turns/list')
        return { data: [{ id: scenario === 'changed' ? 'other' : 'target', status: 'inProgress' }] };
      assert.equal(method, 'thread/queue/add');
      assert.equal(params.threadId, threadId);
      assert.equal(params.clientUserMessageId, requestId);
      assert.equal(params.input[0].text, text);
      if (scenario === 'missing') throw Error('RPC', { cause: { code: -32601, message: 'unknown method' } });
      if (scenario === 'denied') throw Error('RPC', { cause: { message: 'permission denied' } });
      return {
        queuedSubmission: {
          ...params,
          id: 'server-id',
          clientUserMessageId: scenario === 'mismatch' ? 'unrelated' : requestId,
        },
      };
    });
    const exact = {
      ...open,
      action: 'continue',
      cwd,
      model,
      requestId,
      text,
      approved: true,
      dispatch: { mode: 'queue', latest: 'target', revision: 0 },
    };
    assert.equal((await f.request({ ...exact, approved: false })).status, 'unverifiable');
    assert.equal(f.calls.length, 0);
    const [first, second] = await Promise.all([f.request(exact), f.request(exact)]);
    assert.equal(
      first.status,
      scenario === 'ok'
        ? 'queued'
        : scenario === 'missing'
          ? 'unavailable'
          : scenario === 'denied'
            ? 'unauthorized'
            : 'unverifiable',
    );
    assert.equal(second.status, first.status);
    assert.equal(first.submissionId, scenario === 'ok' ? 'server-id' : undefined);
    assert.equal(first.controls?.queue.length ?? 0, 0);
    assert.equal(f.calls.filter((m) => m === 'thread/queue/add').length, scenario === 'changed' ? 0 : 1);
    assert.ok(f.calls.every((m) => ['thread/read', 'thread/turns/list', 'thread/queue/add'].includes(m)));
  }
});

test('steer requires the inspected active turn, never resumes and never falls back to sending', async () => {
  for (const scenario of ['changed', 'unavailable', 'accepted', 'verified']) {
    const requestId = randomUUID();
    const f = fixture((m, p) => {
      if (m === 'thread/read') return { thread };
      if (m === 'turn/steer') {
        assert.equal(p.expectedTurnId, 'target');
        assert.equal(p.clientUserMessageId, requestId);
        assert.ok(!p.model);
        if (scenario === 'unavailable') throw Error('RPC', { cause: { message: 'thread not loaded' } });
        return { turnId: 'target' };
      }
      assert.equal(m, 'thread/turns/list');
      return {
        data: [
          {
            id: scenario === 'changed' ? 'other' : 'target',
            status: 'inProgress',
            items: [
              {
                type: 'userMessage',
                clientId: scenario === 'verified' ? requestId : 'previous',
                content: [{ type: 'text', text: 'keep going' }],
              },
            ],
          },
        ],
      };
    });
    const r = await f.request({
      ...open,
      cwd,
      model,
      action: 'continue',
      text: 'keep going',
      requestId,
      approved: true,
      dispatch: { mode: 'steer', latest: 'target', revision: 0 },
    });
    assert.equal(r.status, scenario === 'changed' ? 'unverifiable' : scenario === 'verified' ? 'delivered' : scenario);
    assert.equal(f.calls.includes('turn/steer'), scenario !== 'changed');
    assert.ok(!f.calls.includes('turn/start') && !f.calls.includes('thread/resume'));
  }
});

test('personal commands need an actual selected widget',()=>{
 const s={pageId:'page:x',selectedIds:['shape:ref']};
 assert.throws(()=>viewerRequest({action:'look',threadCommand:'settings'},s));
});

test('agent actions require the current widget, explicit destination, fresh turn and approval', async () => {
  const { connectWidget, controlWidget } = await import('../src/threads/thread-commands');
  const shapeId = 'shape:test',
    page = 'page:p',
    received: unknown[] = [];
  const off = connectWidget(shapeId, {
    threadId,
    page,
    run: async (c) => {
      received.push(c);
      return { status: 'verified', message: 'ok' };
    },
  });
  try {
    const args = { action: 'steer', shapeId, text: 'Demo', threadId, expectedTurnId: 'turn-1' };
    assert.throws(() => controlWidget({ ...args, threadId: randomUUID(), approved: true }, page), /changed/);
    assert.throws(() => controlWidget(args, page), /Confirm/);
    assert.throws(() => controlWidget({ ...args, approved: true }, 'page:q'), /private/);
    assert.equal(received.length, 0);
    await controlWidget(
      { threadId, shapeId, action: 'configure', approved: true, options: { speed: 'priority' } },
      page,
    );
    assert.deepEqual(received[0], { action: 'configure', options: { speed: 'priority' } });
    await controlWidget({ ...args, approved: true }, page);
    assert.equal(received.length, 2);
  } finally {
    off();
  }
});

test('a detached thread uses only verified saved options and retries a preflight failure with a new request ID', async () => {
  const id = randomUUID(), requestId = randomUUID(), text = 'Reference codex://threads/' + randomUUID();
  const base = { ...open, threadId: id, host: 'macbook' };
  const detached = { ...thread, id, model: undefined };
  const options = { model: 'gpt-6.3-astra', access: 'workspace-write', effort: 'max', speed: 'default' };
  const writes: any[] = [];
  const send = (input: object) => workspaceRequest({ ...base, ...input }, roomId, async (_, use) => use({
    request: async <T>(method: string, raw: unknown) => {
      const p = raw as any;
      assert.equal(p.threadId, id);
      if (method === 'thread/read') return { thread: detached } as T;
      if (method === 'thread/turns/list') return { data: writes.map(w => ({
        id: 'new', status: 'completed', items: [{ type: 'userMessage', clientId: w.clientUserMessageId, content: w.input }],
      })) } as T;
      assert.equal(p.model, options.model);
      if (method === 'thread/resume') {
        assert.equal(p.allowProviderModelFallback, false);
        assert.equal(p.sandbox, options.access);
        return { thread: detached, model: p.model, cwd, sandbox: { type: 'workspaceWrite' } } as T;
      }
      assert.equal(method, 'turn/start');
      writes.push(p);
      return { turn: { id: 'new', status: 'inProgress' } } as T;
    },
  }, [cwd], [{ model: options.model, supportedReasoningEfforts: [{ reasoningEffort: options.effort }] }]));
  const input = { action: 'continue', requestId, approved: true, model: options.model, cwd, text,
    dispatch: { mode: 'send', voice: true, revision: 0, latest: null } };
  const first = await send(input);
  assert.equal(first.notSubmitted, true);
  assert.equal(writes.length, 0);
  assert.equal((await send({ action: 'controls', revision: 0, change: { op: 'settings', options } })).status, 'saved');
  const target = await send({ action: 'target' });
  assert.deepEqual(target.sendOptions, options);
  const retry = { ...input, requestId: randomUUID(), dispatch: { ...input.dispatch, revision: target.revision } };
  const receipt = await send(retry);
  assert.equal(receipt.status, 'delivered');
  assert.equal(receipt.deliveryReceipt?.requestId, retry.requestId);
  assert.equal(receipt.notSubmitted, undefined);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].input[0].text, text);
  assert.equal(writes[0].serviceTierForTurn, 'default');
  assert.equal(writes[0].effort, 'max');
  assert.equal(writes[0].sandboxPolicy.type, 'workspaceWrite');
});

test('only a definite protocol rejection frees an attempted send, a lost response stays protected', async () => {
  for (const rejected of [true, false]) {
    const text = randomUUID();
    let starts = 0;
    const f = fixture((method) => {
      if (method === 'thread/read' || method === 'thread/resume') return { thread, cwd, model, sandbox: { type: 'readOnly' } };
      if (method === 'thread/turns/list') return { data: [] };
      assert.equal(method, 'turn/start');
      starts++;
      throw rejected ? new Error('Invalid params', { cause: { code: -32602 } }) : Error('Timeout');
    });
    const send = () => f.request({ ...open, host: 'macbook', action: 'continue', approved: true, requestId: randomUUID(),
      model, cwd, text, dispatch: { mode: 'send', voice: true, revision: 0, latest: null } });
    const receipt = await send();
    assert.equal(!!receipt.notSubmitted, rejected);
    assert.ok(!receipt.deliveryReceipt);
    await send();
    assert.equal(starts, rejected ? 2 : 1);
  }
});

test('a new empty thread remembers its verified model after detach, never across an unknown later turn', async () => {
  const tid = randomUUID(), initialModel = 'gpt-6.1-sol';
  let detached = false, head = false;
  const thread = { id: tid, cwd, projectId: null };
  const request = (raw: object) => workspaceRequest({ roomId, host: 'mini', ...raw }, roomId, async (_, use) => use({
    request: async <T>(method: string) => {
      if (method === 'thread/start' || method === 'thread/read')
        return { thread: { ...thread, model: detached ? undefined : initialModel } } as T;
      if (method === 'thread/name/set') return {} as T;
      assert.equal(method, 'thread/turns/list');
      return { data: head ? [{ id: 'new' }] : [] } as T;
    },
  }, [cwd], [{ model: initialModel, supportedReasoningEfforts: [] }]));
  const start = await request({ action: 'start', requestId: randomUUID(), projectId: null });
  assert.equal(start.status, 'verified');
  detached = true;
  const target = () => request({ action: 'target', threadId: tid });
  assert.deepEqual((await target()).sendOptions, { model: initialModel, speed: 'default', access: 'read-only' });
  head = true;
  assert.equal((await target()).sendOptions?.model, undefined);
});
