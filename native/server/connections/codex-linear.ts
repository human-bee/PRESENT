import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  codexLinearConnectionSchema,
  codexLinearRequestSchema,
  type CodexLinearAccount,
  type CodexLinearConnection,
  type CodexLinearResult,
  type LinearIssue,
} from '../../shared/codex-linear';
import { AgentError } from '../agents/contract';
import { record } from '../agents/codex-wire';
import { APP_SERVER, inheritedConfig, initializeAppWire, installedApps, openAppWire, scopedTools, startAppScope, type AppWire } from './codex-app-scope';
import { readConnections, updateConnections } from './store';

export const LINEAR_APP = 'asdk_app_69a089a326dc8191b32a3f2553f5be2c';
const LIST = 'linear.list_issues';
const GET = 'linear.get_issue';
const FIELDS = ['id', 'title', 'status', 'url'];
const LIMIT = 8;

type Scope = { wire: AppWire; threadId: string; accounts: (CodexLinearAccount & { linkId: string })[] };

const linkedAccount = z.object({
  link_id: z.string().regex(/^link_[a-zA-Z0-9_-]{1,100}$/),
  link_name: z.string().trim().min(1).max(100),
});
const issueSchema = z
  .object({
    id: z.string().min(1).max(100),
    title: z.string().trim().min(1).max(300),
    status: z.string().trim().max(100).nullish(),
    url: z.string().max(1000).nullish(),
  })
  .passthrough();
function publicIssueUrl(value: string | null | undefined) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol === 'https:' && url.hostname === 'linear.app' && !url.username && !url.password)
      return url.href;
  } catch {
    /* A missing or malformed URL has no link. */
  }
  return undefined;
}

export function parseLinearIssues(raw: unknown, single: boolean): LinearIssue[] {
  const response = record(raw);
  if (response.isError === true)
    throw new AgentError(
      'Linear could not complete this lookup. Check the Codex connection and retry.',
      502,
    );
  const payloads: unknown[] = [response.structuredContent];
  for (const block of Array.isArray(response.content) ? response.content.slice(0, 3).map(record) : []) {
    if (block.type !== 'text' || typeof block.text !== 'string' || block.text.length > 100_000) continue;
    try {
      payloads.push(JSON.parse(block.text));
    } catch {
      /* Use a structured result when available. */
    }
  }
  for (const payload of payloads) {
    const body = record(payload);
    if (single && Object.hasOwn(body, 'issue') && body.issue === null) return [];
    const candidate: unknown = single
      ? [body.issue ?? payload]
      : Array.isArray(payload)
        ? payload
        : body.issues ?? body.items;
    const parsed = z.array(issueSchema).safeParse(candidate);
    if (!parsed.success) continue;
    return parsed.data.slice(0, LIMIT).map((issue) => {
      const url = publicIssueUrl(issue.url);
      return {
        id: issue.id,
        title: issue.title,
        ...(issue.status && { status: issue.status }),
        ...(url && { url }),
      };
    });
  }
  throw new AgentError('Linear returned an unreadable issue result.', 502);
}

function connectedAccounts(tool: Record<string, unknown>) {
  const annotations = record(tool.annotations),
    meta = record(tool._meta);
  if (
    meta.connector_id !== LINEAR_APP ||
    annotations.readOnlyHint !== true ||
    annotations.destructiveHint !== false ||
    annotations.openWorldHint !== false
  )
    throw new AgentError('The installed Linear tool does not match the approved read-only scope.', 503);
  const accounts = Array.isArray(meta.link_accounts) ? meta.link_accounts : [];
  return accounts.slice(0, 30).flatMap((raw) => {
    const parsed = linkedAccount.safeParse(raw);
    if (!parsed.success) return [];
    const { link_id: linkId, link_name: label } = parsed.data;
    return [{ linkId, label, accountRef: createHash('sha256').update(linkId).digest('hex') }];
  });
}

export function createCodexLinear(createWire: () => AppWire = openAppWire) {
  let active = 0;

  async function withLinear<T>(use: (scope: Scope) => Promise<T>, signal?: AbortSignal) {
    if (process.env.PRESENT_ACCESS_MODE === 'invite')
      throw new AgentError('Codex Linear is available in the local preview.', 403);
    if (active >= 2) throw new AgentError('Linear lookups are busy. Try again shortly.', 429);
    signal?.throwIfAborted();
    active++;
    let wire: AppWire | undefined;
    const cancel = () => wire?.close();
    try {
      wire = createWire();
      signal?.addEventListener('abort', cancel, { once: true });
      await initializeAppWire(wire);
      const installed = await installedApps(wire);
      if (!installed.some((app) => app.id === LINEAR_APP && app.enabled && app.callable))
        throw new AgentError('Connect and enable Linear in your local Codex account first.', 503);
      const config = await inheritedConfig(wire);
      const threadId = await startAppScope(wire, config, installed, LINEAR_APP, {
        destructive_enabled: false,
        open_world_enabled: false,
        default_tools_enabled: false,
        default_tools_approval_mode: 'writes',
        tools: { [LIST]: { enabled: true }, [GET]: { enabled: true } },
      });
      const tools = await scopedTools(wire, threadId);
      const fromList = connectedAccounts(record(tools[LIST]));
      const fromGet = new Set(
        connectedAccounts(record(tools[GET])).map((account) => account.accountRef),
      );
      const accounts = fromList.filter((account) => fromGet.has(account.accountRef));
      if (!accounts.length) throw new AgentError('Codex did not report a linked Linear workspace.', 503);
      signal?.throwIfAborted();
      return await use({ wire, threadId, accounts });
    } finally {
      signal?.removeEventListener('abort', cancel);
      wire?.close();
      active--;
    }
  }

  return {
    accounts: (signal?: AbortSignal) =>
      withLinear(
        async ({ accounts }) => accounts.map(({ accountRef, label }) => ({ accountRef, label })),
        signal,
      ),

    async connect(raw: unknown, signal?: AbortSignal): Promise<CodexLinearConnection> {
      const selected = codexLinearConnectionSchema.parse(raw);
      return withLinear(async ({ accounts }) => {
        const account = accounts.find((item) => item.accountRef === selected.accountRef);
        if (!account) throw new AgentError('Choose an available Linear workspace from Codex.', 409);
        const saved = { ...selected, label: account.label };
        updateConnections((settings) => {
          settings.codexLinear = [
            ...(settings.codexLinear ?? []).filter((item) => item.roomId !== saved.roomId),
            saved,
          ];
        });
        return saved;
      }, signal);
    },

    async lookup(raw: unknown, signal?: AbortSignal): Promise<CodexLinearResult> {
      const { roomId, query } = codexLinearRequestSchema.parse(raw);
      const selected = linearConnectionForRoom(roomId);
      if (!selected)
        throw new AgentError('Choose a Linear workspace in Room settings → Connected apps.', 409);
      return withLinear(async ({ wire, threadId, accounts }) => {
        const account = accounts.find((item) => item.accountRef === selected.accountRef);
        const verify = () => {
          signal?.throwIfAborted();
          if (linearConnectionForRoom(roomId)?.accountRef !== selected.accountRef)
            throw new AgentError(
              'The selected Linear workspace changed. Open it again to look up issues.',
              409,
            );
        };
        verify();
        if (!account) throw new AgentError('Choose a currently connected Linear workspace.', 409);
        const single = /^[A-Za-z][A-Za-z0-9_]{0,30}-[1-9]\d{0,9}$/.test(query);
        const response = await wire.request(
          'mcpServer/tool/call',
          {
            threadId,
            server: APP_SERVER,
            tool: single ? GET : LIST,
            arguments: {
              link_id: account.linkId,
              fields: FIELDS,
              ...(single ? { id: query.toUpperCase() } : { query, limit: LIMIT }),
            },
          },
          12000,
        );
        verify();
        return { account: account.label, items: parseLinearIssues(response, single) };
      }, signal);
    },
  };
}

export function linearConnectionForRoom(roomId: string) {
  return readConnections().codexLinear?.find((item) => item.roomId === roomId);
}

export const codexLinear = createCodexLinear();
