const transcriptionBudgetMs = 2500;

/** Check only the literal-write utterance, in memory, with the room listener's cancellation. */
export async function transcribeDictation(encoded: string, signal?: AbortSignal) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 48 || bytes.length > 290000 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 16) !== 'WAVEfmt ' || bytes.readUInt32LE(24) !== 16000 ||
      bytes.readUInt16LE(22) !== 1 || bytes.readUInt16LE(34) !== 16 || bytes.readUInt32LE(40) !== bytes.length - 44) return;
  const timeout = AbortSignal.timeout(transcriptionBudgetMs);
  const body = new FormData();
  body.set('model', 'gpt-transcribe');
  body.set('file', new Blob([new Uint8Array(bytes)], { type: 'audio/wav' }), 'dictation.wav');
  try {
    const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}` }, body,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) return;
    const result: unknown = await response.json();
    if (result && typeof result === 'object' && 'text' in result && typeof result.text === 'string') return result.text.slice(0, 3000);
  } catch { signal?.throwIfAborted(); }
}
