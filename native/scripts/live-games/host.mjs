import { channel } from 'node:diagnostics_channel';

import { readFileSync, existsSync, appendFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const base = fileURLToPath(new URL('.', import.meta.url));
const branch = process.argv[2];
if (branch !== 'room') throw Error('Unknown branch');
const dir = join(base, 'data', branch);
mkdirSync(dir, { recursive: true });
if (process.env.PRESENT_LIVE_ROOMOS !== '1') throw Error('Live test only by opt-in');
Object.assign(process.env, {
  PRESENT_ACCESS_MODE: 'local',
  PRESENT_HOST: '127.0.0.1',
  PRESENT_LISTEN_AND_BUILD: '1',
  PRESENT_ENV_FILE: join(base, 'empty.env'),
  PRESENT_DATA_DIRECTORY: dir,
  PRESENT_VOICE_SERVICE_TIER: 'ultrafast',
  PRESENT_DEBATE_MODEL: 'gpt-6.2-sol',
  NODE_ENV: 'production',
});
const key = process.env.OPENAI_API_KEY;
if (!key) throw Error('Missing key');
process.env.PRESENT_GAME_ART = '1';
process.env.PRESENT_PORT = '4395';
const real = globalThis.fetch;
const log = (x) => appendFileSync(join(dir, 'provider.jsonl'), JSON.stringify(x) + '\n');
channel('present.assembly').subscribe((x) =>
  appendFileSync(join(dir, 'events.jsonl'), JSON.stringify(x) + '\n'),
);
channel('present.gameart').subscribe((x) => appendFileSync(join(dir, 'art.jsonl'), JSON.stringify(x) + '\n'));
const budget = join(dir, 'budget.json');
globalThis.fetch = async (input, init) => {
  const link = String(input?.url || input);
  if (!link.startsWith('https://api.openai.com/')) return real(input, init);
  const path = new URL(link).pathname;
  const limits = { '/v1/live/sessions': 5, '/v1/responses': 72, '/v1/images/generations': 5 };
  const counts = existsSync(budget) ? JSON.parse(readFileSync(budget)) : {};
  if (!limits[path] || (counts[path] || 0) >= limits[path]) throw Error('Outside test budget');
  counts[path] = (counts[path] || 0) + 1;
  writeFileSync(budget + '.next', JSON.stringify(counts));
  renameSync(budget + '.next', budget);
  const b = JSON.parse(init.body),
    s = b.session,
    d = s?.delegation?.responses;
  const rec = {
    room: readFileSync(join(base, 'data/current'), 'utf8').trim(),
    path,
    n: counts[path],
    start: Date.now(),
    model: s?.model || b.model,
    tool: d?.model,
    tier: d?.service_tier || b.service_tier,
    format: b.text?.format?.name,
    search: !!b.tools?.some((z) => z.type === 'web_search'),
  };
  if (s) {
    rec.startup = {
      sessionInput: s.input ?? [],
      instructions: s.instructions,
      toolCount: d?.tools?.length ?? 0,
    };
  }
  if (rec.format === 'assembly') {
    const q = JSON.parse(b.input);
    rec.inputs = { previous: q.previous.length, shapes: q.current.length, heard: q.heard };
    rec.guidance = b.instructions;
  }
  let res;
  try {
    res = await real(input, init);
  } catch (error) {
    log({ ...rec, end: Date.now(), error: 'transport' });
    throw error;
  }
  rec.end = Date.now();
  rec.status = res.status;
  if (path === '/v1/responses') {
    const response = await res
      .clone()
      .json()
      .catch(() => ({}));
    rec.usage = response.usage;
    rec.state = response.status;
    rec.operations = response.output
      ?.filter((o) => o.type === 'web_search_call')
      .map((o) => ({
        kind: o.action?.type,
        query: o.action?.query,
        queries: o.action?.queries,
        status: o.status,
      }));
    if (rec.search)
      rec.annotations = response.output?.flatMap(
        (o) => o.content?.flatMap((p) => p.annotations?.map((s) => s.url) || []) || [],
      );
    if (!res.ok) rec.error = response.error?.code;
  }
  if (!res.ok)
    rec.error =
      (
        await res
          .clone()
          .json()
          .catch(() => ({}))
      )?.error?.code || res.status;
  log(rec);
  return res;
};
await import(pathToFileURL(join(process.cwd(), 'server/index.ts')).href);
