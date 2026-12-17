import {
  MAX_CAPTION_FILE_BYTES,
  parseTimedCaptions,
  type VideoTranscript,
} from '../shared/video-transcript';
import { readVideoReference } from '../shared/video-reference';

const youtube = 'https://www.youtube.com';
let activeRequests = 0;

async function boundedText(response: Response, maxBytes: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Captions could not be retrieved.');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error('The captions response was too large.');
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function playerResponse(html: string) {
  const assignment = /(?:var\s+)?ytInitialPlayerResponse\s*=\s*\{/.exec(html);
  if (!assignment) return null;
  const start = assignment.index + assignment[0].length - 1;
  let depth = 0,
    quoted = false,
    escaped = false;
  for (let i = start; i < html.length; i++) {
    const character = html[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
    } else if (character === '"') quoted = true;
    else if (character === '{') depth++;
    else if (character === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1));
  }
  return null;
}

function safeCaptionURL(value: unknown, videoId: string) {
  if (typeof value !== 'string' || value.length > 3000) return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== youtube ||
      url.pathname !== '/api/timedtext' ||
      url.searchParams.get('v') !== videoId ||
      url.username ||
      url.password ||
      url.hash
    )
      return null;
    url.searchParams.set('fmt', 'vtt');
    return url;
  } catch {
    return null;
  }
}

export async function loadPublicCaptions(
  videoId: string,
  signal: AbortSignal,
  fetcher = fetch,
): Promise<VideoTranscript> {
  if (!readVideoReference({ capability: 'youtube', videoId })) throw new Error('Invalid YouTube ID.');
  if (activeRequests >= 3) throw new Error('Caption requests are busy.');
  activeRequests++;
  try {
    const options = {
      signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
      redirect: 'error' as const,
    };
    const watch = new URL('/watch', youtube);
    watch.searchParams.set('v', videoId);
    const page = await boundedText(await fetcher(watch, options), 4_000_000);
    const tracks: unknown =
      playerResponse(page)?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    if (!Array.isArray(tracks)) return { cues: [], truncated: false };
    const candidates = tracks
      .slice(0, 30)
      .map((track) => ({ url: safeCaptionURL(track?.baseUrl, videoId), language: track?.languageCode }))
      .filter((candidate) => candidate.url);
    const track =
      candidates.find(
        (candidate) => typeof candidate.language === 'string' && /^en(?:-|$)/i.test(candidate.language),
      ) ?? candidates[0];
    if (!track?.url) return { cues: [], truncated: false };
    return parseTimedCaptions(
      await boundedText(await fetcher(track.url, options), MAX_CAPTION_FILE_BYTES),
    );
  } finally {
    activeRequests--;
  }
}
