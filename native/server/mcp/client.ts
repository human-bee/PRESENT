import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { RESOURCE_MIME_TYPE, McpUiToolMetaSchema } from '@modelcontextprotocol/ext-apps/app-bridge';
import type { Tool } from '@modelcontextprotocol/client';
import { AgentError } from '../agents/contract';
import { bundledProfile, type McpProfile } from './profiles';
import { publicMcpFetch } from './public-transport';

let activeConnections = 0;
export function boundedMcpValue<T>(value: T, bytes = 256000): T {
  if (Buffer.byteLength(JSON.stringify(value)) > bytes) throw new AgentError('The MCP server returned too much data.', 502);
  return value;
}
export function mcpTool(tools: Tool[], profile: McpProfile, name: string, appRequest = false): Tool {
  if (!profile.tools.includes(name)) throw new AgentError('This app tool is not allowed by its server profile.', 403);
  const tool = tools.find(item => item.name === name);
  if (!tool) throw new AgentError('The configured MCP tool is unavailable.', 404);
  const meta = McpUiToolMetaSchema.safeParse(tool._meta?.ui ?? {});
  if (!meta.success || (appRequest && meta.data.visibility && !meta.data.visibility.includes('app'))) throw new AgentError('This MCP tool is not visible to apps.', 403);
  return tool;
}
export function toolResource(tool: Tool): string {
  const meta = McpUiToolMetaSchema.safeParse(tool._meta?.ui);
  if (!meta.success || !meta.data.resourceUri?.startsWith('ui://')) throw new AgentError('This tool does not declare an MCP App resource.', 400);
  return meta.data.resourceUri;
}
export async function withMcpClient<T>(profile: McpProfile, action: (client: Client, tools: Tool[]) => Promise<T>): Promise<T> {
  if (activeConnections >= 6) throw new AgentError('MCP Apps are busy. Try again shortly.', 429);
  activeConnections++;
  const client = new Client({ name: 'PRESENT', version: '0.1.0' }, { listMaxPages: 5, enforceStrictCapabilities: true, capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [RESOURCE_MIME_TYPE] } } } });
  let embedded: { close: () => Promise<void> } | undefined;
  try {
    if (profile === bundledProfile) {
      const { connectRoomApps } = await import('./room-apps');
      embedded = await connectRoomApps(client);
    } else {
      const transport = new StreamableHTTPClientTransport(new URL(profile.url), {
        requestInit: { headers: profile.headers, redirect: 'error' },
        ...(profile.publicEndpoint && { fetch: publicMcpFetch(profile.url) }),
      });
      await client.connect(transport, { timeout: 10000 });
    }
    // v2 aggregates pages; listMaxPages retains the five-page discovery bound.
    const result = boundedMcpValue(await client.listTools({}, { timeout: 10000 }));
    const tools = result.tools;
    return await action(client, tools);
  } catch (error) {
    if (error instanceof AgentError) throw error;
    throw new AgentError('The configured MCP server could not complete this request.', 502);
  } finally { await client.close().catch(() => {}); await embedded?.close().catch(() => {}); activeConnections--; }
}
