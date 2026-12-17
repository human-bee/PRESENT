import { z } from 'zod';
import { roomCloudTransport } from './room-cloud';
import type { Address, RoomRecords } from './room-records';

// Only the Node server holds the service key. Enabling room library saves
// alone must never upload owner-only records.
export function supabaseRecords(env: NodeJS.ProcessEnv, http: typeof fetch = fetch): RoomRecords {
  const transport = roomCloudTransport(env, http);
  if (!transport) throw Error('Missing server credentials for Supabase room records.');
  const { send, library } = transport;
  const call = async (operation: 'get' | 'put' | 'sweep', key?: Address, fields?: object) => {
    const response = await send('/rest/v1/rpc/present_room_record', AbortSignal.timeout(5000), {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation, library, address: key ?? {}, ...fields }),
    });
    if (!response.ok) throw Error('The private room record service could not complete the operation.');
    return response.json();
  };
  return {
    async get(key) {
      const result = await call('get', key);
      if (result === null) return;
      return z.object({ version: z.number().int().nonnegative(), value: z.unknown() }).parse(result);
    },
    async put(key, expected, value, lifetimeMs) {
      return z.boolean().parse(await call('put', key, { expected, payload: value, lifetime_ms: lifetimeMs ?? null }));
    },
    async sweep() { await call('sweep'); },
  };
}
