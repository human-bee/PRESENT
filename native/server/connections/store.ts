import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  linearConnectionInput,
  savedMcpConnection,
  type ConnectionSettings,
} from '../../shared/connections';
import { AgentError } from '../agents/contract';
import { codexLinearSavedSchema } from '../../shared/codex-linear';
import { dataPath } from '../data-path';
import { writeDurableFile } from '../durable-file';

const settingsSchema = z
  .object({
    linear: linearConnectionInput.optional(),
    mcp: z.array(savedMcpConnection).max(20),
    codexLinear: z.array(codexLinearSavedSchema).max(32).optional(),
  })
  .strict();
type Settings = z.infer<typeof settingsSchema>;
const settingsPath = () => dataPath('settings', 'connections.json');

export function readConnections(path = settingsPath()): Settings {
  if (process.env.PRESENT_ACCESS_MODE === 'invite') return { mcp: [] };
  try {
    if (statSync(path).size > 200000) throw new Error('Invalid settings size');
    return settingsSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { mcp: [] };
    throw new AgentError('Saved connections could not be read.', 503);
  }
}

export function updateConnections(update: (settings: Settings) => void, path = settingsPath()) {
  if (process.env.PRESENT_ACCESS_MODE === 'invite')
    throw new AgentError('Connection settings are managed by the server.', 403);
  const settings = readConnections(path);
  update(settings);
  const parsed = settingsSchema.parse(settings);
  const serialized = JSON.stringify(parsed);
  if (Buffer.byteLength(serialized) > 200000)
    throw new AgentError('The connection settings are full.', 413);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeDurableFile(path, serialized);
}

export function configuredLinearKey() {
  return process.env.LINEAR_API_KEY || readConnections().linear?.token;
}

export function linearConnectionSource(): ConnectionSettings['linear'] {
  if (process.env.LINEAR_API_KEY) return 'server';
  return readConnections().linear ? 'settings' : 'disconnected';
}
