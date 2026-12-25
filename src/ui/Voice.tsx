import { useEffect, useRef, useState } from 'react';
import type { P4 } from '../engine4/engine4';
import type { Seat4 } from '../net/protocol';
import type { GroupCall } from '../session/groupCall';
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

function MicButton({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const label = on ? 'Turn your mic off' : 'Turn your mic on';
  return (
    <button className={`icon-btn${on ? '' : ' mic-off'}`} title={label} aria-label={label} onClick={() => onChange(!on)}>
      {on ? <MicIcon /> : <MicOffIcon />}
    </button>
  );
}

/** Shown while the sound takes the slower route, so the short delay is no surprise. */
function RelayTag() {
  return (
    <span className="pill voice-via" title="Your networks can’t connect directly, so this call goes through a relay. Expect a short delay.">
      Relay
    </span>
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
  const { status, micOn, since, path, note } = useStore(voice);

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
    : status === 'live' ? (!path ? 'Reconnecting…' : micOn ? `Talking with ${name}` : 'Your mic is off')
    : note;

  return (
    <div className={`card voice-bar voice-${status}`}>
      <span className="voice-text" role="status">
        {status === 'live' && <span className={`voice-dot${path ? '' : ' waiting'}`} aria-hidden />}
        <span>{text}</span>
        {status === 'live' && path === 'relay' && <RelayTag />}
      </span>
      {status === 'live' && (
        <>
          <span className="muted small voice-clock">{since && <Clock since={since} />}</span>
          <MicButton on={micOn} onChange={(on) => voice.setMic(on)} />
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

/* ------------------------------------------------------------------ */
/* Group voice (4-player rooms)                                        */
/* ------------------------------------------------------------------ */

/** Opens a voice chat. Once somebody is in, the bar below offers to join instead. */
export function GroupVoiceButton({ call, disabled }: { call: GroupCall; disabled: boolean }) {
  const { status, members } = useStore(call);
  if (status !== 'off' || members.length) return null;
  return (
    <button className="btn small call-btn" title="Start a voice chat with this room" disabled={disabled} onClick={() => call.join()}>
      <PhoneIcon size={15} /> Voice
    </button>
  );
}

const listNames = (n: string[]) => (n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

export function GroupVoiceBar({ call, seats, me }: { call: GroupCall; seats: Seat4[]; me: P4 }) {
  const { status, members, peers, paths, micOn, note } = useStore(call);
  const others = members.filter((c) => c !== me);
  const name = (c: P4) => seats.find((s) => s.color === c)?.name ?? 'Player';

  // One soft chime when a voice chat starts without you.
  const waiting = status === 'off' && others.length > 0;
  const wasWaiting = useRef(waiting);
  useEffect(() => {
    if (waiting && !wasWaiting.current) play(['special']);
    wasWaiting.current = waiting;
  }, [waiting]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => call.clearNote(), 7000);
    return () => clearTimeout(t);
  }, [note, call]);

  if (status === 'off' && !others.length && !note) return null;

  const live = others.filter((c) => peers[c] === 'live');
  const failed = others.filter((c) => peers[c] === 'failed');
  const text =
    status === 'opening' ? 'Allow your microphone…'
    : status === 'joining' ? 'Joining voice…'
    : status === 'off' ? note ?? `${listNames(others.map(name))} ${others.length > 1 ? 'are' : 'is'} in voice`
    : failed.length ? `Can’t reach ${listNames(failed.map(name))}`
    : live.length ? `${micOn ? 'With' : 'Mic off · with'} ${listNames(live.map(name))}`
    : others.length ? 'Connecting…'
    : 'Waiting for others to join';

  return (
    <div className={`card voice-bar voice-${waiting ? 'incoming' : status}`}>
      <span className="voice-text" role="status">
        {others.length > 0 && (
          <span className="voice-dots" aria-hidden>
            {others.map((c) => (
              <span key={c} className={`turn-dot sm dot4-${c}${status === 'in' && peers[c] !== 'live' ? ' faint' : ''}`} />
            ))}
          </span>
        )}
        <span>{text}</span>
        {status === 'in' && live.some((c) => paths[c] === 'relay') && <RelayTag />}
      </span>
      {status === 'in' && <MicButton on={micOn} onChange={(on) => call.setMic(on)} />}
      {status !== 'off' ? (
        <button className={`btn small${status === 'in' ? ' danger' : ''}`} onClick={() => call.leave()}>
          {status === 'in' ? <><HangUpIcon size={16} /> Leave</> : 'Cancel'}
        </button>
      ) : others.length ? (
        <button className="btn small answer" onClick={() => call.join()}>
          <PhoneIcon size={15} /> Join
        </button>
      ) : (
        <button className="chat-icon" title="Dismiss" aria-label="Dismiss" onClick={() => call.clearNote()}>
          <XIcon size={16} />
        </button>
      )}
    </div>
  );
}
