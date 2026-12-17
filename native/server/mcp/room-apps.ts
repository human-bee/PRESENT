import { readFile } from 'node:fs/promises';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { roomActions, roomApps } from '../../shared/room-apps';
import type { Client, CallToolResult } from '@modelcontextprotocol/client';
import { runRoomAction } from './providers';

let source: Promise<string> | undefined;
async function view() {
  source ??= readFile('public/tldraw-assets/present-app.js', 'utf8');
  const javascript = await source;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><main></main><script type="module">${javascript.replaceAll('</script', '<\\/script')}</script></body></html>`;
}

// Credentials remain on the server. A published Linear board contains
// only the issue fields the person chose to place on this shared canvas.
export async function connectRoomApps(client: Client) {
  const server = new McpServer({ name: 'PRESENT room apps', version: '1.0.0' });
  for (const [name, app] of Object.entries(roomApps)) {
    const uri = `ui://present/${name}.html`;
    registerAppTool(server, name, {
      title: app.title, inputSchema: app.input, _meta: { ui: { resourceUri: uri } },
    }, async (input: Record<string, unknown>) => ({ content: [], structuredContent: { ...input } }));
    registerAppResource(server, app.title, uri, {}, async () => ({ contents: [
      { uri, mimeType: RESOURCE_MIME_TYPE, text: await view() },
    ] }));
  }
  for (const [name, action] of Object.entries(roomActions)) {
    registerAppTool(server, name, {
      title: action.title, inputSchema: action.input, _meta: { ui: { visibility: ['app'] } },
    }, async (input: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        const data = await runRoomAction(name, action.input.parse(input), AbortSignal.timeout(60000));
        return { content: [], structuredContent: data };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof Error ? error.message.slice(0, 200) : 'Could not finish this action.' }] };
      }
    });
  }
  const [local, remote] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(remote);
    await client.connect(local, { timeout: 10000 });
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}
