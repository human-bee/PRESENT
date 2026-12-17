import { MAX_VIDEO_START_SECONDS } from './video-reference';

export const MAX_CAPTION_FILE_BYTES = 256_000;
const MAX_CAPTION_CUES = 600;
export type CaptionCue = { start: number; text: string };
export type VideoTranscript = { cues: CaptionCue[]; truncated: boolean };

function timestamp(value: string) {
  const match = /^(?:(\d{1,3}):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/.exec(value);
  if (!match) return null;
  const seconds =
    Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000;
  return seconds <= MAX_VIDEO_START_SECONDS ? seconds : null;
}

const entities: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
  nbsp: ' ',
};

export function parseTimedCaptions(raw: string): VideoTranscript {
  if (new TextEncoder().encode(raw).byteLength > MAX_CAPTION_FILE_BYTES)
    throw new Error('The captions file is too large.');
  const blocks = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/);
  const cues: CaptionCue[] = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim());
    if (/^(NOTE|STYLE|REGION|WEBVTT)(?:\s|$)/.test(lines[0])) continue;
    const index = lines.findIndex((line) => line.includes('-->'));
    if (index === -1 || index > 1) continue;
    const [startRaw, endRaw] = lines[index].split(/\s+-->\s+/, 2);
    const start = timestamp(startRaw),
      end = timestamp(endRaw?.split(/\s+/)[0] ?? '');
    if (start === null || end === null || end <= start) continue;
    const text = lines
      .slice(index + 1)
      .join(' ')
      .replace(/<[^>]*>/g, '')
      .replace(/&([a-z]+|#39);/gi, (original, name: string) => {
        const key = name.toLowerCase();
        return Object.hasOwn(entities, key) ? entities[key] : original;
      })
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 800);
    if (text && !cues.slice(-2).some((cue) => cue.text === text && Math.abs(cue.start - start) < 0.25)) {
      cues.push({ start, text });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  return { cues: cues.slice(0, MAX_CAPTION_CUES), truncated: cues.length > MAX_CAPTION_CUES };
}

export function formatCaptionTime(seconds: number) {
  const s = Math.floor(seconds);
  const hours = Math.floor(s / 3600);
  const minutes = Math.floor(s / 60) % 60;
  return [hours || undefined, String(minutes).padStart(2, '0'), String(s % 60).padStart(2, '0')]
    .filter((part) => part !== undefined)
    .join(':');
}
