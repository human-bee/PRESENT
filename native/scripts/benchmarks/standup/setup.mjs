import { names, agenda } from './.schedule.mjs';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
for (const [s, a, k, t, more, block] of agenda) {
  if (!['voice', 'check', 'decision', 'summary'].includes(k)) continue;
  const file = '../audio/' + s;
  const text =
    k === 'check'
      ? `Yesterday, I ${t.toLowerCase()}. Next, I'll ${more.toLowerCase()}.${block ? ' Blocker: ' + block : ''}`
      : t;
  if (existsSync(file + '.wav')) continue;
  execFileSync('/usr/bin/say', [
    '-v',
    ['Samantha', 'Daniel', 'Karen', 'Moira'][a],
    '-r',
    '165',
    '-o',
    file + '.aiff',
    text,
  ]);
  execFileSync('/opt/homebrew/bin/ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    file + '.aiff',
    '-af',
    'adelay=200:all=1,apad=pad_dur=0.5',
    '-ar',
    '48000',
    '-ac',
    '1',
    '-c:a',
    'pcm_s16le',
    file + '.wav',
  ]);
}
console.log(agenda.length, agenda.filter((s) => s[2] === 'voice').length);
