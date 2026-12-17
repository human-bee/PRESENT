import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import { installSyntheticMicrophone } from './context-audio-fixture.mjs';

if (process.env.PRESENT_LIVE_ROOMOS !== '1') throw new Error('Explicit live voice opt-in required.');
const baseURL = process.env.PRESENT_E2E_URL;
const output = process.env.PRESENT_BENCH_OUT;
const light = process.env.PRESENT_BENCH_LIGHT === '1';
const caseFilter = process.env.PRESENT_BENCH_CASE;
const withholdLastDrawingDelegation = process.env.PRESENT_BENCH_WITHHOLD_LITERAL === '1';
const fixtures = process.env.PRESENT_BENCH_FIXTURES;
if (!fixtures) throw new Error('The fixed voice fixture directory is required.');
const labels = ['Avery', 'Morgan'];
const scenarios = [
  { id: 'standup', title: 'Standup', steps: [
    ['PRESENT, add a sticky note that says Release shipped.', { text: 'Release shipped', type: 'note' }],
    ['PRESENT, start a two minute timer titled Team pulse.', { text: 'Team pulse' }],
    ['PRESENT, add a task board titled Follow-up board.', { text: 'Follow-up board' }],
    ['PRESENT, add a shared document titled Standup agenda.', { text: 'Standup agenda' }],
    ['PRESENT, add the built-in room poll and title it Readiness check.', { text: 'Readiness check' }],
  ] },
  { id: 'debate', title: 'Debate', steps: [
    ['PRESENT, add the built-in debate desk and title it Corridor scorecard.', { text: 'Corridor scorecard' }],
    ['The north corridor bus pilot reduced commute time by about ten minutes.', { claim: 'ten minutes|10 minutes', focus: 'open' }],
    ['The bus pilot survey included weekday riders only.', { claim: 'weekday' }],
    ['Correction, I meant the north corridor pilot cut travel time by six minutes rather than ten.', { claim: 'six minutes|6 minutes' }],
    ['PRESENT, add a sticky note that says Evidence still pending.', { text: 'Evidence still pending', type: 'note', focus: 'close' }],
  ] },
  { id: 'drawing', title: null, steps: [
    ['PRESENT, add a sticky note that says Shared sketch. Keep the strokes as they are.', { text: 'Shared sketch', type: 'note' }],
    ['PRESENT, write a native text label that says Team handoff.', { text: 'Team handoff', type: 'text' }],
    ['PRESENT, add a small yellow circle as a native canvas shape near the middle.', { type: 'geo' }],
    ['PRESENT, create a native arrow that points to the right beside our drawing.', { type: 'arrow' }],
    ['PRESENT, add a sticky note that says Review this sketch.', { text: 'Review this sketch', type: 'note' }],
  ] },
];

function installObservers() {
  const clock = () => performance.timeOrigin + performance.now();
  const events = [];
  const log = (kind, fields = {}) => events.push({ kind, at: clock(), ...fields });
  const openChannel = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function(label, options) {
    const channel = openChannel.call(this, label, options);
    if (label === 'oai-events') channel.addEventListener('message', message => {
      try {
        const msg = JSON.parse(message.data);
        const part = msg.event ?? msg;
        const withheld = Boolean(window.__voiceBench?.withholdDelegation && (msg.type === 'response.event' || msg.type === 'session.delegation.created'));
        log('rtc', {
          type: msg.type, inner: msg.event?.type, delegation: msg.delegation_id,
          response: part.response?.id ?? part.response_id, call: part.item?.call_id,
          tool: part.item?.name, role: msg.type === 'session.input_transcript.delta' ? 'user' : undefined,
          ...(msg.type === 'error' ? {errorCode: msg.error?.code, errorMessage: String(msg.error?.message ?? '').replace(/sk-[A-Za-z0-9_-]{8,}/g,'[redacted]').slice(0,360)} : {}),
          ...(msg.type === 'session.started' ? {voiceModel:msg.session?.model,backendModel:msg.session?.delegation?.responses?.model} : {}),
          ...(part.response?.model ? {confirmedModel:part.response.model,confirmedTier:part.response.service_tier} : {}),
          ...(withheld ? { withheldFromApp: true } : {}),
        });
        if (withheld) message.stopImmediatePropagation();
      } catch { /* Ignore non-JSON RTC messages. */ }
    });
    return channel;
  };
  navigator.mediaDevices.enumerateDevices = async () => [{
    kind: 'audioinput', deviceId: 'present-voice-test', groupId: 'fixture', label: 'PRESENT benchmark microphone',
  }];
  const fetchPage = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, location.href).pathname;
    if (!path.startsWith('/api/voice/') || path.endsWith('heartbeat')) return fetchPage(input, init);
    let body;
    try { body = typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : undefined; } catch {}
    const fields = { path, tool: body?.name, call: body?.callId, role: body?.arguments?.role,
      ...(String(body?.callId ?? '').startsWith('literal_') ? { literalFallback: true } : {}),
      transcript: path.endsWith('transcript') ? body?.arguments?.text : undefined };
    log('app-request', fields);
    try {
      const response = await fetchPage(input, init);
      log('app-response', { ...fields, http: response.status });
      return response;
    } catch (error) {
      log('app-error', { ...fields, error: error.name });
      throw error;
    }
  };
  const editor = () => window.__presentEditor;
  const shapes = () => editor()?.getCurrentPageShapes() ?? [];
  const inViewport = element => {
    const r = element?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 &&
      r.left < innerWidth && r.top < innerHeight && getComputedStyle(element).visibility !== 'hidden';
  };
  const awaitAction = (target, timeout) => {
    const start = clock();
    const before = new Set(shapes().map(shape => shape.id));
    const priorClaims = new Set([...document.querySelectorAll('.activity-focus .claim-card')].map(e => e.textContent));
    const result = { recordAt: null, visibleAt: null, shapeId: null };
    const pattern = target.claim ? new RegExp(target.claim, 'i') : null;
    return new Promise(resolve => {
      function observe() {
        if (pattern) {
          const claim = [...document.querySelectorAll('.activity-focus .claim-card')].find(element =>
            !priorClaims.has(element.textContent) && pattern.test(element.textContent));
          if (claim) {
            result.recordAt ??= clock();
            if (inViewport(claim)) result.visibleAt = clock();
          }
        } else {
          const shape = shapes().find(s => !before.has(s.id) && (!target.type || target.type === s.type) &&
            (!target.text || JSON.stringify(s.props).toLowerCase().includes(target.text.toLowerCase())));
          if (shape) {
            result.shapeId = shape.id;
            result.recordAt ??= clock();
            const node = document.querySelector(`[data-shape-id="${CSS.escape(shape.id)}"]`)
              ?? document.getElementById(shape.id);
            if (inViewport(node)) result.visibleAt = clock();
          }
        }
        if (result.visibleAt || (result.recordAt && clock()-result.recordAt>=900) || clock()-start>=timeout) resolve(result);
        else setTimeout(observe, 40);
      }
      observe();
    });
  };
  window.__voiceBench = { events, clock, awaitAction, shapes };
}

async function startVoice(page) {
  const btn = page.getByRole('button', { name: 'Start listening', exact: true });
  await btn.click({ button: 'right' });
  await page.getByRole('button', { name: 'Microphone device', exact: true }).click();
  await page.getByRole('button', { name: 'PRESENT benchmark microphone' }).click();
  const started = await page.evaluate(() => window.__voiceBench.clock());
  const request = page.waitForResponse(r => new URL(r.url()).pathname === '/api/voice/session'
    && r.request().method() === 'POST', { timeout: 15000 });
  await btn.click();
  const reply = await request;
  if (!reply.ok()) throw new Error(`PRESENT voice session HTTP ${reply.status()}`);
  await expect(page.getByRole('button', { name: 'Show voice transcript' })).toContainText(/Following your voice|Listening/i, { timeout: 14000 });
  await page.waitForTimeout(500);
  const startup = await page.evaluate(() => window.__voiceBench.events.filter(event => event.kind === 'rtc' && (event.type === 'error' || event.type === 'session.started')));
  const failure = startup.find(event => event.type === 'error' && event.errorCode === 'responses_validation_failed');
  if (failure) throw new Error(failure.errorCode + ': ' + failure.errorMessage);
  const ready = await page.evaluate(() => window.__voiceBench.clock());
  const close = page.getByRole('button', { name: 'Close transcript' });
  if (await close.isVisible()) await close.click({timeout:1100}).catch(()=>{});
  return { http: reply.status(), readyMs: Math.round(ready-started), startup };
}

async function draw(page, points) {
  const canvas = page.locator('.tl-canvas').first();
  const box = await canvas.boundingBox();
  await canvas.click({ position: { x: 240, y: 240 } });
  await page.keyboard.press('d');
  await page.mouse.move(box.x+points[0][0],box.y+points[0][1]);
  await page.mouse.down();
  for (const [x,y] of points.slice(1)) await page.mouse.move(box.x+x,box.y+y,{steps:3});
  await page.mouse.up();
  await page.keyboard.press('v');
}

const relative = (when, end) => Number.isFinite(when)&&Number.isFinite(end) ? Math.round(when-end) : null;
async function measure(speaker, peer, audio, target) {
  const mark = await speaker.evaluate(() => window.__voiceBench.events.length);
  const peerAction = peer.evaluate(goal => window.__voiceBench.awaitAction(goal, 18000), target);
  const actorAction = speaker.evaluate(goal => window.__voiceBench.awaitAction(goal, 18000), target);
  const timing = await speaker.evaluate(data => window.__contextAudio.play(data), audio);
  const [actor, listener] = await Promise.all([actorAction, peerAction]);
  await speaker.waitForTimeout(650);
  const events = await speaker.evaluate(mark => window.__voiceBench.events.slice(mark), mark);
  const user = events.filter(e=>e.kind==='rtc'&&e.type==='session.input_transcript.delta');
  const transcript = events.filter(e=>e.kind==='app-response'&&e.path==='/api/voice/transcript'&&e.http===200&&e.role==='user');
  const response = events.find(e=>e.kind==='rtc'&&(e.inner==='response.created'||e.inner==='response.in_progress'));
  const delegated = events.filter(e=>e.kind==='rtc'&&e.inner==='response.output_item.done'&&e.tool);
  const end = timing.lastAudible;
  return {
    timing, actor, peer:listener, events, transcript:transcript.map(e=>e.transcript).filter(Boolean),
    acceptance: Boolean(actor.recordAt && listener.recordAt),
    latencyMs: {
      firstCaption:relative(user[0]?.at,end), latestCaption:relative(user.at(-1)?.at,end),
      transcriptSaved:relative(transcript.at(-1)?.at,end), orchestrationResponse:relative(response?.at,end),
      delegatedTool:relative(delegated[0]?.at,end), localNative:relative(actor.recordAt,end),
      peerNative:relative(listener.recordAt,end), peerVisible:relative(listener.visibleAt,end),
    },
    tools:events.filter(e=>e.kind==='app-request'&&e.path==='/api/voice/tool').map(e=>{
      const ack=events.find(f=>f.kind==='app-response'&&f.path===e.path&&f.call===e.call&&f.at>=e.at);
      return {name:e.tool, dispatchedMs:relative(e.at,end), roundTripMs:relative(ack?.at,e.at), http:ack?.http??null};
    }),
  };
}

await mkdir(fixtures, { recursive:true });
await mkdir(output, { recursive:true });
const proof = { status:'partial', recordingBoundary:'One synthetic speaker and an independent observer, real provider and canvas. Relative timings use last audible sample on the same host.',
  browserMode:light ? 'Playwright headless Chromium with a single peer recording' : 'Headless Chrome with both browser recordings',
  cases:[] };
const save = () => writeFile(join(output,'journeys.json'),JSON.stringify(proof,null,2));
await save();
const browser = await chromium.launch({ ...(light ? {} : {channel:'chrome'}),headless:true,
  args:['--mute-audio','--autoplay-policy=no-user-gesture-required','--disable-background-timer-throttling','--disable-renderer-backgrounding',
    ...(light ? ['--disable-gpu','--renderer-process-limit=2'] : [])] });
try {
  for (const scenario of scenarios) {
    if (caseFilter && scenario.id !== caseFilter) continue;
    if (proof.cases.some(prior => prior.listeners.Avery?.error)) break;
    const roomId = randomBytes(16).toString('hex'), dir = join(output,scenario.id);
    await mkdir(dir,{recursive:true});
    const run = {id:scenario.id,roomId,steps:[],listeners:{},status:'partial'};
    proof.cases.push(run);
    const contexts = [], pages = [];
    const focus = async open => {
      for (const page of pages) {
        const button = page.getByRole('button',{name:open ? `Open ${scenario.title}` : 'Back to canvas ↙',exact:true});
        if (await button.isVisible()) await button.click();
      }
    };
    try {
      for (const name of labels) {
        const recording = !light || name === 'Morgan'
          ? {recordVideo:{dir:join(dir,name),size:{width:1280,height:800}}} : {};
        const c=await browser.newContext({baseURL,viewport:{width:1280,height:800},
          ...recording});
        contexts.push(c);
        await c.addInitScript(name=>localStorage.setItem('present:name',name),name);
        await c.addInitScript(installSyntheticMicrophone);
        await c.addInitScript(installObservers);
        pages.push(await c.newPage());
      }
      await Promise.all(pages.map(p=>p.goto(`/r/${roomId}`)));
      await Promise.all(pages.map(p=>expect(p.locator('.room-status')).toHaveText('here, together',{timeout:12000})));
      await Promise.all(pages.map(p=>p.waitForFunction(()=>Boolean(window.__presentEditor))));
      if(scenario.title){
        await pages[0].getByRole('button',{name:'◈ Activities',exact:true}).click();
        await pages[0].locator('.activity-template-grid button').filter({has:pages[0].getByText(scenario.title,{exact:true})}).click();
        await focus(false);
      } else {
        const strokes = [
          [[406,403],[418,451],[444,469],[485,463],[506,433],[500,391],[480,415],[476,344],[462,344],[459,409],[444,337],[430,345],[434,407],[414,366],[401,375],[406,403]],
          [[431,472],[431,514],[500,516],[500,465],[431,472]],
          [[430,436],[455,416],[474,434]],
          [[543,347],[553,370],[580,370],[559,388],[565,413],[543,400],[522,413],[527,388],[506,371],[533,369],[543,347]],
        ];
        for(const [i,points] of strokes.entries())await draw(pages[i%2],points);
        await expect.poll(()=>pages[1].evaluate(()=>window.__voiceBench.shapes().filter(s=>s.type==='draw').length)).toBe(4);
        run.initialHumanStrokes=4;
      }
      for(const [i,page] of pages.entries()){
        try { run.listeners[labels[i]]=await startVoice(page); }
        catch(error){ run.listeners[labels[i]]={error:error.message.split('\n')[0]}; }
      }
      for (const [i,[line,goal]] of scenario.steps.entries()) {
        if(goal.focus) await focus(goal.focus==='open');
        const preferred=0;
        const participant=run.listeners[labels[preferred]]?.http===200 ? preferred
          : run.listeners[labels[1-preferred]]?.http===200 ? 1-preferred : null;
        if(participant===null){run.steps.push({prompt:line,blocked:'No voice listener'});continue;}
        const name=`${scenario.id}-${i+1}`, file=join(fixtures,name+'.wav');
        const audio=(await readFile(file)).toString('base64');
        const withhold = withholdLastDrawingDelegation && scenario.id === 'drawing' && i === scenario.steps.length - 1;
        if (withhold) await pages[participant].evaluate(() => { window.__voiceBench.withholdDelegation = true; });
        try {
          const result=await measure(pages[participant],pages[1-participant],audio,goal);
          run.steps.push({prompt:line,preferred:labels[preferred],speaker:labels[participant],
            wavSha256:createHash('sha256').update(Buffer.from(audio,'base64')).digest('hex'),...(withhold ? {delegationWithheldForTest: true} : {}),...result});
          console.log(JSON.stringify({scenario:scenario.id,turn:i+1,speaker:labels[participant],visibleMs:result.latencyMs.peerVisible,action:result.acceptance}));
        } catch(error) {run.steps.push({prompt:line,speaker:labels[participant],error:error.message});}
        await save();
      }
      if (scenario.id === 'debate') {
        await focus(true);
        const scores=pages.map(page => page.locator('.activity-focus').getByRole('spinbutton',{name:'For manual score'}));
        await expect(scores[0]).toBeVisible({timeout:6500});
        await scores[0].fill('82');
        await scores[0].press('Tab');
        await expect(scores[1]).toHaveValue('82',{timeout:6500});
        const download = pages[1].waitForEvent('download',{timeout:6500});
        await pages[1].locator('.activity-focus').getByRole('button',{name:'Export scorecard'}).click();
        const file=await download;
        const report=JSON.parse(await readFile(await file.path(),'utf8'));
        if (!report.scores.some(side=>side.manualScore===82) || !report.claims.length) throw new Error('Scorecard export lacked the peer score or live claims.');
        await file.saveAs(join(dir,'scorecard.json'));
        run.scorecard={peerScore:82,claims:report.claims.length,verifiedExport:true};
        await pages[1].screenshot({path:join(dir,'scorecard.png')});
        await focus(false);
        await pages[1].getByRole('button',{name:'Fit everything',exact:true}).click().catch(()=>{});
        const linked=pages[1].getByRole('region',{name:'Evidence desk',exact:true});
        run.scorecard.linkedEvidence=await linked.count();
      }
      run.viewport = await pages[1].evaluate(() => {
        const editor=window.__presentEditor;
        return editor.getCurrentPageShapes().map(shape => { const b=editor.getShapePageBounds(shape); return {id:shape.id,type:shape.type,bounds:b && {x:b.x,y:b.y,w:b.w,h:b.h}}; });
      });
      for (const [i,p] of pages.entries()) {
        await p.screenshot({path:join(dir,labels[i]+'.png')});
        const stop=p.getByRole('button',{name:'Stop listening',exact:true});
        if(await stop.isVisible()) await stop.click();
      }
      const before=await pages[1].evaluate(()=>window.__voiceBench.shapes().map(s=>s.id).sort());
      await pages[1].reload();
      await expect.poll(()=>pages[1].evaluate(()=>window.__voiceBench.shapes().map(s=>s.id).sort()),{timeout:6500}).toEqual(before);
      run.reload=true;
      if (run.scorecard) {
        await focus(true);
        await expect(pages[1].locator('.activity-focus').getByRole('spinbutton',{name:'For manual score'})).toHaveValue('82',{timeout:6500});
        run.scorecard.retainedAfterReload=true;
      }
      if(scenario.id==='drawing')run.humanStrokesRetained=await pages[1].evaluate(()=>window.__voiceBench.shapes().filter(s=>s.type==='draw').length);
      run.status=run.steps.every(s=>s.acceptance && s.latencyMs?.peerVisible!==null) ? 'passed' : 'partial';
    } catch(error){run.error=error.message;}
    finally{
      for (const [i,p] of pages.entries()) if(!p.isClosed()) await p.screenshot({path:join(dir,`final-${labels[i]}.png`)}).catch(()=>{});
      await save();
      await Promise.all(contexts.map(c=>c.close().catch(()=>{})));
    }
  }
} finally {
  await browser.close();
  proof.status=proof.cases.every(c=>c.status==='passed') ? 'passed' : 'partial';
  await save();
}
