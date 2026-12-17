import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import {
  linearConnectionInput,
  mcpConnectionInput,
  mcpConnectionSave,
  type ConnectionSettings,
  type DiscoveredMcpTool,
  type McpConnectionInput,
} from '../../shared/connections';
import { mcpAppSchema } from '../../shared/mcp-app';
import { codexLinearConnectionSchema } from '../../shared/codex-linear';
import { codexLinear, linearConnectionForRoom } from './codex-linear';
import { codexApps } from './codex-apps';
import { AgentError } from '../agents/contract';
import { json } from '../http';
import { checkLinearKey } from '../activities/linear';
import { toolResource, withMcpClient } from '../mcp/client';
import { localMcpProfile, readMcpProfiles, summarizeMcpProfiles } from '../mcp/profiles';
import { linearConnectionSource, readConnections, updateConnections } from './store';

const profileId = (endpoint: string) =>
  `mcp-${createHash('sha256').update(endpoint).digest('hex').slice(0, 24)}`;

function status(): ConnectionSettings {
  const local = readConnections().mcp;
  const server = summarizeMcpProfiles(readMcpProfiles());
  const ids = new Set(server.map((profile) => profile.id));
  return {
    linear: linearConnectionSource(),
    mcp: [
      ...server.map((profile) => ({ ...profile, source: 'server' as const })),
      ...summarizeMcpProfiles(local.filter((profile) => !ids.has(profile.id)).map(localMcpProfile)).map(
        (profile) => ({ ...profile, source: 'settings' as const }),
      ),
    ],
  };
}

async function readBody(req: IncomingMessage) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new AgentError('Use JSON for connection settings.', 415);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    const bytes = Buffer.from(part);
    size += bytes.length;
    if (size > 16000) throw new AgentError('The connection request is too large.', 413);
    parts.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new AgentError('Invalid connection request.', 400);
  }
}

async function discover(input: McpConnectionInput): Promise<DiscoveredMcpTool[]> {
  const profile = localMcpProfile({ ...input, id: profileId(input.endpoint), tools: [], appTools: [] });
  return withMcpClient(profile, async (_client, tools) =>
    tools
      .filter((tool) => mcpAppSchema.shape.toolName.safeParse(tool.name).success)
      .map((tool) => {
        let hasView = false;
        try {
          hasView = mcpAppSchema.shape.resourceUri.safeParse(toolResource(tool)).success;
        } catch {
          /* Companion tools may have no view. */
        }
        return { name: tool.name, title: tool.title?.slice(0, 100), hasView };
      })
      .sort((left, right) => Number(right.hasView) - Number(left.hasView))
      .slice(0, 100),
  );
}

/** The invite profile never mounts this route. Local writes require the editor origin. */
export function createConnectionHandler(origin: string, services: {
  discover: typeof discover;
  checkLinearKey: typeof checkLinearKey;
  codex?: typeof codexLinear;
  apps?: typeof codexApps;
} = { discover, checkLinearKey }) {
  const linear = services.codex ?? codexLinear;
  const apps = services.apps ?? codexApps;
  const room = codexLinearConnectionSchema.shape.roomId;
  const busy = new Set<string>();
  async function verify(key: string, validate: () => Promise<void>) {
    if (busy.has(key)) throw new AgentError('This connection is already being checked.', 409);
    busy.add(key);
    try {
      await validate();
    } finally {
      busy.delete(key);
    }
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? '/', origin);
    if (url.pathname !== '/api/connections' && !url.pathname.startsWith('/api/connections/'))
      return false;
    try {
      if (req.method === 'GET' && url.pathname === '/api/connections') {
        json(res, 200, status());
        return true;
      }
      if (req.method === 'GET' && url.pathname === '/api/connections/codex-linear') {
        const roomId = room.parse(url.searchParams.get('roomId'));
        json(res, 200, { connection: linearConnectionForRoom(roomId) ?? null });
        return true;
      }
      if (url.pathname === '/api/connections/codex-apps' || url.pathname.startsWith('/api/connections/codex-apps/')) {
        const abort = new AbortController();
        const close = () => abort.abort();
        res.once('close', close);
        try {
          if (req.method === 'GET' && url.pathname === '/api/connections/codex-apps') {
            json(res, 200, { apps: await apps.list(abort.signal) });
          } else {
            if (req.headers.origin !== origin) throw new AgentError('Open Connected apps in this local preview.', 403);
            if (req.method !== 'POST') throw new AgentError('Use POST to request an app action.', 405);
            if (url.pathname === '/api/connections/codex-apps/run')
              json(res, 200, await apps.run(await readBody(req), abort.signal));
            else if (url.pathname === '/api/connections/codex-apps/approve')
              json(res, 200, await apps.approve(await readBody(req), abort.signal));
            else throw new AgentError('Unknown Codex app action.', 404);
          }
        } finally {
          res.removeListener('close', close);
        }
        return true;
      }
      if (req.headers.origin !== origin)
        throw new AgentError('Open connection settings in this local preview.', 403);
      if (url.pathname.startsWith('/api/connections/codex-linear')) {
        const abort = new AbortController();
        const close = () => abort.abort();
        res.once('close', close);
        try {
          if (url.pathname === '/api/connections/codex-linear/accounts' && req.method === 'POST') {
            codexLinearConnectionSchema.pick({ roomId: true }).parse(await readBody(req));
            json(res, 200, { accounts: await linear.accounts(abort.signal) });
          } else if (url.pathname === '/api/connections/codex-linear/lookup' && req.method === 'POST') {
            json(res, 200, await linear.lookup(await readBody(req), abort.signal));
          } else if (url.pathname === '/api/connections/codex-linear' && req.method === 'PUT') {
            const selection = codexLinearConnectionSchema.parse(await readBody(req));
            await verify(`codex-linear:${selection.roomId}`, async () => {
              json(res, 200, { connection: await linear.connect(selection, abort.signal) });
            });
          } else if (url.pathname === '/api/connections/codex-linear' && req.method === 'DELETE') {
            const roomId = room.parse(url.searchParams.get('roomId'));
            if (busy.has(`codex-linear:${roomId}`))
              throw new AgentError('The Linear workspace is being checked.', 409);
            updateConnections(settings => {
              settings.codexLinear = (settings.codexLinear ?? []).filter(item => item.roomId !== roomId);
            });
            json(res, 200, { connection: null });
          } else throw new AgentError('Unknown Codex Linear action.', 404);
        } finally {
          res.removeListener('close', close);
        }
        return true;
      }
      if (url.pathname === '/api/connections/linear') {
        if (process.env.LINEAR_API_KEY)
          throw new AgentError('The Linear connection is managed by the server.', 409);
        if (req.method === 'PUT') {
          const input = linearConnectionInput.parse(await readBody(req));
          await verify('linear', async () => {
            await services.checkLinearKey(input.token, AbortSignal.timeout(10000));
            updateConnections((settings) => {
              settings.linear = input;
            });
          });
        } else if (req.method === 'DELETE') {
          if (busy.has('linear')) throw new AgentError('The Linear connection is being checked.', 409);
          updateConnections((settings) => {
            delete settings.linear;
          });
        } else throw new AgentError('Use PUT or DELETE for Linear settings.', 405);
      } else if (req.method === 'POST' && url.pathname === '/api/connections/mcp/discover') {
        const input = mcpConnectionInput.parse(await readBody(req));
        json(res, 200, { tools: await services.discover(input) });
        return true;
      } else if (req.method === 'PUT' && url.pathname === '/api/connections/mcp') {
        const input = mcpConnectionSave.parse(await readBody(req));
        const id = profileId(input.endpoint);
        const tools = [...new Set(input.tools)];
        await verify(id, async () => {
          if (readMcpProfiles().some((profile) => profile.id === id))
            throw new AgentError('This connection is managed by the server.', 409);
          const available = await services.discover(input);
          const approved = available.filter((tool) => tools.includes(tool.name));
          if (approved.length !== tools.length)
            throw new AgentError('The advertised tools changed. Discover them again.', 409);
          const appTools = approved.filter((tool) => tool.hasView).map((tool) => tool.name);
          if (!appTools.length) throw new AgentError('Select a tool that exposes a canvas view.', 400);
          updateConnections((settings) => {
            const next = { id, ...input, tools, appTools };
            settings.mcp = [...settings.mcp.filter((profile) => profile.id !== id), next];
          });
        });
      } else if (req.method === 'DELETE' && url.pathname === '/api/connections/mcp') {
        const id = mcpAppSchema.shape.serverProfile.parse(url.searchParams.get('id'));
        if (busy.has(id)) throw new AgentError('This connection is being checked.', 409);
        if (!readConnections().mcp.some((profile) => profile.id === id))
          throw new AgentError('This connection is not managed in PRESENT settings.', 404);
        updateConnections((settings) => {
          settings.mcp = settings.mcp.filter((profile) => profile.id !== id);
        });
      } else throw new AgentError('Unknown connection settings action.', 404);
      json(res, 200, status());
    } catch (error) {
      json(res, error instanceof AgentError ? error.status : error instanceof z.ZodError ? 400 : 500, {
        error:
          error instanceof AgentError
            ? error.message
            : error instanceof z.ZodError
              ? 'Check the connection fields and selected tools.'
              : 'The connection settings could not be updated.',
      });
    }
    return true;
  };
}
