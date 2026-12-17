import { z } from 'zod';
import { createHash } from 'node:crypto';
import { evidenceQuerySchema, inboxQuerySchema, sessionScopeSchema } from '../../shared/dogfood';
import { codexHost, formatFeatureRequest, requestTitle, sendFeatureRequestSchema, type CodexFeatureReceipt } from '../../shared/feature-request';
import { checkCodexFix, resolveCodexThread, sendFeatureRequestToCodex, verifyCodexFeature } from './codex';
import { enqueueFollowUp } from './feature-queue';
import { unavailableCheck } from './feature-threads';
import { AgentError } from './contract';
import { ownedHistory, pendingFollowUp, readImage, readyFix, recordFix, recordLiveUpdate, requireSession, storedRequest, storeFollowUp, storeSubmission, type PendingFollowUp } from './dogfood-store';

const receipts = new Map<string, { digest: string; result: Promise<CodexFeatureReceipt> }>();

function checkDirectRoom(roomId: string) {
  const approved = process.env.PRESENT_PRIVATE_ROOM_URL;
  if (approved && new URL(approved).pathname !== '/r/' + roomId) throw new AgentError('Open the private PRESENT room to check a Codex link.', 403);
}

export async function verifyExactThread(raw: unknown, resolve = resolveCodexThread) {
  const input = sessionScopeSchema.extend({ threadId: z.uuid(), host: codexHost.optional() }).strict().safeParse(raw);
  if (!input.success) throw new AgentError('Provide one complete Codex thread ID.', 400);
  checkDirectRoom(input.data.roomId);
  requireSession(input.data, 'if-present');
  return (await resolve(input.data.threadId, input.data.host)).check;
}

export async function submitFeatureRequest(raw: unknown, origin: string, send = sendFeatureRequestToCodex, resolve = resolveCodexThread) {
  const parsed = sendFeatureRequestSchema.safeParse(raw);
  if (!parsed.success) throw new AgentError('Provide the session, written request and a valid screenshot for a voice report.', 400);
  const { roomId, sessionId, requestId, text, title, image, includeRoom, trace, followUpTo, directThread, ownerKey } = parsed.data;
  if (image) {
    const bytes = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
    const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const jpeg = bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'));
    if (image.startsWith('data:image/png') ? !png : !jpeg) throw new AgentError('The screenshot could not be read.', 400);
  }
  requireSession(parsed.data, true);
  const key = sessionId + '/' + requestId;
  const prompt = formatFeatureRequest(text, includeRoom ? new URL('/r/' + roomId, origin).href : undefined, { requestId, sessionId, trace });
  const digest = createHash('sha256').update(JSON.stringify([prompt, image, ...(followUpTo ? [followUpTo] : []), ...(directThread ? [directThread] : []), ...(title ? [title] : [])])).digest('hex');
  const prior = receipts.get(key);
  const saved = storedRequest(sessionId, requestId);
  if (prior || saved) {
    if ((prior ?? saved)?.digest !== digest) throw new AgentError('This request already has different content.', 409);
    return prior ? prior.result : saved!.receipt;
  }
  const existing = pendingFollowUp(sessionId, requestId);
  if (existing) {
    if (existing.digest !== digest) throw new AgentError('The saved follow-up has different content or a different destination.', 409);
    return { status: existing.status, destination: existing.destination, error: existing.error };
  }
  if (parsed.data.live) recordLiveUpdate({ roomId, sessionId, ownerKey: parsed.data.ownerKey,
    sequence: 1, observed: trace?.after, event: trace });
  if (directThread) {
    checkDirectRoom(roomId);
    const { direct, check } = await resolve(directThread.threadId, directThread.host);
    if (!direct || check.status !== 'verified' || check.threadId !== directThread.threadId || check.host !== directThread.host ||
        direct.threadId !== directThread.threadId || direct.host !== directThread.host) {
      throw new AgentError(check.status === 'verified' ? 'The destination did not match. Nothing was sent.' : check.message, 409);
    }
    // A simultaneous retry may have finished verification while we waited.
    const raced = pendingFollowUp(sessionId, requestId);
    const delivered = storedRequest(sessionId, requestId);
    if (delivered || raced) {
      if ((delivered ?? raced)?.digest !== digest) throw new AgentError('This request already has a different destination.', 409);
      return delivered?.receipt ?? { status: raced!.status, destination: raced!.destination, error: raced!.error };
    }
    const destination = { threadId: direct.threadId, host: direct.host, title: check.name || direct.threadId };
    const job: PendingFollowUp = { sessionId, requestId, text, title, trace, digest, submittedAt: Date.now(),
      destination, direct, status: 'queued', prompt };
    storeFollowUp(job, image);
    void enqueueFollowUp(job, send);
    return { status: job.status, destination };
  }
  if (followUpTo) {
    requireSession({ roomId, ownerKey, sessionId: followUpTo.sessionId });
    const parent = storedRequest(followUpTo.sessionId, followUpTo.requestId);
    if (!parent) throw new AgentError('The original request has no Codex receipt in this room.', 404);
    const destination = { ...followUpTo, threadId: parent.receipt.threadId, host: parent.receipt.destination?.host,
      title: parent.receipt.destination?.title || parent.title || requestTitle(parent.text) };
    const job: PendingFollowUp = { sessionId, requestId, text, title, trace, digest, submittedAt: Date.now(),
      destination, status: 'queued', prompt: 'Follow-up to PRESENT request ' + parent.requestId + '\n\n' + prompt };
    storeFollowUp(job, image);
    void enqueueFollowUp(job, send);
    return { status: job.status, destination };
  }
  const result = send(prompt, image, sessionId, requestId).then(receipt => {
    storeSubmission({ requestId, sessionId, digest, text, title, submittedAt: Date.now(), receipt, trace }, image);
    return receipt;
  });
  receipts.set(key, { digest, result });
  try { return await result; }
  finally { receipts.delete(key); }
}

export function getFeatureHistory(raw: unknown) {
  const parsed = inboxQuerySchema.omit({ requests: true }).strict().safeParse(raw);
  if (!parsed.success) throw new AgentError('This browser and room are required to read requests.', 400);
  return ownedHistory(parsed.data);
}

export async function verifyFeatureRequests(raw: unknown, verify = verifyCodexFeature) {
  const parsed = inboxQuerySchema.strict().safeParse(raw);
  if (!parsed.success) throw new AgentError('Supply the original request references.', 400);
  const { roomId, ownerKey, requests } = parsed.data;
  const results = [];
  for (const ref of requests) {
    requireSession({ roomId, ownerKey, sessionId: ref.sessionId });
    const entry = storedRequest(ref.sessionId, ref.requestId);
    const check = entry ? await verify(entry) : unavailableCheck('No saved submission receipt is available for this request.');
    results.push({ ...ref, check });
  }
  return results;
}

export async function getRetestStatus(raw: unknown, check = checkCodexFix) {
  const parsed = inboxQuerySchema.safeParse(raw);
  if (!parsed.success) throw new AgentError('Supply the original request IDs.', 400);
  const { roomId, ownerKey, requests } = parsed.data;
  const entries = requests.map(({ sessionId, requestId }) => {
    requireSession({ roomId, ownerKey, sessionId });
    return storedRequest(sessionId, requestId);
  });
  return Promise.all(entries.map(async entry => {
    if (!entry) return { unavailable: true };
    const { sessionId, requestId, receipt } = entry;
    let fix = readyFix(entry);
    if (!fix) {
      try {
        const summary = await check(receipt.threadId, receipt.turnId, requestId, receipt.destination?.host);
        if (summary) fix = recordFix(entry, receipt.threadId, summary);
      } catch { return { sessionId, requestId, unavailable: true }; }
    }
    return { sessionId, requestId, threadId: receipt.threadId, fix };
  }));
}

export function evidenceForRequest(raw: unknown) {
  const parsed = evidenceQuerySchema.safeParse(raw);
  if (!parsed.success) throw new AgentError('Invalid feature request reference.', 400);
  requireSession(parsed.data);
  const entry = storedRequest(parsed.data.sessionId, parsed.data.requestId);
  if (!entry) throw new AgentError('The original feature request is unavailable.', 404);
  return { trace: entry.trace, image: readImage(entry), receipt: entry.receipt, text: entry.text, submittedAt: entry.submittedAt };
}
