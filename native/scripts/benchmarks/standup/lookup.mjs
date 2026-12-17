import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
const root = 'http://127.0.0.1:4360',
  path = '../proof/meeting.json';
const roomId = existsSync(path) ? JSON.parse(readFileSync(path)).roomId : randomBytes(16).toString('hex');
const run = { roomId, query: 'canvas', calls: [] };
function save() {
  writeFileSync(path, JSON.stringify(run, null, 2), { mode: 0o600 });
}
async function request(action, method, payload = {}) {
  const t = Date.now(),
    res = await fetch(root + '/api/connections/codex-linear' + action, {
      method,
      headers: { origin: root, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId, ...payload }),
    });
  const r = await res.json();
  run.calls.push({ action, status: res.status, ms: Date.now() - t, count: r.items?.length });
  save();
  console.log(run.calls.at(-1));
  if (!res.ok) throw new Error(String(r.error).slice(0, 120));
  return r;
}
for (let i = 0; i < 30; i++) {
  try {
    if ((await fetch(root + '/api/health')).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 400));
}
const { accounts } = await request('/accounts', 'POST');
const ok = accounts.filter((x) => x.label === process.env.PRESENT_STANDUP_LINEAR_WORKSPACE);
if (ok.length !== 1) throw Error('Select one connected Linear workspace by its exact name.');
await request('', 'PUT', { accountRef: ok[0].accountRef });
for (const query of ['canvas', 'agent', 'standup', 'meeting']) {
  const r = await request('/lookup', 'POST', { query });
  if (r.items.length) {
    run.query = query;
    run.n = r.items.length;
    save();
    break;
  }
}

if (!run.n) throw Error('Linear returned no matching issues. Choose a project-specific query in the agenda.');
