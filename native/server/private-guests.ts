import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import type { RoomGrant } from '../shared/room-access';
import { AccessError } from './access/store';
import { withRoomAuthorization, type RoomAuthorization } from './access/context';
import { handleAssetRequest } from './asset-routes';
import { writeDurableFile } from './durable-file';
import { json } from './http';
import { handleMediaRequest, mediaRevocations } from './media-routes';
import { handleRoomRequest } from './room-routes';
import { getCanvasRecords } from './room-store';

const role = z.enum(['viewer', 'editor']);
const record = z.object({ id: z.uuid(), role, login: z.string().min(1).max(254).optional(), createdAt: z.number() }).strict();
type Entry = z.infer<typeof record>;
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('invite'), role }).strict(),
  z.object({ action: z.literal('revoke'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('join'), token: z.string().max(100) }).strict(),
]);
async function readCommand(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new AccessError('Send a JSON request.', 415);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    if ((size += part.length) > 1024) throw new AccessError('Invalid invitation.', 413);
    parts.push(Buffer.from(part));
  }
  try { return command.parse(JSON.parse(Buffer.concat(parts).toString())); }
  catch { throw new AccessError('Invalid invitation.', 400); }
}

function same(value: string, expected: string) {
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Only the loopback bridge signs these identities. The invitation is separate
// from both the Tailscale machine share and the owner's personal-view key.
export class PrivateGuests {
  private entries: Entry[];
  private file: string;
  private uploads = new Map<string, Set<string>>();
  private watchers = new Map<string, Set<() => void>>();
  readonly roomId: string;
  constructor(private url: URL, private key: Buffer, directory: string) {
    if (key.length < 32) throw Error('Invalid private gateway key.');
    this.roomId = url.pathname.slice(3);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.file = join(directory, this.roomId + '.json');
    this.entries = existsSync(this.file) ? z.array(record).parse(JSON.parse(readFileSync(this.file, 'utf8'))) : [];
  }
  private save(entries: Entry[]) {
    writeDurableFile(this.file, JSON.stringify(entries));
    this.entries = entries;
  }
  private sign(kind: string, value: string) {
    return createHmac('sha256', this.key).update(JSON.stringify([kind, this.roomId, value])).digest('base64url');
  }
  private identity(req: IncomingMessage) {
    const id = req.headers['x-present-visitor'], proof = req.headers['x-present-proof'];
    if (typeof id !== 'string' || typeof proof !== 'string' || !same(proof, this.sign('present-visitor-v1', id))) throw new AccessError();
    if (id === 'owner') return undefined;
    const login = Buffer.from(id, 'base64url').toString();
    if (!login || login.length > 254 || /[\s,\p{Cc}]/u.test(login)) throw new AccessError();
    return login;
  }
  private listing() {
    return this.entries.map(entry => entry.login ? entry : {
      ...entry, link: this.url.href + '#invite=' + this.sign('present-invite-v1', entry.id),
    });
  }
  private grant(entry: Entry): RoomGrant {
    // Membership is manual. Only the downstream media admission ticket is short-lived.
    return { roomId: this.roomId, userId: entry.id, role: entry.role, expiresAt: 8640000000000000 };
  }
  scope(req: IncomingMessage, roomId: string): RoomAuthorization {
    const login = this.identity(req);
    const entry = this.entries.find(item => item.login === login);
    if (!login || !entry || roomId !== this.roomId) throw new AccessError();
    return {
      roomId, userId: entry.id,
      uploadedAsset: src => this.uploads.get(entry.id)?.has(src) ?? false,
      check: (permission = 'read') => {
        if (!this.entries.includes(entry) || !(permission === 'read' || permission === 'asset:read' ||
            (entry.role === 'editor' && (permission === 'write' || permission === 'asset:write')))) throw new AccessError();
        return this.grant(entry);
      },
      watch: stop => {
        const set = this.watchers.get(entry.id) ?? new Set();
        this.watchers.set(entry.id, set);
        set.add(stop);
        return () => { set.delete(stop); if (!set.size) this.watchers.delete(entry.id); };
      },
    };
  }
  async handle(req: IncomingMessage, res: ServerResponse) {
    const login = this.identity(req), path = req.url, get = req.method === 'GET', post = req.method === 'POST';
    res.setHeader('cache-control', 'private, no-store');
    if (!login) {
      if (post && path === '/api/codex-workspace') {
        const { handleCanvasCodex } = await import('./agents/canvas-codex');
        return handleCanvasCodex(req, res, this.roomId);
      }
      if (path !== '/api/private-guests') throw new AccessError();
      if (get) return json(res, 200, { guests: this.listing() });
      if (!post) throw new AccessError();
      const input = await readCommand(req);
      if (input.action === 'invite') {
        if (this.entries.length >= 40) throw new AccessError('Revoke an old guest link before creating another.', 409);
        const entry = { id: randomUUID(), role: input.role, createdAt: Date.now() };
        this.save([entry, ...this.entries]);
        return json(res, 201, { guests: this.listing(), created: entry.id });
      }
      if (input.action !== 'revoke') throw new AccessError();
      this.save(this.entries.filter(item => item.id !== input.id));
      const watchers = this.watchers.get(input.id);
      this.watchers.delete(input.id);
      this.uploads.delete(input.id);
      for (const stop of Array.from(watchers ?? [])) { try { stop(); } catch { /* Membership already ended. */ } }
      const media = mediaRevocations.status(this.roomId).find(item => item.userId === input.id);
      return json(res, 200, { guests: this.listing(), media: media?.state });
    }
    const current = () => this.entries.find(entry => entry.login === login);
    if (get && path === '/api/profile') {
      const member = current();
      return json(res, 200, { profile: 'guest', roomId: this.roomId, grant: member && this.grant(member) });
    }
    if (post && path === '/api/private-guests/join') {
      const input = await readCommand(req);
      if (input.action !== 'join') throw new AccessError();
      // No asynchronous work between checking, consuming and persisting the link.
      const pending = this.entries.find(e => !e.login && same(input.token, this.sign('present-invite-v1', e.id)));
      if (!pending) throw new AccessError('This invitation was used or revoked. Ask the host for a new link.');
      if (current()) throw new AccessError('You already have room access. Reload to rejoin.', 409);
      const joined = { ...pending, login };
      this.save(this.entries.map(entry => entry === pending ? joined : entry));
      return json(res, 200, { grant: this.grant(joined) });
    }
    const scope = this.scope(req, this.roomId);
    if (get && path === '/api/private-guests/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write(': joined\n\n');
      const pulse = setInterval(() => res.write(': ping\n\n'), 20000);
      const unwatch = scope.watch(() => res.end('event: ended\ndata: revoked\n\n'));
      res.once('close', () => { clearInterval(pulse); unwatch(); });
      return;
    }
    if (post && path === '/api/media/token') return withRoomAuthorization(scope, () => handleMediaRequest(req, res));
    if (post && path === '/api/room/' + this.roomId + '/operation') {
      scope.check('write');
      return withRoomAuthorization(scope, () => handleRoomRequest(req, res));
    }
    if (post && path === '/api/assets') {
      scope.check('asset:write');
      return handleAssetRequest(req, res, {
        recheck: () => scope.check('asset:write'),
        uploaded: src => {
          const uploads = this.uploads.get(scope.userId) ?? new Set<string>();
          this.uploads.set(scope.userId, uploads.add(src));
        },
      });
    }
    if ((get || req.method === 'HEAD') && path && /^\/api\/assets\/[a-f0-9]{64}\.[a-z0-9]+$/.test(path)) {
      const referenced = getCanvasRecords(this.roomId).some(r => r.typeName === 'asset' && r.props.src === path);
      if (!referenced) throw new AccessError();
      return handleAssetRequest(req, res);
    }
    throw new AccessError('Guests can only use this shared canvas and its call.');
  }
}
