import type { VoiceDeps } from './voiceLink';

/** This player's microphone in a voice chat, and whether they want it on. */
export class Mic {
  stream: MediaStream | null = null;
  asking = false;
  private on = true;
  private round = 0;

  constructor(
    private deps: VoiceDeps,
    /** The microphone went away by itself: unplugged, or taken back by the browser. */
    private lost: () => void,
  ) {}

  /** Ask for the microphone. The answer: null once it is open, why not if it is not, or undefined if nobody is waiting any more. */
  async open(): Promise<string | null | undefined> {
    const round = ++this.round;
    this.asking = true;
    let stream: MediaStream;
    try {
      stream = await this.deps.mic();
    } catch (e) {
      if (round !== this.round) return undefined;
      this.asking = false;
      return micProblem(e);
    }
    if (round !== this.round) {
      stop(stream);
      return undefined;
    }
    this.asking = false;
    this.stream = stream;
    for (const t of stream.getAudioTracks()) {
      t.onended = () => {
        if (this.stream !== stream) return;
        stop(stream);
        this.stream = null;
        this.lost();
      };
    }
    this.set(this.on);
    return null;
  }

  /** Also kept for a microphone that is still being asked for. */
  set(on: boolean) {
    this.on = on;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = on));
  }

  close() {
    this.round++;
    this.asking = false;
    this.on = true;
    if (this.stream) stop(this.stream);
    this.stream = null;
  }
}

function stop(stream: MediaStream) {
  stream.getTracks().forEach((t) => t.stop());
}

function micProblem(e: unknown): string {
  switch ((e as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Your microphone is blocked, so you can only listen. Allow it in the browser’s site settings, then press Mic.';
    case 'NotFoundError':
      return 'No microphone was found, so you can only listen.';
    case 'NotReadableError':
      return 'Another app is using your microphone, so you can only listen. Close it, then press Mic.';
    default:
      return 'This browser can’t use a microphone here, so you can only listen.';
  }
}

export const MIC_LOST = 'Your microphone was disconnected. Press Mic to try again.';
