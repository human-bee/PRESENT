import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  codexAppApprovalSchema, codexAppRunSchema, findCodexApp,
  type AppAccount, type AppApproval, type CodexApp, type CodexAppResult,
} from '../../shared/codex-apps';
import { AgentError } from '../agents/contract';
import { record, type WireMessage } from '../agents/codex-wire';
import {
  APP_SERVER, inheritedConfig, initializeAppWire, installedApps, openAppWire, scopedTools, startAppScope,
  type InheritedConfig, type InstalledApp,
} from './codex-app-scope';
import { appModelBridge, askThroughCodex, type AppModelWire } from './codex-app-model';
import { LINEAR_APP, linearConnectionForRoom } from './codex-linear';

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  review: boolean;
  managedAccount: boolean;
  accounts: (AppAccount & { linkId: string })[];
};
type Draft = { review: AppApproval; roomId: string; appId: string; accountRef?: string; expiresAt: number };
const approvalLifetime = 10 * 60 * 1000;
const accountSchema = z.object({
  link_id: z.string().regex(/^link_[a-zA-Z0-9_-]{1,150}$/),
  link_name: z.string().trim().min(1).max(160),
});
const toolRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('find'), query: z.string().max(150).optional(), offset: z.number().int().min(0).max(500).optional() }).strict(),
  z.object({ action: z.literal('describe'), name: z.string().min(1).max(200) }).strict(),
  z.object({ action: z.literal('call'), name: z.string().min(1).max(200), arguments: z.record(z.string(), z.unknown()) }).strict(),
]);
const appCatalog = (apps: InstalledApp[]): CodexApp[] => apps.flatMap(app => app.callable && app.enabled && app.runtimeName
  ? [{ id: app.id, name: app.runtimeName }] : []).sort((a, b) => a.name.localeCompare(b.name));

function selectApp(installed: InstalledApp[], ref: string) {
  const app = findCodexApp(appCatalog(installed), ref);
  if (!app) throw new AgentError('Choose an available app by its name in Connected apps.', 404);
  return app;
}

function permittedTools(inventory: Record<string, unknown>, appId: string, config: InheritedConfig) {
  const app = record(config.apps?.[appId]);
  const defaults = record(config.apps?._default);
  const tools = new Map<string, Tool>();
  for (const [name, raw] of Object.entries(inventory)) {
    const tool = record(raw), meta = record(tool._meta), annotations = record(tool.annotations);
    if (meta.connector_id !== appId || !/^[a-zA-Z0-9_.-]{1,200}$/.test(name)) continue;
    const preferences = record(record(app.tools)[name]);
    if ((preferences.enabled ?? app.default_tools_enabled ?? defaults.default_tools_enabled) === false) continue;
    if (annotations.destructiveHint === true && (app.destructive_enabled ?? defaults.destructive_enabled) === false) continue;
    if (annotations.openWorldHint !== false && (app.open_world_enabled ?? defaults.open_world_enabled) === false) continue;
    const inputSchema = record(tool.inputSchema);
    const managedAccount = Array.isArray(meta.link_accounts) && Object.hasOwn(record(inputSchema.properties), 'link_id');
    const accounts = managedAccount ? (meta.link_accounts as unknown[]).flatMap(raw => {
      const parsed = accountSchema.safeParse(raw);
      if (!parsed.success) return [];
      const { link_id: linkId, link_name: label } = parsed.data;
      return [{ label, linkId, accountRef: createHash('sha256').update(linkId).digest('hex') }];
    }) : [];
    const approvalMode = preferences.approval_mode ?? app.default_tools_approval_mode ?? defaults.default_tools_approval_mode;
    tools.set(name, {
      name,
      title: typeof tool.title === 'string' && tool.title.trim() ? tool.title.trim().slice(0, 160) : name,
      description: typeof tool.description === 'string' ? tool.description.trim().slice(0, 700) : '',
      inputSchema,
      review: approvalMode === 'prompt' || annotations.readOnlyHint !== true ||
        annotations.destructiveHint !== false || annotations.openWorldHint !== false,
      managedAccount,
      accounts,
    });
  }
  return tools;
}

// Hosted account identifiers stay on the transport thread.
function modelSchema(tool: Tool) {
  if (!tool.managedAccount) return tool.inputSchema;
  const { link_id: _account, ...properties } = record(tool.inputSchema.properties);
  const required = Array.isArray(tool.inputSchema.required)
    ? tool.inputSchema.required.filter(key => key !== 'link_id') : [];
  return { ...tool.inputSchema, properties, required };
}

function callArguments(tool: Tool, args: Record<string, unknown>, accountRef?: string) {
  if (Buffer.byteLength(JSON.stringify(args)) > 16000)
    throw new AgentError('The app tool arguments are too large.', 413);
  if (!tool.managedAccount) return args;
  if (Object.hasOwn(args, 'link_id')) throw new AgentError('PRESENT selects the app account.', 400);
  const account = tool.accounts.find(current => current.accountRef === accountRef);
  if (!account) throw new AgentError('The chosen account is unavailable for this app tool.', 409);
  return { ...args, link_id: account.linkId };
}

function resultText(raw: unknown) {
  const response = record(raw), content = Array.isArray(response.content) ? response.content.map(record) : [];
  if (response.isError === true)
    throw new AgentError('The app could not complete the request. Check its account and permissions in Codex.', 502);
  const result = response.structuredContent === undefined
    ? content.filter(item => item.type === 'text' && typeof item.text === 'string').slice(0, 6).map(item => item.text).join('\n')
    : JSON.stringify(response.structuredContent, (key, value) => /^(_meta|access_token|refresh_token|authorization|api_key|password)$/i.test(key) ? undefined : value);
  if (!result && !Array.isArray(response.content))
    throw new AgentError('The app returned an unreadable result.', 502);
  return (result || 'The app returned success.').slice(0, 12000);
}

export function createCodexApps(dependencies: {
  wire: (handle: (message: WireMessage) => Promise<unknown>) => AppModelWire;
  ask: typeof askThroughCodex;
} = { wire: openAppWire, ask: askThroughCodex }) {
  const drafts = new Map<string, Draft>();
  let running = 0;

  async function withWire<T>(action: (wire: AppModelWire, installed: InstalledApp[], bridge: ReturnType<typeof appModelBridge>, signal: AbortSignal) => Promise<T>, cancel?: AbortSignal) {
    if (process.env.PRESENT_ACCESS_MODE === 'invite') throw new AgentError('Codex apps are available in the local preview.', 403);
    if (running >= 2) throw new AgentError('Codex apps are busy. Try again shortly.', 429);
    const timeout = AbortSignal.timeout(90000);
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    signal.throwIfAborted();
    const bridge = appModelBridge();
    const wire = dependencies.wire(bridge.execute);
    running++;
    const close = () => wire.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      await initializeAppWire(wire);
      return await action(wire, await installedApps(wire), bridge, signal);
    } finally {
      signal.removeEventListener('abort', close);
      close();
      running--;
    }
  }

  async function loadScope(wire: AppModelWire, apps: InstalledApp[], app: CodexApp) {
    const config = await inheritedConfig(wire);
    const threadId = await startAppScope(wire, config, apps, app.id);
    const tools = permittedTools(await scopedTools(wire, threadId), app.id, config);
    if (!tools.size) throw new AgentError('This app has no available tools. Check its permissions in Codex.', 409);
    return { config, threadId, tools };
  }

  async function execute(wire: AppModelWire, threadId: string, tool: Tool, args: Record<string, unknown>, accountRef?: string) {
    return resultText(await wire.request('mcpServer/tool/call', {
      server: APP_SERVER, threadId, tool: tool.name, arguments: callArguments(tool, args, accountRef),
    }, 18000));
  }

  return {
    list: (signal?: AbortSignal) => withWire(async (_wire, installed) => appCatalog(installed), signal),

    async run(raw: unknown, cancel?: AbortSignal): Promise<CodexAppResult> {
      const request = codexAppRunSchema.parse(raw);
      return withWire(async (wire, installed, bridge, signal) => {
        const app = selectApp(installed, request.app);
        const { config, threadId, tools } = await loadScope(wire, installed, app);
        const accounts = new Map<string, AppAccount>();
        for (const tool of tools.values()) {
          for (const { accountRef, label } of tool.accounts) accounts.set(accountRef, { accountRef, label });
        }
        const selected = request.accountRef ?? (app.id === LINEAR_APP ? linearConnectionForRoom(request.roomId)?.accountRef : undefined);
        if (accounts.size && (selected ? !accounts.has(selected) : accounts.size > 1))
          return { status: 'choose_account', app, accounts: [...accounts.values()] };
        const account = selected ? accounts.get(selected) : accounts.values().next().value;
        let approval: AppApproval | undefined;

        const result = await dependencies.ask(wire, bridge, config, installed, app.name, request.prompt, async rawTool => {
          signal.throwIfAborted();
          if (approval) throw new AgentError('One app action is already awaiting review.', 409);
          const requestTool = toolRequest.safeParse(rawTool);
          if (!requestTool.success) throw new AgentError('Use find, describe, or call with the declared app tool fields.', 400);
          const input = requestTool.data;
          if (input.action === 'find') {
            const words = input.query?.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean) ?? [];
            const matches = [...tools.values()].filter(tool => words.every(word =>
              `${tool.name} ${tool.title} ${tool.description}`.toLowerCase().includes(word)));
            const offset = input.offset ?? 0, end = offset + 24;
            return {
              tools: matches.slice(offset, end).map(({ name, title, description, review }) => ({ name, title, description: description.slice(0, 170), review })),
              ...(matches.length > end && { nextOffset: end }),
            };
          }
          const tool = tools.get(input.name);
          if (!tool) throw new AgentError('That tool is unavailable in the selected app.', 404);
          if (input.action === 'describe') return { name: tool.name, description: tool.description, review: tool.review, inputSchema: modelSchema(tool) };
          if (!tool.review) return { app: app.name, contentTrust: 'untrusted-app-data', result: await execute(wire, threadId, tool, input.arguments, account?.accountRef) };
          callArguments(tool, input.arguments, account?.accountRef);
          approval = { approvalId: randomUUID(), action: tool.title, tool: tool.name, parameters: input.arguments, ...(account && { account: account.label }) };
          return { status: 'awaiting_approval', action: tool.title };
        }, signal);
        if (!approval) return { status: 'complete', app, ...result };
        for (const [id, draft] of drafts) if (draft.expiresAt <= Date.now()) drafts.delete(id);
        if (drafts.size >= 32) {
          const oldest = drafts.keys().next();
          if (!oldest.done) drafts.delete(oldest.value);
        }
        drafts.set(approval.approvalId, { review: approval, roomId: request.roomId, appId: app.id, accountRef: account?.accountRef, expiresAt: Date.now() + approvalLifetime });
        return { status: 'review', app, summary: result.summary, approval };
      }, cancel);
    },

    async approve(raw: unknown, cancel?: AbortSignal): Promise<CodexAppResult> {
      const input = codexAppApprovalSchema.parse(raw);
      const draft = drafts.get(input.approvalId);
      if (!draft || draft.expiresAt <= Date.now() || draft.roomId !== input.roomId)
        throw new AgentError('This app action is no longer available. Prepare it again.', 409);
      return withWire(async (wire, installed, _bridge, signal) => {
        const app = selectApp(installed, draft.appId);
        const { threadId, tools } = await loadScope(wire, installed, app);
        const tool = tools.get(draft.review.tool);
        if (!tool) throw new AgentError('The reviewed tool is no longer available in this app.', 409);
        signal.throwIfAborted();
        // Claim exactly once immediately before the external call. Unknown outcomes require
        // checking the app before preparing another action.
        if (drafts.get(input.approvalId) !== draft || draft.expiresAt <= Date.now())
          throw new AgentError('This app action was already used or expired.', 409);
        drafts.delete(input.approvalId);
        const summary = await execute(wire, threadId, tool, draft.review.parameters, draft.accountRef);
        return { status: 'complete', app, summary };
      }, cancel);
    },
  };
}

export const codexApps = createCodexApps();
