const sampleRate = 16000;
const maxBlocks = 90;
type Block = { samples: Int16Array; voiced: boolean; at: number };

function wavBase64(blocks: Block[]) {
  const size = blocks.reduce((size, block) => size + block.samples.byteLength, 0);
  const bytes = new Uint8Array(44 + size), view = new DataView(bytes.buffer);
  const label = (text: string, offset: number) => bytes.set(new TextEncoder().encode(text), offset);
  label('RIFF', 0); view.setUint32(4, 36 + size, true);
  label('WAVEfmt ', 8); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  label('data', 36); view.setUint32(40, size, true);
  let offset = 44;
  for (const block of blocks) for (const sample of block.samples) { view.setInt16(offset, sample, true); offset += 2; }
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(chunks.join(''));
}

/** A private, volatile buffer of the already-selected personal microphone. */
export function bufferDictation(stream: MediaStream) {
  if (typeof AudioWorkletNode === 'undefined' || typeof AudioContext === 'undefined') return;
  let context: AudioContext;
  try { context = new AudioContext({ sampleRate }); } catch { return; }
  if (!context.audioWorklet) { void context.close().catch(() => {}); return; }
  const blocks: Block[] = [];
  let closed = false;
  void context.audioWorklet.addModule('/voice-dictation.js').then(async () => {
    if (closed) return;
    const source = context.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(context, 'present-dictation');
    const silent = context.createGain();
    silent.gain.value = 0;
    tap.port.onmessage = (event: MessageEvent<Omit<Block, 'at'>>) => {
      if (closed) return;
      blocks.push({ ...event.data, at: performance.now() });
      if (blocks.length > maxBlocks) blocks.shift();
    };
    source.connect(tap).connect(silent).connect(context.destination);
    await context.resume();
  }).catch(() => { if (!closed) void context.close().catch(() => {}); });
  return {
    read(captionAt: number) {
      let end = blocks.length - 1;
      while (end >= 0 && (!blocks[end].voiced || blocks[end].at > captionAt + 300)) end--;
      if (closed || end < 0 || captionAt - blocks[end].at > 2500) return;
      let start = end, silence = 0;
      for (let i = end - 1; i >= 0 && silence < 7; i--) {
        if (blocks[i].voiced) { start = i; silence = 0; }
        else silence++;
      }
      return wavBase64(blocks.slice(Math.max(start - 2, 0), end + 2));
    },
    close() { closed = true; blocks.length = 0; void context.close().catch(() => {}); },
  };
}
