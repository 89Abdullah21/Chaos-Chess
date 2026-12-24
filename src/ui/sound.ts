import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Cue } from './cues';
import { render, roomEcho } from './soundbank';

/*
 * Plays the game's sounds. They are worked out in the browser by soundbank.ts,
 * so there are no audio files to download.
 */

const KEY = 'chaos-chess:sound';

let on = true;
try {
  on = localStorage.getItem(KEY) !== 'off';
} catch {
  /* storage unavailable: keep the default */
}

const listeners = new Set<() => void>();

export function setSoundOn(value: boolean) {
  on = value;
  try {
    localStorage.setItem(KEY, value ? 'on' : 'off');
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
  if (value) play(['move']);
}

export function useSoundOn(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => on,
  );
}

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function toBuffer(c: AudioContext, data: Float32Array<ArrayBuffer>): AudioBuffer {
  const b = c.createBuffer(1, data.length, c.sampleRate);
  b.copyToChannel(data, 0);
  return b;
}

function audio(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ctx = new Ctor();
  } catch {
    return null;
  }
  master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(ctx.destination);
  // A little of everything also goes through the room's echo.
  const room = ctx.createConvolver();
  room.buffer = toBuffer(ctx, roomEcho(ctx.sampleRate));
  const wet = ctx.createGain();
  wet.gain.value = 0.22;
  master.connect(room).connect(wet).connect(ctx.destination);
  return ctx;
}

// Browsers keep audio silent until the player has clicked or pressed a key.
if (typeof window !== 'undefined') {
  const unlock = () => {
    if (on) void audio()?.resume();
  };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });
}

/** Several takes of each sound, so repeated moves never sound identical. */
const TAKES = 5;
const takes = new Map<Cue, AudioBuffer[]>();
let lastTake = -1;

function take(c: AudioContext, name: Cue): AudioBuffer {
  let list = takes.get(name);
  if (!list) takes.set(name, (list = []));
  if (list.length < TAKES) {
    const b = toBuffer(c, render(name, c.sampleRate));
    list.push(b);
    return b;
  }
  let i = Math.floor(Math.random() * TAKES);
  if (i === lastTake) i = (i + 1) % TAKES;
  lastTake = i;
  return list[i];
}

/** How long to wait, in seconds, before the next sound of the same turn. */
const GAP: Record<Cue, number> = {
  move: 0.2,
  capture: 0.25,
  castle: 0.35,
  promote: 0.45,
  check: 0.4,
  boom: 0.7,
  collapse: 0.9,
  special: 0.5,
  out: 0.6,
  start: 0.6,
  end: 0.8,
};

/** Plays the cues one after another. `self` false gives the opponent's moves a slightly lower knock. */
export function play(cues: Cue[], self = true) {
  if (!on || !cues.length) return;
  const c = audio();
  if (!c) return;
  if (c.state !== 'running') {
    // Not unlocked yet (no click so far), or the tab was asleep: skip rather than queue up stale sounds.
    void c.resume();
    return;
  }
  let at = c.currentTime + 0.01;
  for (const name of cues) {
    const src = c.createBufferSource();
    src.buffer = take(c, name);
    src.playbackRate.value = self ? 1 : 0.94;
    src.connect(master!);
    src.start(at);
    at += GAP[name];
  }
}

/**
 * Plays the sounds for each change of position. `pick` compares the previous
 * position with the new one; `selfMoved` says whether the viewer made the move.
 */
export function useGameSounds<S>(state: S, pick: (prev: S | undefined, next: S) => Cue[], selfMoved: (prev: S) => boolean) {
  const prev = useRef<S | undefined>(undefined);
  useEffect(() => {
    const before = prev.current;
    if (before === state) return;
    prev.current = state;
    play(pick(before, state), before ? selfMoved(before) : true);
  }, [state, pick, selfMoved]);
}
