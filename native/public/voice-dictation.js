class VoiceDictationProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(1600);
    this.offset = 0;
    this.energy = 0;
  }

  process(inputs) {
    for (const sample of inputs[0]?.[0] ?? []) {
      this.energy += sample * sample;
      this.block[this.offset++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.offset === this.block.length) {
        const samples = this.block;
        this.port.postMessage({ samples, voiced: this.energy / samples.length > .000018 }, [samples.buffer]);
        this.block = new Int16Array(1600);
        this.offset = 0;
        this.energy = 0;
      }
    }
    return true;
  }
}
registerProcessor('present-dictation', VoiceDictationProcessor);
