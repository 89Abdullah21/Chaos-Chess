// Runs on the browser's sound thread. While asked to, it hands the microphone's
// sound to the page in chunks (see src/voice/relayAudio.ts). The rest of the
// time it sends a tick four times a second, which keeps the call's timing going
// in a tab that is not on screen. It is a plain file of its own because the
// site's security rules only load sound code that way.
const CHUNK = 960;
const BEAT = Math.round(sampleRate / 4);

class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.chunk = new Float32Array(CHUNK);
    this.filled = 0;
    this.quiet = 0;
    this.port.onmessage = (e) => {
      this.on = e.data === true;
      this.filled = 0;
    };
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (!this.on || !input) {
      this.quiet += 128;
      if (this.quiet >= BEAT) {
        this.quiet = 0;
        this.port.postMessage(0);
      }
      return true;
    }
    let at = 0;
    while (at < input.length) {
      const n = Math.min(CHUNK - this.filled, input.length - at);
      this.chunk.set(input.subarray(at, at + n), this.filled);
      this.filled += n;
      at += n;
      if (this.filled === CHUNK) {
        this.port.postMessage(this.chunk, [this.chunk.buffer]);
        this.chunk = new Float32Array(CHUNK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
