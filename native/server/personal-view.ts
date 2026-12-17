import { createHash, randomInt } from 'node:crypto';
import { z } from 'zod';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { personalViewSchema, viewRequest, type ViewReply, type ViewRequest } from '../shared/personal-view';
import { dataPath } from './data-path';
import { readPrivate, roomRecords, type Address } from './room-records';
import { json } from './http';
import { RoomError } from './room-store';

// Codes are a fallback for browsers without a verified device identity.
// An account capability can never be exported through a manual code.
const offers = new Map<string, { key: string; hash: string; expires: number; attempts: number }>();
const listeners = new Map<string, { id: string; expires: number; handoff: boolean }>();
const digest = (room: string, key: string) => createHash('sha256').update(room + ':' + key).digest('hex');

const savedView = z.object({ revision: z.number().int().nonnegative(), view: personalViewSchema });

export async function personalView(room: string, input: ViewRequest, now = Date.now(), capability?: string): Promise<ViewReply> {
  for (const [id, offer] of offers) if (offer.expires <= now) offers.delete(id);
  for (const [id, lease] of listeners) if (lease.expires <= now) listeners.delete(id);
  if (input.action === 'join') {
    const offer = offers.get(room);
    if (!offer || offer.attempts-- <= 0 || digest(room, input.code) !== offer.hash) {
      throw new RoomError('That code is invalid or expired. Generate a new code on your other device.', 403);
    }
    offers.delete(room);
    return { ...await personalView(room, { action: 'load', key: offer.key }, now), key: offer.key };
  }
  // The gateway supplies a secret derived separately for this room and login.
  // A client-supplied account label, public namespace or username cannot open it.
  const account = input.key === 'account';
  if (account && (!capability || !/^[0-9a-f]{64}$/.test(capability))) {
    throw new RoomError('Open the private Tailscale room to use your account.', 403);
  }
  const id = digest(room, account ? 'account:' + capability : input.key);
  const address: Address = { room, owner: id, kind: 'view', id: 'layout' };
  const file = dataPath('personal-views', id + '.json');
  const initialize = input.action === 'offer' || input.action === 'enable';
  // Linked listening is independent of layout consent and creates no view file.
  // Microphone leases are transient. No database work on account heartbeats.
  const stored = account && 'listener' in input ? undefined : await readPrivate(address, raw => savedView.parse(raw), file);
  if (!initialize && !(account && 'listener' in input) && !stored) {
    throw new RoomError('This device link is unavailable. Link again.', 404);
  }
  if ('listener' in input) {
    const current = listeners.get(id);
    if (input.action === 'release') {
      if (current?.id === input.listener) listeners.delete(id);
      return { listener: 'released' };
    }
    if (input.action === 'watch') {
      if (!current || current.id !== input.listener || current.handoff) return { listener: 'stop' };
      current.expires = now + 95000;
    } else if (current && current.id !== input.listener) {
      current.handoff = true;
      return { listener: 'waiting' };
    } else listeners.set(id, { id: input.listener, expires: now + 95000, handoff: false });
    return { listener: 'granted' };
  }
  const saved = stored?.value;
  const revision = saved?.revision ?? 0;
  const view = personalViewSchema.parse(saved?.view ?? (initialize ? input.view : undefined));
  if (input.action === 'load') return { view, revision };
  if (initialize) {
    if (!saved && !await roomRecords().put(address, null, { revision, view })) {
      return personalView(room, input, now, capability);
    }
    if (input.action === 'enable') return { revision, view };
    const code = randomInt(10000000, 100000000).toString();
    offers.set(room, { key: input.key, hash: digest(room, code), expires: now + 300000, attempts: 8 });
    return { code, revision, view };
  }
  // A device saving its camera must never replace pins changed on a peer.
  if (input.layout && input.revision !== revision) return { view, revision, conflict: true };
  const next = { revision: revision + (input.layout ? 1 : 0),
    view: { layout: input.layout ?? view.layout, camera: input.camera ?? view.camera } };
  if (!stored || !await roomRecords().put(address, stored.version, next)) {
    const latest = await roomRecords().get(address);
    return { ...savedView.parse(latest?.value), conflict: true };
  }
  return next;
}

export async function handlePersonalView(req: IncomingMessage, res: ServerResponse, room: string) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32000) throw new RoomError('View settings too large.', 413);
    parts.push(chunk);
  }
  let input: unknown;
  try { input = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new RoomError('Invalid view request.'); }
  const parsed = viewRequest.safeParse(input);
  if (!parsed.success) throw new RoomError('Invalid personal view settings.');
  res.setHeader('Cache-Control', 'no-store');
  const capability = req.headers['x-present-view-capability'];
  json(res, 200, await personalView(room, parsed.data, Date.now(), typeof capability === 'string' ? capability : undefined));
}
