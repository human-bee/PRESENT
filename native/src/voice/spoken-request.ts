import type { VoiceSpeech } from './realtime-events';

// A request can span several captions. Preserve explicit links and selection
// across those fragments without reinterpreting the words as an operation.
export function createSpokenRequest() {
  let parts: VoiceSpeech[] = [];
  let consumed: string | undefined;
  return {
    observe(speech: VoiceSpeech) {
      const previous = parts.at(-1);
      if (previous?.id === speech.id) {
        parts[parts.length - 1] = speech;
        return;
      }
      if (previous && (previous.id === consumed || speech.at - previous.at > 30000)) parts = [];
      parts.push(speech);
    },
    reply() {
      consumed = parts.at(-1)?.id;
    },
    consume(speech: VoiceSpeech) {
      consumed = speech.id;
    },
    complete(speech: VoiceSpeech): VoiceSpeech {
      const latest = parts.at(-1);
      if (!speech.text.trim() || speech.id !== latest?.id || speech.text !== latest.text)
        throw Error('The current voice instruction changed or is missing. Nothing submitted.');
      if (
        parts.some(
          (t) =>
            t.selection?.pageId !== speech.selection?.pageId ||
            JSON.stringify(t.selection?.selectedIds) !== JSON.stringify(speech.selection?.selectedIds),
        )
      )
        throw Error('The selection changed during the request. Which object did you mean? Nothing submitted.');
      return {
        ...speech,
        text: parts
          .map((t) => t.text.trim())
          .join(' ')
          .trim(),
      };
    },
  };
}
