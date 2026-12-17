import { z } from 'zod';
import { mcpAppSchema, type McpProfileSummary } from './mcp-app';

const token = z
  .string()
  .trim()
  .min(1)
  .max(8000)
  .regex(/^[!-~]+$/);
export const linearConnectionInput = z.object({ token }).strict();
export const publicMcpEndpoint = z
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (!url.port || url.port === '443') &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search
    );
  }, 'Use a public HTTPS MCP endpoint. Enter credentials in the token field.')
  .transform((value) => new URL(value).href);
export const mcpConnectionInput = z
  .object({
    title: z.string().trim().min(1).max(100),
    endpoint: publicMcpEndpoint,
    token: token.optional(),
  })
  .strict();
const tools = z.array(mcpAppSchema.shape.toolName).min(1).max(30);
export const mcpConnectionSave = mcpConnectionInput.extend({ tools }).strict();
export const savedMcpConnection = mcpConnectionSave
  .extend({
    id: mcpAppSchema.shape.serverProfile,
    appTools: tools,
  })
  .strict();

export type LocalMcpConnection = z.infer<typeof savedMcpConnection>;
export type McpConnectionInput = z.infer<typeof mcpConnectionInput>;
export type DiscoveredMcpTool = { name: string; title?: string; hasView: boolean };
export type ConnectionSettings = {
  linear: 'disconnected' | 'settings' | 'server';
  mcp: (McpProfileSummary & { source: 'settings' | 'server' })[];
};
