import { privateRoomRedirect, privateRoomUrl } from './private-room';
import { dataPath } from './data-path';
import { acquireWriterLock } from './operations/writer-lock';
import dotenv from 'dotenv';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

dotenv.config({ path: process.env.PRESENT_ENV_FILE ?? '.env.local', quiet: true });
const writerLease = acquireWriterLock(dataPath());
process.once('exit', () => writerLease.release());
const { installGameArt, handleGameArt } = await import('./activities/game-art');
const closeGameArt = installGameArt();
const { closeVoiceAuthorizations } = await import('./access/voice-lease');
const { enableHostedWorkAuthorization } = await import('./access/work-authorization');
const { configuredAccess, AccessError, assertAccessOrigin } = await import('./access');
const { installNativeAccessGuard } = await import('./access/native-guard');
const { createInviteProfile } = await import('./access/profile');
const { closeAuthorizedActivities } = await import('./access/activities');
const { mediaRevocations } = await import('./media-routes');
const { createTemplateRequestHandler } = await import('./template-routes');
const { TemplateCatalog } = await import('./templates/catalog');
const { installTemplateRecords } = await import('./templates/install');
const { getCanvasRecords, getTldrawRoom } = await import('./room-store');
const { handleSceneRequest } = await import('./scenes/routes');
const { closeScenes } = await import('./scenes/playback');
const { handlePlaybook } = await import('./playbook/routes');
const { handleReactiveBenchmark } = await import('./reactive-benchmark');
const { handleBenchmark } = await import('./benchmark-routes');
const { closeRoomStore, RoomError, sweepExpired } = await import('./room-store.js');
const { attachRoomSocket } = await import('./room-socket.js');
const { commonHeaders, isLocalRequest, json, serveDist } = await import('./http.js');
const { closeRoomRecords, expireRoomRecords } = await import('./room-records.js');
const { handlePersonalView } = await import('./personal-view.js');
const { handleRoomRequest } = await import('./room-routes.js');
const { handleAssetRequest } = await import('./asset-routes.js');
const { handleEmbedRequest } = await import('./embed-routes.js');
const { handleWorkRequest } = await import('./work-routes.js');
const { handleProjectRequest } = await import('./projects/routes.js');
const { handleActivityRequest } = await import('./activity-routes.js');
const { activityEngine } = await import('./activities/engine.js');
const { closeWorkJobs } = await import('./agents/work-jobs.js');
const { handleMcpRequest, handleMcpSandbox } = await import('./mcp-routes.js');
const { createConnectionHandler } = await import('./connections/routes.js');
const { createRoomLibraryHandler } = await import('./room-library.js');
const { handleAgentRequest, cancelAgentRequests } = await import('./agent-routes.js');
const { closeCodexSession } = await import('./agents/codex.js');
const { handleMediaRequest } = await import('./media-routes.js');
const port = Number(process.env.PRESENT_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be an integer between 1024 and 65535.');
const alpha = configuredAccess();
const privateRoom = !alpha ? privateRoomUrl(process.env.PRESENT_PRIVATE_ROOM_URL) : undefined;
const { PrivateGuests } = await import('./private-guests');
const gateKey = process.env.PRESENT_PRIVATE_GATE_KEY_FILE;
const guests = privateRoom && gateKey ? new PrivateGuests(privateRoom, readFileSync(gateKey), dataPath('private-guests')) : undefined;
const localConnections = createConnectionHandler(`http://127.0.0.1:${port}`);
const localRoomLibrary = createRoomLibraryHandler(`http://127.0.0.1:${port}`);
const host = process.env.PRESENT_HOST ?? '127.0.0.1';
if (!['127.0.0.1', '0.0.0.0'].includes(host) || (host !== '127.0.0.1' && !alpha)) throw new Error('Network hosting requires the signed invitation profile.');
if (alpha) installNativeAccessGuard();
enableHostedWorkAuthorization();
const { instrumentRequest } = await import('./instruments');
const inviteProfile = alpha ? createInviteProfile(alpha) : undefined;
const { resumeFollowUps, pauseFollowUps } = await import('./agents/feature-queue');
if (!alpha) {
  const { importPendingAttempts } = await import('./agents/thread-controls');
  await importPendingAttempts();
  resumeFollowUps();
}
const localTemplates = createTemplateRequestHandler({ catalog: new TemplateCatalog(dataPath('templates', 'local')), readRoom: getCanvasRecords, installRoom: (id, records) => installTemplateRecords(getTldrawRoom(id), records) });
let closing = false;
const server = createServer(async (req, res) => {
  commonHeaders(res);
  if (closing) return json(res, 503, { error: 'The room is restarting. Reconnect in a moment.' });
  // Platform probes may not use the public Host. Only liveness and a public source revision.
  if (req.method === 'GET' && req.url === '/healthz') {
    const revision = process.env.RAILWAY_GIT_COMMIT_SHA;
    return json(res, 200, { ok: true, ...(/^[a-f0-9]{40}$/.test(revision ?? '') ? { revision } : {}) });
  }
  const hostOrigin = `http://127.0.0.1:${port}`, sandboxOrigin = `http://localhost:${port}`;
  if (!alpha && handleMcpSandbox(req, res, { hostOrigin, sandboxOrigin })) return;
  // localhost is reserved for the cross-origin MCP sandbox. Only top-level UI
  // navigation redirects; its API, asset, iframe and socket requests stay denied.
  if (!alpha && req.headers.host === `localhost:${port}` && req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document' && req.headers['sec-fetch-mode'] === 'navigate' && !/^\/(api|mcp|connect|__vite_hmr)(\/|$)/.test(req.url ?? '/')) {
    const redirect = new URL(req.url ?? '/', hostOrigin);
    res.writeHead(307, { location: `${hostOrigin}${redirect.pathname}${redirect.search}` }); res.end(); return;
  }
  if (!alpha && (req.headers.host !== `127.0.0.1:${port}` || !isLocalRequest(req, port))) return json(res, 403, { error: 'This server accepts same-origin local requests only.' });
  res.setHeader('content-security-policy', `frame-src 'self' ${alpha ? '' : sandboxOrigin}; object-src 'none'; base-uri 'self'`);
  try {
    if (req.headers['x-present-visitor'] !== undefined || req.headers['x-present-proof'] !== undefined) {
      if (!guests) throw new AccessError();
      await guests.handle(req, res);
      return;
    }
    if (!alpha && handleGameArt(req, res)) return;
    if (inviteProfile) { await inviteProfile(req, res, async request => { await dispatch(request); }); return; }
    await dispatch(req);
    async function dispatch(req: import('node:http').IncomingMessage) {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    if (privateRoom) {
      const target = privateRoomRedirect(privateRoom, req, url);
      if (target) {
        res.writeHead(307, { location: target, 'cache-control': 'no-store' });
        res.end(); return;
      }
    }
    const personal = !alpha && /^\/api\/room\/([a-f0-9]{24,64})\/personal-view$/.exec(url.pathname);
    if (personal) return await handlePersonalView(req, res, personal[1]);
    if (!alpha && url.pathname === '/api/profile' && req.method === 'GET') return json(res, 200, { profile: 'local', privateRoom: privateRoom?.href });
    if (!alpha && (await instrumentRequest(req, res, hostOrigin) || await localConnections(req, res) || await localRoomLibrary(req, res) || await localTemplates(req, res))) return;
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, service: 'present', version: '0.1.0' });
    if (await handleSceneRequest(req, res) || await handlePlaybook(req, res)) return;
    if (await handleReactiveBenchmark(req, res)) return;
    if (await handleBenchmark(req, res)) return;
    if (await handleRoomRequest(req, res)) return;
    if (await handleAssetRequest(req, res)) return;
    if (handleEmbedRequest(req, res)) return;
    if (await handleWorkRequest(req, res)) return;
    if (await handleProjectRequest(req, res)) return;
    if (await handleActivityRequest(req, res)) return;
    if (await handleMcpRequest(req, res)) return;
    if (await handleAgentRequest(req, res)) return;
    if (await handleMediaRequest(req, res)) return;
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Unknown API route.' });
    if (vite) return vite.middlewares(req, res, () => json(res, 404, { error: 'Not found.' }));
    return serveDist(req, res, url.pathname, join(process.cwd(), 'dist'));
    }
  } catch (error) {
    if (res.headersSent) { res.end(); return; }
    json(res, (error instanceof RoomError || error instanceof AccessError) ? error.status : 500, { error: (error instanceof RoomError || error instanceof AccessError) ? error.message : 'The request could not be completed.' });
  }
});
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.on('upgrade', (req, socket) => {
  const path = (req.url ?? '').split('?')[0];
  const allowed = path === '/connect' || (process.env.NODE_ENV !== 'production' && path === '/__vite_hmr');
  try {
    if (!allowed) throw new Error('Unknown upgrade');
    if (alpha) assertAccessOrigin(req, alpha.origin, true);
    else if (req.headers.host !== `127.0.0.1:${port}` || !isLocalRequest(req, port)) throw new Error('Local upgrade only');
  } catch { socket.destroy(); }
});
const closeSockets = attachRoomSocket(server, port, { getTldrawRoom }, alpha, guests);
let vite: import('vite').ViteDevServer | undefined;
if (process.env.NODE_ENV !== 'production') {
  const { createServer: createVite } = await import('vite');
  vite = await createVite({ server: { middlewareMode: true, allowedHosts: process.env.PRESENT_MANAGED_PREVIEW === '1' ? ['terminal.local'] : [], hmr: { server, path: '/__vite_hmr' } }, appType: 'spa' });
}
const sweep = setInterval(() => {
  sweepExpired();
  void expireRoomRecords().catch(() => console.error('Could not expire private room records. Will retry.'));
}, 5_000);
sweep.unref();
server.listen(port, host, () => console.log(`PRESENT is ready at ${alpha?.origin ?? `http://127.0.0.1:${port}`}`));
async function shutdown() {
  if (closing) return;
  closing = true;
  pauseFollowUps();
  cancelAgentRequests();
  closeVoiceAuthorizations();
  activityEngine.close();
  closeAuthorizedActivities();
  mediaRevocations.close();
  closeWorkJobs();
  closeScenes();
  clearInterval(sweep);
  closeGameArt();
  closeSockets();
  await closeCodexSession();
  await vite?.close();
  const finish = () => { closeRoomStore(); closeRoomRecords(); alpha?.access.close(); writerLease.release(); process.exit(0); };
  server.close(finish);
  setTimeout(() => { server.closeAllConnections(); finish(); }, 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
