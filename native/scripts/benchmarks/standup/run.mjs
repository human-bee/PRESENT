/**
 * Stage an isolated production build with timing probes. No probe or test
 * endpoint is shipped in either editor. See README.md before opting in.
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  copyFileSync,
  symlinkSync,
  openSync,
  closeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';

const source = dirname(fileURLToPath(import.meta.url));
const root = resolve(source, '../../..');
const live = process.env.PRESENT_LIVE_ROOMOS === '1' && process.argv.includes('--live');
if (process.argv.includes('--live') && !live) throw Error('Set PRESENT_LIVE_ROOMOS=1 for the live run.');
if (live)
  for (const key of [
    'PRESENT_STANDUP_LINEAR_WORKSPACE',
    'OPENAI_API_KEY',
    'LIVEKIT_URL',
    'LIVEKIT_API_KEY',
    'LIVEKIT_API_SECRET',
  ]) {
    if (!process.env[key]) throw Error('Missing ' + key);
  }
process.umask(0o077);
const out = mkdtempSync(join(process.env.PRESENT_BENCH_ROOT || tmpdir(), 'present-standup-'));
const app = join(out, 'app');
for (const folder of ['app', 'report', 'room', 'audio', 'screens', 'proof']) mkdirSync(join(out, folder));
console.log('Private standup output', out);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
writeFileSync(join(out, 'proof/base'), revision);
const archive = join(out, 'source.tar');
execFileSync('git', ['archive', '-o', archive, revision], { cwd: root });
execFileSync('tar', ['-xf', archive], { cwd: app });
symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'), 'dir');
for (const name of ['measure', 'setup', 'lookup', 'schedule'])
  copyFileSync(join(source, name + '.mjs'), join(app, '.' + name + '.mjs'));
const environment = Object.fromEntries(
  [
    'HOME',
    'USER',
    'LOGNAME',
    'PATH',
    'TMPDIR',
    'LANG',
    'CODEX_HOME',
    'CODEX_CLI_PATH',
    'PLAYWRIGHT_BROWSERS_PATH',
  ].flatMap((key) => (process.env[key] ? [[key, process.env[key]]] : [])),
);
const env = {
  ...environment,
  PRESENT_PORT: '4360',
  PRESENT_HOST: '127.0.0.1',
  PRESENT_ACCESS_MODE: 'local',
  PRESENT_DATA_DIRECTORY: join(out, 'room'),
  PRESENT_ENV_FILE: join(out, 'empty.env'),
  PRESENT_VOICE_SERVICE_TIER: 'ultrafast',
};
const run = (exe, args, cwd = app, more = {}) =>
  execFileSync(exe, args, { cwd, env: { ...env, ...more }, stdio: 'inherit' });
run('python3', [join(source, 'prepare.py')]);
run('npm', ['run', 'build']);
if (!live) {
  console.log('Stopped after isolated build. No providers called.');
  process.exit(0);
}
const socket = createServer();
socket.listen(4360, '127.0.0.1');
await once(socket, 'listening');
socket.close();
const log = openSync(join(out, 'proof/server.log'), 'a');
const host = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
  cwd: app,
  env: {
    ...env,
    NODE_ENV: 'production',
    ...Object.fromEntries(
      ['OPENAI_API_KEY', 'LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET'].map((key) => [
        key,
        process.env[key],
      ]),
    ),
  },
  stdio: ['ignore', log, log],
});
closeSync(log);
try {
  for (let i = 0; i < 80; i++) {
    if (host.exitCode !== null) throw Error('The isolated server stopped.');
    if (
      await fetch('http://127.0.0.1:4360/api/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await delay(200);
  }
  run(process.execPath, ['.lookup.mjs'], app, {
    PRESENT_STANDUP_LINEAR_WORKSPACE: process.env.PRESENT_STANDUP_LINEAR_WORKSPACE,
  });
  run(process.execPath, ['.setup.mjs']);
  run(process.execPath, ['--import', 'tsx', '.measure.mjs'], app, { PRESENT_LIVE_ROOMOS: '1' });
} finally {
  if (host.exitCode === null) {
    const exit = once(host, 'exit');
    host.kill('SIGTERM');
    await exit;
  }
}
if (existsSync(join(out, 'proof/end.json'))) {
  run('python3', [join(source, 'report.py')], out);
  run('python3', [join(source, 'recording.py')], out);
}
