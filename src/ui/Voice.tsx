import { useEffect } from 'react';
import type { P4 } from '../engine4/engine4';
import type { Seat4 } from '../net/protocol';
import type { GroupCall } from '../session/groupCall';
import { useStore } from '../session/store';
import type { VoiceCall } from '../session/voice';
import { MicIcon, MicOffIcon, MuteIcon, SoundIcon } from './icons';

/** The two things a player can turn off: being heard, and hearing. */
function Switches({ voice, micOn, speakerOn }: { voice: VoiceCall | GroupCall; micOn: boolean; speakerOn: boolean }) {
  const mic = micOn ? 'Mute yourself' : 'Turn your mic on';
  const speaker = speakerOn ? 'Turn the speaker off' : 'Turn the speaker on';
  return (
    <>
      <button className={`btn small voice-switch${micOn ? '' : ' is-off'}`} title={mic} aria-label={mic} onClick={() => void voice.setMic(!micOn)}>
        {micOn ? <MicIcon size={17} /> : <MicOffIcon size={17} />} Mic
      </button>
      <button className={`btn small voice-switch${speakerOn ? '' : ' is-off'}`} title={speaker} aria-label={speaker} onClick={() => voice.setSpeaker(!speakerOn)}>
        {speakerOn ? <SoundIcon size={17} /> : <MuteIcon size={17} />} Speaker
      </button>
    </>
  );
}

/** What the player has turned off, if anything. */
const muted = (micOn: boolean, speakerOn: boolean) =>
  micOn ? (speakerOn ? null : 'Speaker off') : speakerOn ? 'You’re muted' : 'Mic and speaker off';

/** Shown while the sound takes the slower route, so the short delay is no surprise. */
function RelayTag() {
  return (
    <span className="pill voice-via" title="Your networks can’t connect directly, so your voices go through a relay. Expect a short delay.">
      Relay
    </span>
  );
}

function useClearNote(voice: VoiceCall | GroupCall, note: string | null) {
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => voice.clearNote(), 10_000);
    return () => clearTimeout(t);
  }, [note, voice]);
}

/** Shown for as long as voice is on, which is from the start of the game. */
export function VoiceBar({ voice, name }: { voice: VoiceCall; name: string }) {
  const { status, micOn, speakerOn, path, trouble, note } = useStore(voice);
  useClearNote(voice, note);
  if (status === 'off') return null;

  const text =
    status === 'opening' ? 'Allow your microphone…'
    : status === 'waiting' ? `Waiting for ${name} to join voice…`
    : status === 'live' ? muted(micOn, speakerOn) ?? `Voice on with ${name}`
    : trouble ? `Can’t reach ${name}. Trying again…`
    : 'Connecting voice…';

  return (
    <div className="card voice-bar">
      <span className="voice-text" role="status">
        <span className={`voice-dot${status === 'live' ? '' : ' waiting'}`} aria-hidden />
        <span>{text}</span>
        {path === 'relay' && <RelayTag />}
      </span>
      <Switches voice={voice} micOn={micOn} speakerOn={speakerOn} />
      {note && <p className="voice-note muted small" role="status">{note}</p>}
    </div>
  );
}

const listNames = (n: string[]) => (n.length < 2 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`);

/** The same for a 4-player room. */
export function GroupVoiceBar({ call, seats, me }: { call: GroupCall; seats: Seat4[]; me: P4 }) {
  const { status, members, peers, paths, micOn, speakerOn, note } = useStore(call);
  useClearNote(call, note);
  if (status === 'off') return null;

  const others = members.filter((c) => c !== me);
  const name = (c: P4) => seats.find((s) => s.color === c)?.name ?? 'Player';
  const live = others.filter((c) => peers[c] === 'live');
  const failed = others.filter((c) => peers[c] === 'failed');
  const text =
    status === 'opening' ? 'Allow your microphone…'
    : status === 'joining' ? 'Connecting voice…'
    : failed.length ? `Can’t reach ${listNames(failed.map(name))}. Trying again…`
    : live.length ? muted(micOn, speakerOn) ?? `Voice on with ${listNames(live.map(name))}`
    : others.length ? 'Connecting voice…'
    : 'Waiting for others to join voice…';

  return (
    <div className="card voice-bar">
      <span className="voice-text" role="status">
        {others.length > 0 && (
          <span className="voice-dots" aria-hidden>
            {others.map((c) => (
              <span key={c} className={`turn-dot sm dot4-${c}${peers[c] === 'live' ? '' : ' faint'}`} />
            ))}
          </span>
        )}
        <span>{text}</span>
        {live.some((c) => paths[c] === 'relay') && <RelayTag />}
      </span>
      <Switches voice={call} micOn={micOn} speakerOn={speakerOn} />
      {note && <p className="voice-note muted small" role="status">{note}</p>}
    </div>
  );
}
