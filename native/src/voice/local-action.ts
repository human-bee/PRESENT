import type { CanvasContextProvider } from '../../shared/canvas-commands';
import { appRequestSchema } from '../../shared/codex-apps';
import { conversationCall } from '../../shared/action-authority';
import type { RoomCall } from '../../shared/voice-canvas';
import type { createThreadConversation } from '../threads/conversation';
import { readCanvasView } from './canvas-context';
import { resolveVoiceCanvas, voiceFeaturePlan } from './canvas-tool';
import { selectionResult } from './request-context';
import type { VoiceSpeech } from './realtime-events';

type Local = {
  canvas: CanvasContextProvider;
  conversation: ReturnType<typeof createThreadConversation>;
  evidence?: string[];
  onPage?: (pageId: string) => Promise<void>;
};
export function requestView(canvas: CanvasContextProvider, call: RoomCall, speech: VoiceSpeech) {
  const selection = speech.selection;
  const view = readCanvasView(canvas, [...(selection?.selectedIds ?? []), ...(call.target ? [call.target] : [])]);
  if (selection && view && selection.pageId !== view.pageId)
    throw Error('The canvas page changed during the request. Nothing changed.');
  if (view && selection !== undefined) view.selectedIds = selection?.selectedIds ?? [];
  return view;
}
// Used after model planning, never as a transcript listener.
export async function executeLocal(call: RoomCall, speech: VoiceSpeech, options: Local): Promise<unknown> {
  const { canvas, conversation, evidence, onPage } = options;
  if (conversationCall(call)) return conversation(speech, call);
  const selection = speech.selection;
  const view = requestView(canvas, call, speech);
  const { name, args } = resolveVoiceCanvas(call, view);
  switch (name) {
    case 'new_page': {
      if (!canvas.openPage) break;
      const result = canvas.openPage();
      await onPage?.(result.pageId);
      return result;
    }
    case 'read_selection':
      return selectionResult(selection ?? null);
    case 'read_canvas':
      return selection?.selectedIds.length
        ? selectionResult(selection)
        : { status: 'read', view, message: 'Canvas inspected.' };
    case 'open_instrument':
      if (canvas.openInstrument) return canvas.openInstrument(args.instrument);
      break;
    case 'viewport_pin': {
      if (!canvas.control) break;
      if (args.command === 'resize_pin' || args.ids) return canvas.control(args);
      if (!selection) throw Error('The original selection was unavailable. Select the target again.');
      let ids = selection.selectedIds;
      if (args.targetType === 'timer') {
        const timers = new Set(canvas.timers?.().map((t) => t.id));
        ids = ids.filter((id) => timers.has(id));
        if (ids.length > 1) throw Error('Select one timer or give its exact ID.');
      }
      return canvas.control({ ...args, ids });
    }
    case 'set_canvas_view':
      if (canvas.setView) return canvas.setView(args.command);
      break;
    case 'undo_assistant_edit': {
      if (!canvas.undoEdit) break;
      const result = canvas.undoEdit();
      if (evidence && result.status === 'verified') evidence.length = 0;
      return result;
    }
    case 'edit_canvas_selection':
      if (canvas.editSelection) return canvas.editSelection(args, selection);
      break;
    case 'edit_native_object': {
      if (!canvas.editObject) break;
      if (!args.target && args.targetType !== 'timer') {
        if (selection?.selectedIds.length !== 1) throw Error('Select one object or supply an exact target.');
        return canvas.editObject({ ...args, target: selection.selectedIds[0] });
      }
      return canvas.editObject(args);
    }
    case 'annotate_canvas': {
      if (!canvas.annotate) break;
      const r = canvas.annotate(args.callouts);
      evidence?.splice(0, evidence.length, ...r.annotationIds, ...r.targetIds);
      return r;
    }
    case 'file_feature_request': {
      if (!canvas.fileFeatureRequest) break;
      const request = voiceFeaturePlan(args, speech.text, selection);
      return canvas.fileFeatureRequest(
        request,
        request.image && !request.callouts && evidence?.length ? [...evidence] : undefined,
        selection ?? null,
      );
    }
    case 'run_codex_app':
      if (canvas.runCodexApp) return canvas.runCodexApp(appRequestSchema.parse(args));
      break;
  }
  throw Error('This view cannot perform ' + name + '. Open the editable room.');
}
