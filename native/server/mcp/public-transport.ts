import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { request, type RequestOptions } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { Readable, Transform } from 'node:stream';
import type { FetchLike } from '@modelcontextprotocol/client';
import { publicMcpEndpoint } from '../../shared/connections';
import { publicAddress } from '../agents/public-fetch';

const MAX_RESPONSE_BYTES = 2_000_000;
type Outbound = {
  lookup: (host: string, options: { all: true; family: 4 }) => Promise<LookupAddress[]>;
  request: (
    url: URL,
    options: RequestOptions,
    listener: (reply: IncomingMessage) => void,
  ) => ClientRequest;
};

/** Browser-configured connections only use their declared public endpoint. */
export function publicMcpFetch(endpoint: string, network: Outbound = { lookup, request }): FetchLike {
  const target = new URL(publicMcpEndpoint.parse(endpoint));
  return async (input, init) => {
    if (new URL(input).href !== target.href) throw new Error('The MCP request changed endpoints.');
    const signal = AbortSignal.any([AbortSignal.timeout(25000), ...(init?.signal ? [init.signal] : [])]);
    const addresses = await network.lookup(target.hostname, { all: true, family: 4 });
    if (!addresses.length || addresses.some((item) => !publicAddress(item.address)))
      throw new Error('The MCP endpoint must resolve to public IPv4 addresses.');
    signal.throwIfAborted();

    // Pin the connection to the checked address while preserving normal TLS verification.
    const headers = new Headers(init?.headers);
    headers.set('accept-encoding', 'identity');
    return await new Promise<Response>((resolve, reject) => {
      const outbound = network.request(
        target,
        {
          signal,
          method: init?.method ?? 'GET',
          headers: Object.fromEntries(headers),
          family: 4,
          lookup: (_host, _options, done) => done(null, addresses[0].address, 4),
        },
        (incoming) => {
          const status = incoming.statusCode ?? 502;
          const encoding = incoming.headers['content-encoding'];
          if (
            (status >= 300 && status < 400) ||
            (encoding && encoding !== 'identity') ||
            Number(incoming.headers['content-length']) > MAX_RESPONSE_BYTES
          ) {
            incoming.destroy();
            reject(
              new Error('The MCP server returned a redirect, compression, or an oversized response.'),
            );
            return;
          }
          const responseHeaders = new Headers();
          for (const [name, values] of Object.entries(incoming.headers)) {
            if (typeof values === 'string') responseHeaders.set(name, values);
            else for (const value of values ?? []) responseHeaders.append(name, value);
          }
          if (status === 204 || status === 205 || init?.method === 'HEAD') {
            incoming.resume();
            resolve(new Response(null, { status, headers: responseHeaders }));
            return;
          }
          let received = 0;
          const body = new Transform({
            transform(chunk: Buffer, _encoding, next) {
              received += chunk.length;
              if (received > MAX_RESPONSE_BYTES) {
                incoming.destroy();
                next(new Error('The MCP response is too large.'));
              } else next(null, chunk);
            },
          });
          incoming.on('error', (error) => body.destroy(error));
          body.once('close', () => incoming.destroy());
          incoming.pipe(body);
          resolve(
            new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, {
              status,
              headers: responseHeaders,
            }),
          );
        },
      );
      outbound.on('error', reject);
      if (init?.body && typeof init.body !== 'string') {
        outbound.destroy(new Error('Only JSON MCP requests are supported.'));
        return;
      }
      outbound.end(init?.body ?? undefined);
    });
  };
}
