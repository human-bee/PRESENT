import { readdirSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { inspectSession, readyFix, recordFix, sessionDirectory, storedRequest } from '../server/agents/dogfood-store';

const [operation, sessionId, requestId, threadId, ...description] = process.argv.slice(2);
if (!sessionId || !['inspect', 'watch', 'ready'].includes(operation)) {
  throw new Error('Use inspect SESSION, watch SESSION or ready SESSION REQUEST THREAD "fix summary".');
}

if (operation === 'ready') {
  const request = storedRequest(sessionId, requestId);
  if (!request || !description.length) throw new Error('Supply a submitted request ID, its exact Codex thread and the fix summary.');
  console.log(JSON.stringify(recordFix(request, threadId, description.join(' '))));
} else {
  const requests = readdirSync(sessionDirectory(sessionId)).filter(name => /^[\da-f-]{36}\.json$/i.test(name)).map(name => {
    const entry = storedRequest(sessionId, name.slice(0, -5))!;
    const { requestId, text, receipt, trace } = entry;
    return { requestId, text, receipt, trace, fix: readyFix(entry) };
  });
  console.log(JSON.stringify({ sessionId, requests }));
  let sequence = -1;
  do {
    const state = inspectSession(sessionId);
    if (state.sequence !== sequence || !state.live) console.log(JSON.stringify(state));
    if (operation === 'inspect' || !state.live) break;
    sequence = state.sequence ?? 0;
    await delay(500);
  } while (true);
}
