import { z } from 'zod';
import { codexAppIdSchema } from '../../shared/codex-apps';
import { AgentError } from '../agents/contract';
import { codexCommand, codexConfigured, codexThreadOptions } from '../agents/codex';
import { CodexWire, record, type WireMessage } from '../agents/codex-wire';

export const APP_SERVER = 'codex_apps';
export type AppWire = Pick<CodexWire, 'request' | 'send' | 'close'>;

const appList = z.array(z.object({
  id: codexAppIdSchema,
  runtimeName: z.string().trim().min(1).max(150).nullish(),
  enabled: z.boolean(),
  callable: z.boolean(),
}));
export type InstalledApp = z.infer<typeof appList>[number];
const configSchema = z.object({
  apps: z.record(z.string(), z.unknown()).nullish(),
  mcp_servers: z.record(z.string(), z.unknown()).nullish(),
});
export type InheritedConfig = z.infer<typeof configSchema>;

export function openAppWire(onTool?: (message: WireMessage) => Promise<unknown>) {
  if (process.env.PRESENT_ACCESS_MODE === 'invite')
    throw new AgentError('Codex apps are available in the local preview.', 403);
  const command = codexCommand();
  if (!command || !codexConfigured())
    throw new AgentError('Sign into local Codex to use its connected apps.', 503);
  return new CodexWire(command, { config: { features: { hooks: false } }, onTool });
}

export async function initializeAppWire(wire: AppWire) {
  await wire.request('initialize', {
    clientInfo: { name: 'present_connected_apps', version: '0.1.0' },
    capabilities: { experimentalApi: true },
  }, 6000);
  wire.send({ method: 'initialized' });
}

export async function installedApps(wire: AppWire, threadId?: string) {
  const response = record(await wire.request('app/installed', { threadId, forceRefresh: false }, 8000));
  const parsed = appList.safeParse(response.apps);
  if (!parsed.success) throw new AgentError('Codex could not verify its connected apps.', 503);
  return parsed.data;
}

export async function inheritedConfig(wire: AppWire) {
  const parsed = configSchema.safeParse(record(await wire.request('config/read', { includeLayers: false }, 6000)).config);
  if (!parsed.success) throw new AgentError('Codex could not verify its local tool configuration.', 503);
  return parsed.data;
}

export function isolatedConfig(config: InheritedConfig, apps: InstalledApp[]) {
  const names = new Set([...Object.keys(config.apps ?? {}), ...apps.map(app => app.id)]);
  names.delete('_default');
  return {
    mcp_servers: Object.fromEntries(Object.keys(config.mcp_servers ?? {}).map(key => [key, { enabled: false }])),
    apps: {
      ...Object.fromEntries([...names].map(id => [id, { enabled: false }])),
      _default: { enabled: false },
    },
  };
}

/** This thread makes direct app RPCs. No model turn runs with these tools enabled. */
export async function startAppScope(
  wire: AppWire, config: InheritedConfig, apps: InstalledApp[], appId: string,
  permissions: Record<string, unknown> = {},
) {
  const base = codexThreadOptions();
  const scope = isolatedConfig(config, apps);
  const response = record(await wire.request('thread/start', {
    ...base,
    config: {
      ...base.config,
      ...scope,
      apps: { ...scope.apps, [appId]: { ...permissions, enabled: true } },
      features: { ...base.config.features, hooks: false, apps: true, connectors: true },
    },
  }, 8000));
  const threadId = record(response.thread).id;
  if (typeof threadId !== 'string' || !threadId)
    throw new AgentError('Codex did not start the app session.', 503);
  const callable = (await installedApps(wire, threadId)).filter(app => app.callable);
  if (callable.length !== 1 || callable[0]?.id !== appId)
    throw new AgentError('Codex did not confirm the requested app-only scope.', 503);
  return threadId;
}

export async function scopedTools(wire: AppWire, threadId: string) {
  const inventory = record(await wire.request('mcpServerStatus/list', {
    threadId, serverName: APP_SERVER, detail: 'toolsAndAuthOnly',
  }, 10000));
  const servers = Array.isArray(inventory.data) ? inventory.data.map(record) : [];
  return record(servers.find(server => server.name === APP_SERVER)?.tools);
}
