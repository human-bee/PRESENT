import { createSpokenRequest } from './spoken-request';
import { safeVoiceSend } from './context-append';
import { selectedWidgetHint } from '../threads/thread-intent';
import { createThreadConversation } from '../threads/conversation';
import { workspacePost } from '../workspace-actions';
import { inspectSelection } from './request-context';
import { executeLocal, requestView } from './local-action';
import { conversationCall, requiresPersonalMic, validateRoomCall } from '../../shared/action-authority';
import { VOICE_CANVAS_TOOL, type RoomCall } from '../../shared/voice-canvas';
import { claimListener, linkKey } from '../view/device-link';
import { reuseTimer } from './reuse-timer';
import { timerReadback } from './timer-readback';
import type { AgentProvider, ComposerOptions } from '../../shared/agent-models';
import type { CanvasContextProvider } from '../../shared/canvas-commands';
import { microphoneConstraints } from '../media/microphone';
import { controlVideo } from '../widgets/youtube-controls';
import { createAudioInput, type AudioInput } from './audio-input';
import { createCanvasContextSender } from './canvas-context';
import { resolveVoiceCanvas } from './canvas-tool';
import { createCaptionQueue } from './caption-queue';
import { waitForIceGathering } from './ice';
import { createVoiceLifecycle, VoiceFailure, waitAtMost, pauseVoice } from './lifecycle';
import {
  createRealtimeEvents,
  voiceError,
  type RealtimeEnvelope,
  type VoiceSpeech,
  type VoiceMode,
  type VoiceStatus,
  type VoiceTranscript,
} from './realtime-events';

type Session = {
  id: string;
  requested: boolean;
  stopping: boolean;
  drainingCaptions: boolean;
  abort: AbortController;
  pc?: RTCPeerConnection;
  channel?: RTCDataChannel;
  audio?: HTMLAudioElement;
  stream?: MediaStream;
  input?: AudioInput;
  setupTimer?: ReturnType<typeof setTimeout>;
  disconnectTimer?: ReturnType<typeof setTimeout>;
  releaseListener?: () => Promise<void>;
  heartbeat?: ReturnType<typeof setInterval>;
  contextTimer?: ReturnType<typeof setInterval>;
  heartbeatPending?: boolean;
  closed?: () => void;
  events?: ReturnType<typeof createRealtimeEvents>;
  captions: ReturnType<typeof createCaptionQueue>;
};
export type VoiceTransportOptions = {
  visuals?: boolean;
  beforeConnect?: () => Promise<void>;
  roomId: string;
  selfId: string;
  capture: 'personal' | 'shared';
  name: string;
  mode: () => VoiceMode;
  streams: () => MediaStream[];
  context: () => CanvasContextProvider | undefined;
  viewport: () => { x: number; y: number } | undefined;
  contextSourceIds?: () => string[] | undefined;
  generation: () => { provider?: AgentProvider } & ComposerOptions;
  status: (status: VoiceStatus) => void;
  error: (error: string | null) => void;
  record: (id: string, role: VoiceTranscript['role'], text: string, final: boolean) => void;
};
/** HTTP tool failures are results. Lease loss is established separately by heartbeat. */
export async function readVoiceToolResult(response: Response): Promise<Record<string, any>> {
  const result = await response.json();
  if (!response.ok)
    throw new Error(typeof result?.error === 'string' ? result.error : 'The room tool could not finish.');
  return result;
}

export function createVoiceTransport(options: VoiceTransportOptions) {
  const { roomId, selfId, capture, name } = options;
  const safely = (close: () => void) => {
    try {
      close();
    } catch {
      /* Continue releasing the other resources. */
    }
  };
  const ownershipKey = `present:voice-session:${roomId}`;
  let inputMuted = false;
  const applyInputMute = (session: Session) => {
    // The microphone and mixer output belong to this listener. The call owns its remote tracks.
    session.stream?.getAudioTracks().forEach((track) => {
      track.enabled = !inputMuted;
    });
    session.input?.stream.getAudioTracks().forEach((track) => {
      track.enabled = !inputMuted;
    });
  };
  const post = (path: string, body: unknown, signal: AbortSignal, keepalive = false) =>
    fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
      keepalive,
    });
  const stopRemote = async (sessionId: string, signal?: AbortSignal) => {
    const response = await post(
      '/api/voice/stop',
      { roomId, sessionId },
      signal ? AbortSignal.any([signal, AbortSignal.timeout(3000)]) : AbortSignal.timeout(3000),
      true,
    );
    if (!response.ok) throw new VoiceFailure('The previous listener could not be released.', response.status >= 500);
    if (sessionStorage.getItem(ownershipKey) === sessionId) sessionStorage.removeItem(ownershipKey);
  };
  const lifecycle = createVoiceLifecycle<Session>({
    status: options.status,
    error: options.error,
    create: () => {
      const id = crypto.randomUUID();
      const session: Session = {
        id,
        requested: false,
        stopping: false,
        drainingCaptions: true,
        abort: new AbortController(),
        captions: createCaptionQueue(
          async (signal, captionId, role, text) => {
            const response = await post(
              '/api/voice/transcript',
              { roomId, actor: selfId, sessionId: id, arguments: { id: captionId, role, text: text.slice(0, 6000) } },
              signal,
              true,
            );
            if (!response.ok) throw new Error('A final caption could not be saved to the room.');
          },
          (cause) => {
            if (!lifecycle.active || lifecycle.current(session)) options.error(voiceError(cause));
          },
        ),
      };
      return session;
    },
    quiesce: (session) => {
      options.context()?.dogfood?.endVoice(session.id);
      session.stopping = true;
      session.events?.quiesce();
      session.abort.abort();
      clearTimeout(session.setupTimer);
      clearTimeout(session.disconnectTimer);
      clearInterval(session.heartbeat);
      clearInterval(session.contextTimer);
      if (session.pc) {
        session.pc.onconnectionstatechange = null;
        session.pc.ontrack = null;
        session.pc.getReceivers().forEach((receiver) => {
          safely(() => receiver.track?.stop());
        });
      }
      safely(() => session.input?.close());
      session.stream?.getTracks().forEach((track) => {
        track.onended = null;
        safely(() => track.stop());
      });
      if (session.audio) {
        safely(() => session.audio?.pause());
        session.audio.srcObject = null;
      }
      session.events?.flush();
    },
    drain: async (session, graceful) => {
      if (graceful && session.channel?.readyState === 'open') {
        const closed = new Promise<void>((resolve) => {
          session.closed = resolve;
        });
        try {
          session.channel.send(JSON.stringify({ type: 'session.close' }));
          await waitAtMost(closed, 3000);
        } catch {
          /* Closed transports cannot supply more final fragments. */
        }
      }
      session.events?.close();
      session.drainingCaptions = false;
      await session.captions.drain();
    },
    release: async (session) => {
      if (session.channel) {
        session.channel.onopen = null;
        session.channel.onmessage = null;
        session.channel.onclose = null;
        session.channel.onerror = null;
        safely(() => session.channel?.close());
      }
      safely(() => session.pc?.close());
      try {
        if (session.requested) await stopRemote(session.id);
      } finally {
        await session.releaseListener?.();
      }
    },
    connect: async (session) => {
      const current = () => lifecycle.current(session) && !session.stopping;
      const fail = (cause: unknown, retryable = false) =>
        lifecycle.fail(session, cause instanceof VoiceFailure ? cause : new VoiceFailure(voiceError(cause), retryable));
      const send = safeVoiceSend(
        (message: unknown) => {
          if (current() && session.channel?.readyState === 'open') session.channel.send(JSON.stringify(message));
        },
        (message) => options.context()?.notify?.(message),
      );
      const context = createCanvasContextSender({ current, provider: options.context, send });
      const conversation = createThreadConversation({
        context: options.context,
        post: (command) => workspacePost(roomId, command),
        personal: capture === 'personal',
        current,
      });
      // Shared transcripts are canvas records. Keep spoken summaries from the
      // private viewer out of those records, including late caption flushes.
      const spoken = createSpokenRequest();
      let privateOutput = false;
      const privateCaptions = new Set<string>();
      const record = (id: string, role: VoiceTranscript['role'], text: string, final: boolean) => {
        if (!session.drainingCaptions) return;
        if (role === 'assistant' && !final) spoken.reply();
        if (role === 'assistant' && privateOutput) privateCaptions.add(id);
        if (current()) options.record(id, role, text, final);
        if (privateCaptions.has(id)) return;
        if (final && text.trim()) session.captions.append(id, role, text);
      };
      let pageReady: Promise<unknown> | undefined;
      let openedPage: { speechId: string; pageId: string } | undefined;
      const confirmPage = async (pageId: string) => {
        // The local editor broadcasts pages over the sync socket. Its update
        // can arrive after the next HTTP tool call. Retry only the read.
        const signal = AbortSignal.any([session.abort.signal, AbortSignal.timeout(4500)]);
        for (let i = 0; i < 18; i++) {
          if (i) await pauseVoice(Math.min(200, 30 * i), signal);
          const response = await post(
            '/api/room/' + roomId + '/canvas',
            {
              name: 'read_canvas',
              actor: selfId,
              requestId: crypto.randomUUID(),
              args: { pageId },
            },
            signal,
          );
          const data = await response.json();
          if (
            response.ok &&
            data.pageId === pageId &&
            data.shapeCount === 0 &&
            options.context()?.selection?.()?.pageId === pageId
          )
            return;
          if (response.status !== 404) break;
        }
        throw Error(
          'The page opened locally, but I could not confirm a blank active page in the shared room. Check the page menu.',
        );
      };
      const recentCallouts: string[] = [];
      const perform = async (call: RoomCall, callId: string, speech: VoiceSpeech) => {
        session.abort.signal.throwIfAborted();
        if (pageReady) await pageReady;
        const canvas = options.context();
        if (!canvas) throw Error('The canvas is unavailable. Reconnect the room.');
        // Only a verified new page may replace the request-time page within this same utterance.
        if (openedPage?.speechId === speech.id) {
          if (canvas.selection?.()?.pageId !== openedPage.pageId)
            throw Error('The new page is no longer active. Nothing applied.');
          speech = { ...speech, selection: { pageId: openedPage.pageId, selectedIds: [], objects: [] } };
        }
        if (conversationCall(call)) return executeLocal(call, speech, { canvas, conversation });
        const routed = reuseTimer(VOICE_CANVAS_TOOL, call, canvas);
        const view = requestView(canvas, call, speech),
          pageId = view?.pageId;
        const { name: toolName, args, position } = resolveVoiceCanvas(routed, view);
        if (
          [
            'new_page',
            'read_selection',
            'open_instrument',
            'viewport_pin',
            'set_canvas_view',
            'undo_assistant_edit',
            'edit_canvas_selection',
            'edit_native_object',
            'annotate_canvas',
            'file_feature_request',
            'run_codex_app',
          ].includes(toolName)
        ) {
          return executeLocal(call, speech, {
            canvas,
            conversation,
            evidence: recentCallouts,
            onPage: async (id) => {
              pageReady = confirmPage(id);
              try {
                await pageReady;
                openedPage = { speechId: speech.id, pageId: id };
              } finally {
                pageReady = undefined;
              }
              context.publish(true);
            },
          });
        }
        const requestArgs = toolName === 'read_canvas' && pageId && !args.pageId ? { ...args, pageId } : args;
        const still =
          toolName === 'ask_canvas'
            ? await waitAtMost(
                options
                  .context()
                  ?.capture?.('viewport')
                  .catch(() => null) ?? Promise.resolve(null),
                2500,
              )
            : null;
        session.abort.signal.throwIfAborted();
        const response = await post(
          '/api/voice/tool',
          {
            ...options.generation(),
            roomId,
            pageId,
            position,
            canvasImage: still && still.dataUrl.length <= 1500000 ? still.dataUrl : undefined,
            canvasImageCaption: still?.caption,
            selection: view?.selectedIds.slice(0, 4).map((id) => id.replace(/^shape:/, '')) ?? [],
            ...(toolName === 'ask_canvas' && { contextSourceIds: options.contextSourceIds?.() }),
            sessionId: session.id,
            callId,
            actor: selfId,
            name: toolName,
            arguments: requestArgs,
          },
          session.abort.signal,
        );
        const { assistantEdit, ...result } = await readVoiceToolResult(response);
        // Keep private record snapshots in the local editor, outside the model receipt.
        if (
          pageId &&
          (assistantEdit ||
            result.committed ||
            result.shapeIds?.length ||
            result.objectId ||
            result.objectIds?.length ||
            result.updated ||
            result.removed)
        ) {
          options.context()?.rememberServerEdit?.(pageId, assistantEdit);
        }
        session.abort.signal.throwIfAborted();
        if (toolName === 'control_video') return controlVideo(result.videoControl);
        if (toolName === 'native_controls') {
          if (!options.context()?.control) throw new Error('Native controls are unavailable.');
          return options.context()!.control!(result.nativeControl);
        }
        if (toolName === 'read_canvas') {
          const listenerContext = {
            ...(await context.readForTool(args)),
            selectedWidget: selectedWidgetHint(speech?.selection),
          };
          return { listenerContext };
        }
        const ids: unknown[] = Array.isArray(result?.shapeIds)
          ? result.shapeIds
          : Array.isArray(result?.objectIds)
            ? result.objectIds
            : typeof result?.objectId === 'string'
              ? [result.objectId]
              : [];
        const createdIds = ids.filter((id): id is string => typeof id === 'string');
        if (createdIds.length) options.context()?.reveal?.(createdIds);
        if (toolName === 'ask_canvas') {
          await pauseVoice(250, session.abort.signal);
          session.abort.signal.throwIfAborted();
          return { ...result, visualCheck: await context.readForTool({ includeImage: true, scope: 'viewport' }) };
        }
        return result;
      };
      let latest: VoiceSpeech | undefined;
      const receipts = new Map<string, { fingerprint: string; result: Promise<unknown> }>();
      // Report the actual private result, including early selection failures.
      const reportFollowup = (args: RoomCall, receipt: unknown) => {
        if (
          !current() ||
          args.action !== 'followup' ||
          !receipt ||
          typeof receipt !== 'object' ||
          !('message' in receipt) ||
          typeof receipt.message !== 'string'
        )
          return;
        options.context()?.notify?.(receipt.message);
        if (args.delivery !== 'send') return;
        const verified =
          'status' in receipt &&
          receipt.status === 'delivered' &&
          'verified' in receipt &&
          receipt.verified === true &&
          'deliveryReceipt' in receipt;
        send({
          type: 'session.thinking.append',
          delegation_id: null,
          content:
            'repeat' in receipt && receipt.repeat
              ? 'Private result: retry only. No new submission. Describe the previous attempt using its recorded receipt.'
              : verified
                ? 'Private result: Codex verified the exact user message and turn. Confirm delivery once. Do not resend.'
                : 'Private result: no verified send receipt. Never announce delivery. Use this tool result for the exact status.',
        });
      };
      const dispatch = async (args: RoomCall, callId: string, speech: VoiceSpeech) => {
        const canvas = options.context(),
          action = args.action;
        const personal = conversationCall(args);
        if (personal) privateOutput = true;
        if (capture !== 'personal' && requiresPersonalMic(args))
          throw Error('Shared room audio cannot authorize this action. Switch to the personal microphone.');
        const isCurrent = () => current() && latest?.id === speech.id;
        const run = () => {
          if (args.action !== 'followup' || args.delivery !== 'send') return perform(args, callId, speech);
          // Include exact links spoken in earlier captions. The agent has already
          // chosen the action. The conversation checks target, draft and receipt.
          return conversation(spoken.complete(speech), args, isCurrent);
        };
        // Viewer data and verification receipts never enter shared traces.
        if (personal) {
          const receipt = await run();
          // An already-dispatched send has a call-ID-bound outcome. Late caption
          // fragments cannot undo a committed turn or turn its receipt into a
          // failure. Keep stale private reads suppressed on a new utterance.
          const sendResult = args.action === 'followup' && args.delivery === 'send';
          if (!current() || !options.context()?.workspace || (!sendResult && latest?.id !== speech.id))
            return { status: 'unavailable', message: 'The request changed. Check the private widget for the result.' };
          return receipt;
        }
        const result =
          canvas?.dogfood && speech.text
            ? await canvas.dogfood.track(
                {
                  sessionId: session.id,
                  command: speech.text,
                  callId,
                  action,
                  args,
                  ...(speech.selection &&
                    (action === 'edit' || action === 'batch_edit') && { selectedIds: speech.selection.selectedIds }),
                },
                run,
              )
            : await run();
        if (action === 'timer' && args.timerCommand === 'status') {
          session.abort.signal.throwIfAborted();
          return timerReadback(result, {
            roomId,
            context: options.context(),
            storage: sessionStorage,
            checkExpiry: options.mode() === 'conversation' && !!speech.text && args.checkExpiry === true,
          });
        }
        if (
          action !== 'feature_request' &&
          result &&
          typeof result === 'object' &&
          'message' in result &&
          typeof result.message === 'string' &&
          ([
            'new_page',
            'read_selection',
            'edit',
            'batch_edit',
            'undo_edit',
            'view',
            'pin',
            'unpin',
            'resize_pin',
            'timer',
            'annotate',
          ].includes(action) ||
            'discrepancies' in result)
        )
          canvas?.notify?.(result.message);
        return result;
      };
      const execute = (
        tool: string,
        raw: Record<string, unknown>,
        callId: string,
        speech?: VoiceSpeech,
        placement?: VoiceSpeech,
      ) => {
        if (tool !== VOICE_CANVAS_TOOL) throw Error('Unknown delegation. Use the room_canvas tool.');
        const call = validateRoomCall(raw);
        const request = speech ?? placement;
        if (!request) throw Error('Missing voice turn. Nothing changed.');
        const key = JSON.stringify([
          request.id,
          call.action === 'new_page' ? 'new_page' : call.action === 'followup' ? [call.action, call.delivery] : call,
        ]);
        const prior = receipts.get(key);
        const fingerprint = JSON.stringify(call);
        if (prior) {
          if (prior.fingerprint !== fingerprint)
            throw Error(
              'Another action was already requested for this turn. Check the original receipt before retrying.',
            );
          return prior.result;
        }
        if (receipts.size >= 1000) throw Error('Start a fresh listener to continue.');
        spoken.consume(request);
        const result = dispatch(call, callId, request).then(
          (receipt) => {
            reportFollowup(call, receipt);
            return receipt;
          },
          (error) => {
            if (call.action !== 'followup' || call.delivery !== 'send') throw error;
            const blocked = { status: 'unavailable', verified: false, message: voiceError(error) };
            reportFollowup(call, blocked);
            return blocked;
          },
        );
        receipts.set(key, { fingerprint, result });
        return result;
      };
      const events = createRealtimeEvents({
        sessionId: session.id,
        current: () => current() || (session.stopping && session.drainingCaptions),
        mode: options.mode,
        send,
        record,
        status: (status) => {
          if (current()) options.status(status);
        },
        error: (cause) => fail(cause),
        warning: (message) => {
          if (current()) {
            if (message.includes('context update was skipped')) options.context()?.notify?.(message);
            else options.error(message);
          }
        },
        execute,
        selection: () => {
          context.publish(true);
          return inspectSelection(options.context());
        },
        onInput: (speech) => {
          if (speech.id !== latest?.id) privateOutput = !!selectedWidgetHint(speech.selection);
          spoken.observe(speech);
          latest = speech;
        },
      });
      session.events = events;
      try {
        await options.beforeConnect?.();
        if (!current()) return;
        if (!navigator.mediaDevices?.getUserMedia)
          throw new Error('Voice needs a secure browser connection and a microphone.');
        const key = capture === 'personal' && linkKey(roomId);
        if (key) {
          const release = await claimListener(roomId, key, session.id, session.abort.signal, () => {
            if (current()) void lifecycle.stop();
          });
          if (!current()) {
            await release();
            return;
          }
          session.releaseListener = release;
        }
        const constraints = await microphoneConstraints();
        if (!current()) return;
        const stream = await navigator.mediaDevices.getUserMedia({ audio: constraints, video: false });
        if (!current()) {
          stream.getTracks().forEach((track) => {
            track.stop();
          });
          return;
        }
        session.stream = stream;
        applyInputMute(session);
        session.setupTimer = setTimeout(() => fail(new Error('Voice took too long to connect.'), true), 30000);
        const pc = new RTCPeerConnection();
        session.pc = pc;
        const audio = new Audio();
        audio.autoplay = true;
        audio.muted = options.mode() !== 'conversation';
        session.audio = audio;
        pc.ontrack = (event) => {
          if (!current()) {
            event.track.stop();
            return;
          }
          audio.srcObject = event.streams[0] || new MediaStream([event.track]);
          if (!audio.muted)
            void audio.play().catch(() => {
              if (current())
                options.error('Your browser paused voice playback. Allow audio for this page, then reconnect.');
            });
        };
        for (const track of stream.getAudioTracks())
          track.onended = () => fail(new Error('Microphone access ended. Start voice to reconnect.'));
        session.input = createAudioInput(stream);
        session.input.update(capture === 'shared' ? options.streams() : []);
        session.input.stream.getAudioTracks().forEach((track) => {
          track.enabled = !inputMuted;
        });
        await session.input.ready;
        if (!current()) return;
        for (const track of session.input.stream.getAudioTracks()) pc.addTrack(track, session.input.stream);
        pc.onconnectionstatechange = () => {
          if (!current()) return;
          if (pc.connectionState === 'failed' || pc.connectionState === 'closed')
            fail(new Error('Voice disconnected.'), true);
          if (pc.connectionState === 'disconnected' && !session.disconnectTimer)
            session.disconnectTimer = setTimeout(() => fail(new Error('Voice disconnected.'), true), 8000);
          if (pc.connectionState === 'connected') {
            clearTimeout(session.disconnectTimer);
            session.disconnectTimer = undefined;
          }
        };
        const channel = pc.createDataChannel('oai-events');
        session.channel = channel;
        channel.onclose = () => {
          session.closed?.();
          if (current()) fail(new Error('Voice disconnected.'), true);
        };
        channel.onerror = () => {
          if (current()) fail(new Error('The voice data connection failed.'), true);
        };
        channel.onmessage = (message) => {
          let event: RealtimeEnvelope;
          try {
            event = JSON.parse(String(message.data)) as RealtimeEnvelope;
          } catch {
            return;
          }
          if (!event || typeof event.type !== 'string') return;
          if (event.type === 'session.closed') {
            events.flush();
            session.closed?.();
            if (current()) fail(new Error('The voice session ended.'), true);
            return;
          }
          if (event.type === 'session.started' && current()) {
            options.context()?.dogfood?.startVoice(session.id);
            clearTimeout(session.setupTimer);
            options.error(null);
            context.publish();
            clearInterval(session.contextTimer);
            session.contextTimer = setInterval(context.publish, 1500);
          }
          void events(event).catch((cause) => fail(cause));
        };
        const offer = await pc.createOffer();
        if (!current()) return;
        await pc.setLocalDescription(offer);
        if (!current()) return;
        await waitForIceGathering(pc, session.abort.signal);
        if (!current()) return;
        const sdp = pc.localDescription?.sdp;
        if (!sdp) throw new Error('The browser did not produce a voice connection offer.');
        const query = new URLSearchParams({
          roomId,
          actor: selfId,
          sessionId: session.id,
          capture,
          name,
          mode: options.mode(),
        });
        if (options.visuals) query.set('visuals', 'yes');
        const viewport = options.viewport();
        if (viewport) query.set('viewport', JSON.stringify(viewport));
        const previousSession = sessionStorage.getItem(ownershipKey);
        if (previousSession && previousSession !== session.id) await stopRemote(previousSession, session.abort.signal);
        if (!current()) return;
        sessionStorage.setItem(ownershipKey, session.id);
        session.requested = true;
        const response = await fetch(`/api/voice/session?${query}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: sdp,
          signal: session.abort.signal,
        });
        const answer = await response.text();
        if (!response.ok) {
          let detail = 'Voice could not connect.';
          try {
            detail = (JSON.parse(answer) as { error?: string }).error || detail;
          } catch {
            /* Do not display upstream HTML. */
          }
          throw new VoiceFailure(detail, response.status >= 500 || response.status === 429);
        }
        if (!current()) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: answer });
        if (!current()) return;
        session.heartbeat = setInterval(() => {
          if (!current() || session.heartbeatPending) return;
          session.heartbeatPending = true;
          void post(
            '/api/voice/heartbeat',
            { roomId, sessionId: session.id },
            AbortSignal.any([session.abort.signal, AbortSignal.timeout(10000)]),
          )
            .then(async (response) => {
              if (response.ok) return;
              const result = await response.json().catch(() => ({}));
              throw new VoiceFailure(
                typeof result.error === 'string' ? result.error : 'The voice listener lease expired.',
                response.status === 410 || response.status >= 500,
              );
            })
            .catch((cause) =>
              fail(cause, cause instanceof TypeError || (cause instanceof Error && cause.name === 'TimeoutError')),
            )
            .finally(() => {
              session.heartbeatPending = false;
            });
        }, 20000);
      } catch (cause) {
        fail(cause, cause instanceof TypeError || (cause instanceof Error && cause.name === 'TimeoutError'));
      }
    },
  });
  return {
    start: () => {
      if (!selfId) {
        options.error('Wait for your room to connect before starting voice.');
        return;
      }
      lifecycle.start();
    },
    stop: () => lifecycle.stop(),
    dispose: () => lifecycle.stop(false),
    snapshot: lifecycle.snapshot,
    setInputMuted(muted: boolean) {
      if (inputMuted === muted) return;
      inputMuted = muted;
      const session = lifecycle.active;
      if (session) applyInputMute(session);
    },
    updateInput() {
      const session = lifecycle.active;
      if (session) session.input?.update(capture === 'shared' ? options.streams() : []);
    },
    updateMode() {
      const session = lifecycle.active;
      if (!session) return;
      if (session.audio) {
        session.audio.muted = options.mode() !== 'conversation';
        if (!session.audio.muted)
          void session.audio.play().catch(() => {
            if (lifecycle.current(session))
              options.error('Your browser paused voice playback. Allow audio for this page, then reconnect.');
          });
      }
      if (session.channel?.readyState === 'open')
        safeVoiceSend(
          (msg) => session.channel?.send(JSON.stringify(msg)),
          (message) => options.context()?.notify?.(message),
        )({
          type: 'session.instructions.append',
          delegation_id: null,
          content:
            options.mode() === 'ambient'
              ? 'From now on, do not speak aloud. Keep delegating according to the active room rules.'
              : 'From now on, speak a short confirmation of direct requests when a tool succeeds. Never volunteer timer updates. Only report expiry for a fresh timer question with completion="verified_once". Continue to assist silently in other conversation.',
        });
    },
  };
}
