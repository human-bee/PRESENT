import { channel } from 'node:diagnostics_channel';
import { record } from '../agents/codex-wire';
import {
  APP_SERVER,
  inheritedConfig,
  initializeAppWire,
  installedApps,
  openAppWire,
  scopedTools,
  startAppScope,
} from './codex-app-scope';
import { publicClipURL, type CrawlPage } from '../activities/evidence-clips';

const service = 'asdk_app_6a314a73f8ac819195b0d55e36b9c609';
const search = 'firecrawl.firecrawl_search',
  scrape = 'firecrawl.firecrawl_scrape';
export const researchEvents = channel('present.debate.sources');
function payload(value: unknown) {
  const t = record(value);
  if (t.isError) throw Error('Firecrawl unavailable');
  let b = record(t.structuredContent);
  if (!Object.keys(b).length && Array.isArray(t.content)) {
    for (const item of t.content) {
      const block = record(item);
      if (block.type === 'text' && typeof block.text === 'string')
        try {
          b = record(JSON.parse(block.text));
          break;
        } catch {}
    }
  }
  if (b.success === false) throw Error('Firecrawl returned no evidence');
  return b;
}
export type ReferencePage = { url: string; title: string; description: string };
// Use only the installed read tools, in an isolated Codex app scope. No
// transcript, browser cookies, signed-in page profile or room ids are sent.
export async function openResearch(signal: AbortSignal) {
  if (process.env.PRESENT_FIRECRAWL_APP !== '1' || process.env.PRESENT_ACCESS_MODE !== 'local') return;
  signal.throwIfAborted();
  const wire = openAppWire();
  const close = () => {
    wire.close();
    signal.removeEventListener('abort', close);
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    await initializeAppWire(wire);
    const apps = await installedApps(wire);
    if (!apps.some((a) => a.id === service && a.callable && a.enabled))
      throw Error('Firecrawl is disconnected');
    const threadId = await startAppScope(wire, await inheritedConfig(wire), apps, service, {
      destructive_enabled: false,
      open_world_enabled: true,
      default_tools_enabled: false,
      tools: { [search]: { enabled: true }, [scrape]: { enabled: true } },
    });
    const tools = await scopedTools(wire, threadId);
    let conversationId: string | undefined;
    let remaining = 8;
    const call = async (tool: string, args: Record<string, unknown>) => {
      signal.throwIfAborted();
      if (--remaining < 0) throw Error('Source limit reached');
      const t = record(tools[tool]),
        meta = record(t._meta),
        ann = record(t.annotations);
      if (meta.connector_id !== service || ann.readOnlyHint !== true || ann.destructiveHint !== false)
        throw Error('Invalid Firecrawl scope');
      const links = Array.isArray(meta.link_accounts) ? meta.link_accounts.map(record) : [];
      const preferred = process.env.PRESENT_FIRECRAWL_ACCOUNT ?? 'Primary';
      const account = links.find((a) => a.link_name === preferred) ?? (links.length === 1 ? links[0] : null);
      if (!account || typeof account.link_id !== 'string') throw Error('Select a Firecrawl account');
      const start = Date.now();
      try {
        const b = payload(
          await wire.request(
            'mcpServer/tool/call',
            {
              threadId,
              server: APP_SERVER,
              tool,
              arguments: {
                ...args,
                link_id: account.link_id,
                objective:
                  'Find and excerpt public evidence to explain a live discussion on a collaborative canvas.',
                ...(conversationId ? { conversationId } : {}),
              },
            },
            18000,
          ),
        );
        if (typeof b.conversationId === 'string') conversationId = b.conversationId;
        const data = record(b.data ?? b);
        researchEvents.publish({
          phase: tool,
          start,
          end: Date.now(),
          ok: true,
          fields: Object.keys(data).slice(0, 15),
        });
        return data;
      } catch (e) {
        researchEvents.publish({ phase: tool, start, end: Date.now(), ok: false });
        throw e;
      }
    };
    return {
      close,
      async find(query: string): Promise<ReferencePage[]> {
        if (query.length > 260 || /https?:|www\.|@|[\r\n]/i.test(query)) return [];
        const data = await call(search, { query, limit: 6, sources: ['web'], domainTools: false });
        return Array.isArray(data.web)
          ? data.web.flatMap((item) => {
              const r = record(item);
              if (typeof r.url !== 'string' || typeof r.title !== 'string') return [];
              try {
                return [
                  {
                    url: publicClipURL(r.url).href,
                    title: r.title.slice(0, 160),
                    description: String(r.description ?? '').slice(0, 450),
                  },
                ];
              } catch {
                return [];
              }
            })
          : [];
      },
      async read(url: string): Promise<CrawlPage> {
        const u = publicClipURL(url);
        u.hash = '';
        const data = await call(scrape, {
          url: u.href,
          formats: ['markdown', 'html', 'screenshot'],
          onlyMainContent: true,
          domainTools: false,
          screenshotOptions: { fullPage: false, viewport: { width: 990, height: 520 } },
        });
        return {
          html: typeof data.html === 'string' ? data.html.slice(0, 750000) : undefined,
          markdown: typeof data.markdown === 'string' ? data.markdown.slice(0, 240000) : undefined,
          screenshot: typeof data.screenshot === 'string' ? data.screenshot : undefined,
        };
      },
    };
  } catch (e) {
    close();
    throw e;
  }
}
