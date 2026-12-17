import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { ROOM_APPS, roomActions, roomApps } from '../../shared/room-apps';
import { AgentError } from '../agents/contract';
import { readConnections } from '../connections/store';
import type { LocalMcpConnection } from '../../shared/connections';
import { mcpAppSchema, type McpProfileSummary } from '../../shared/mcp-app';

const origin = z.string().max(300).refine(value => {
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value && !url.username && !url.password; } catch { return false; }
}, 'Use an exact HTTPS origin.');
export const mcpProfileSchema = z.object({
  id: mcpAppSchema.shape.serverProfile, title: z.string().min(1).max(100),
  url: z.string().url().max(2048).refine(value => { const url = new URL(value); return !url.username && !url.password && !url.hash && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))); }),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), z.string().max(8000)).default({}),
  tools: z.array(mcpAppSchema.shape.toolName).min(1).max(30),
  cspOrigins: z.array(origin).max(30).default([]),
}).strict();

export type McpProfile = z.infer<typeof mcpProfileSchema> & { publicEndpoint?: true; appTools?: string[] };

export function localMcpProfile(config: LocalMcpConnection): McpProfile {
  return { id: config.id, title: config.title, url: config.endpoint, tools: config.tools,
    appTools: config.appTools, headers: config.token ? { Authorization: `Bearer ${config.token}` } : {},
    cspOrigins: [], publicEndpoint: true };
}

export function readMcpProfiles(path = process.env.PRESENT_MCP_PROFILES_FILE): McpProfile[] {
  if (!path) return [];
  try {
    if (!isAbsolute(path) || statSync(path).size > 128000) throw new Error('Invalid profile file');
    const profiles = z.object({ profiles: z.array(mcpProfileSchema).max(20) }).strict().parse(JSON.parse(readFileSync(path, 'utf8'))).profiles;
    if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('Repeated profile');
    return profiles;
  } catch { throw new AgentError('MCP profiles are unavailable. Check the server-owned profile file.', 503); }
}
export const bundledProfile: McpProfile = {
  id: ROOM_APPS, title: 'PRESENT', url: 'inproc://present-room', headers: {}, cspOrigins: [],
  tools: [...Object.keys(roomApps), ...Object.keys(roomActions)], appTools: Object.keys(roomApps),
};

export function configuredMcpProfiles(): McpProfile[] {
  const server = readMcpProfiles();
  const ids = new Set(server.map(profile => profile.id));
  return [...server, ...readConnections().mcp.filter(profile => !ids.has(profile.id)).map(localMcpProfile)];
}
export function roomMcpProfiles(): McpProfile[] {
  const profiles = configuredMcpProfiles();
  return process.env.PRESENT_ACCESS_MODE === 'invite' ? profiles : [bundledProfile, ...profiles.filter(item => item.id !== ROOM_APPS)];
}
export const summarizeMcpProfiles = (profiles: McpProfile[]): McpProfileSummary[] =>
  profiles.map(({ id, title, tools, appTools }) => ({ id, title, tools: appTools ?? tools }));
