import type { IncomingMessage } from 'node:http';

// Only a configured room can move from the loopback preview to its private gateway.
// Never infer a destination from forwarding headers, query parameters or room input.
export function privateRoomUrl(value?: string) {
  if (!value) return undefined;
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.ts.net') || url.username || url.password ||
      !/^\/r\/[a-f0-9]{32}$/.test(url.pathname) || url.href !== url.origin + url.pathname) {
    throw new Error('PRESENT_PRIVATE_ROOM_URL must be a private HTTPS Tailscale room URL.');
  }
  return url;
}

export function privateRoomRedirect(room: URL, request: Pick<IncomingMessage, 'headers' | 'method'>, url: URL) {
  const dest = request.headers['sec-fetch-dest'];
  const document = dest ? dest === 'document' : request.headers.accept?.includes('text/html');
  if (!document || request.method !== 'GET' || url.searchParams.get('local') === '1') return;
  if (url.pathname !== '/' && url.pathname !== room.pathname && url.pathname !== room.pathname + '/') return;
  return room.href + url.search;
}
