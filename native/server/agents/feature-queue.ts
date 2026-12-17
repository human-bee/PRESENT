import { setTimeout as delay } from 'node:timers/promises';
import { AgentError } from './contract';
import { DestinationBusy, recoverFeatureTurn, sendFeatureRequestToCodex } from './codex';
import { finishFollowUp, queuedFollowUps, readImage, storedRequest, storeFollowUp, type PendingFollowUp } from './dogfood-store';

// Serialize intake per destination so two voice turns cannot interrupt each
// other or replace the session bound to inspect_present_session.
const tails = new Map<string, Promise<void>>();
let closing = false;

export function enqueueFollowUp(job: PendingFollowUp, send = sendFeatureRequestToCodex) {
  const threadId = job.destination.threadId;
  const deliver = async () => {
    try {
      if (closing || storedRequest(job.sessionId, job.requestId)) return;
      const { destination, direct } = job;
      const entry = 'sessionId' in destination ? storedRequest(destination.sessionId, destination.requestId) : undefined;
      if (direct ? ('sessionId' in destination || direct.threadId !== threadId || direct.host !== destination.host)
        : (!entry || entry.receipt.threadId !== threadId || entry.receipt.destination?.host !== destination.host)) {
        throw new AgentError('The exact original destination is unavailable. Nothing was rerouted.', 409);
      }
      const image = readImage(job);
      if (job.dispatching) {
        // After a restart we may already have posted the message. Never replay
        // a turn without knowing the outcome of the first attempt.
        const receipt = await recoverFeatureTurn(threadId, job.requestId, !!image, destination.host);
        if (!receipt) throw new AgentError('Delivery was interrupted. Check the destination before resending.', 409);
        finishFollowUp(job, receipt);
        return;
      }
      while (!closing) {
        try {
          const receipt = await send(job.prompt, image, job.sessionId, job.requestId, {
            ...(direct ? { direct } : { entry: entry! }), beforeDispatch() {
              if (closing) throw new AgentError('The room is restarting.', 503);
              job.dispatching = true;
              storeFollowUp(job);
            },
          });
          if (receipt.threadId !== threadId || !receipt.turnId) throw new AgentError('Codex did not confirm the destination.', 409);
          finishFollowUp(job, receipt);
          return;
        } catch (cause) {
          if (!(cause instanceof DestinationBusy) || job.dispatching) throw cause;
          await delay(5000, undefined, { ref: false });
        }
      }
    } catch (cause) {
      if (closing || storedRequest(job.sessionId, job.requestId)) return;
      const error = cause instanceof AgentError ? cause.message : 'Codex could not confirm delivery. The message is saved.';
      storeFollowUp({ ...job, status: 'failed', error });
    }
  };
  const task = (tails.get(threadId) ?? Promise.resolve()).then(deliver).catch(() => {
    console.error('Could not persist a feature follow-up result. Check the private request store.');
  }).finally(() => { if (tails.get(threadId) === task) tails.delete(threadId); });
  tails.set(threadId, task);
  return task;
}

export function resumeFollowUps() {
  for (const job of queuedFollowUps()) void enqueueFollowUp(job);
}

export function pauseFollowUps() { closing = true; }
