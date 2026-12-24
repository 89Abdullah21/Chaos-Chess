import { useEffect, useState } from 'react';
import { useStore } from '../session/store';
import type { VoiceCall } from '../session/voice';
import { HangUpIcon, MicIcon, MicOffIcon, PhoneIcon, XIcon } from './icons';
import { play } from './sound';

export function CallButton({ voice, disabled }: { voice: VoiceCall; disabled: boolean }) {
  const { status } = useStore(voice);
  if (status !== 'off') return null;
  return (
    <button className="btn small call-btn" title="Start a voice call" disabled={disabled} onClick={() => voice.join()}>
      <PhoneIcon size={15} /> Call
    </button>
  );
}

function Clock({ since }: { since: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return <>{`${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}</>;
}

/** Shown only while there is a call, or something to say about one. */
export function VoiceBar({ voice, name }: { voice: VoiceCall; name: string }) {
  const { status, micOn, since, note } = useStore(voice);

  useEffect(() => {
    if (status !== 'incoming') return;
    play(['special']);
    const t = setInterval(() => play(['special']), 3000);
    return () => clearInterval(t);
  }, [status]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => voice.clearNote(), 7000);
    return () => clearTimeout(t);
  }, [note, voice]);

  if (status === 'off' && !note) return null;

  const text =
    status === 'incoming' ? note ?? `${name} is calling`
    : status === 'opening' ? 'Allow your microphone…'
    : status === 'calling' ? `Calling ${name}…`
    : status === 'connecting' ? 'Connecting…'
    : status === 'live' ? (micOn ? `Talking with ${name}` : 'Your mic is off')
    : note;

  return (
    <div className={`card voice-bar voice-${status}`}>
      <span className="voice-text" role="status">
        {status === 'live' && <span className="voice-dot" aria-hidden />}
        <span>{text}</span>
      </span>
      {status === 'live' && (
        <>
          <span className="muted small voice-clock">{since && <Clock since={since} />}</span>
          <button
            className={`icon-btn${micOn ? '' : ' mic-off'}`}
            title={micOn ? 'Turn your mic off' : 'Turn your mic on'}
            aria-label={micOn ? 'Turn your mic off' : 'Turn your mic on'}
            onClick={() => voice.setMic(!micOn)}
          >
            {micOn ? <MicIcon /> : <MicOffIcon />}
          </button>
          <button className="btn danger small" onClick={() => voice.leave()}>
            <HangUpIcon size={16} /> End
          </button>
        </>
      )}
      {status === 'incoming' && (
        <>
          <button className="btn small" onClick={() => voice.leave()}>
            Decline
          </button>
          <button className="btn small answer" onClick={() => voice.join()}>
            <PhoneIcon size={15} /> Answer
          </button>
        </>
      )}
      {(status === 'opening' || status === 'calling' || status === 'connecting') && (
        <button className="btn small" onClick={() => voice.leave()}>
          Cancel
        </button>
      )}
      {status === 'off' && (
        <button className="chat-icon" title="Dismiss" aria-label="Dismiss" onClick={() => voice.clearNote()}>
          <XIcon size={16} />
        </button>
      )}
    </div>
  );
}
