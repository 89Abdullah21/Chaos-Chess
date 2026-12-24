import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { Cue } from './cues';

/*
 * Every sound is made on the spot with the Web Audio API: a short burst of
 * filtered noise for the "knock" of a piece on wood, plus a few soft tones.
 * There are no audio files to download.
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
let noise: AudioBuffer | null = null;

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
  master.gain.value = 0.5;
  master.connect(ctx.destination);
  noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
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

/** Volume envelope: quick rise, then fade out over `dur` seconds. */
function envelope(c: AudioContext, at: number, peak: number, dur: number, attack = 0.002): GainNode {
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(peak, at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + dur);
  g.connect(master!);
  return g;
}

function burst(c: AudioContext, at: number, type: BiquadFilterType, freq: number, q: number, peak: number, dur: number) {
  const src = c.createBufferSource();
  src.buffer = noise;
  const f = c.createBiquadFilter();
  f.type = type;
  f.frequency.value = freq;
  f.Q.value = q;
  src.connect(f).connect(envelope(c, at, peak, dur));
  src.start(at, Math.random() * 0.5);
  src.stop(at + dur + 0.05);
}

function tone(c: AudioContext, at: number, type: OscillatorType, from: number, to: number, peak: number, dur: number, attack?: number) {
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  if (to !== from) o.frequency.exponentialRampToValueAtTime(to, at + dur);
  o.connect(envelope(c, at, peak, dur, attack));
  o.start(at);
  o.stop(at + dur + 0.05);
}

/** A piece set down on a wooden board. */
function knock(c: AudioContext, at: number, pitch = 1, power = 1) {
  burst(c, at, 'bandpass', 1500 * pitch, 1.4, 0.7 * power, 0.045);
  burst(c, at, 'bandpass', 420 * pitch, 2.5, 0.5 * power, 0.07);
  tone(c, at, 'sine', 190 * pitch, 95 * pitch, 0.6 * power, 0.07);
}

const chime = (c: AudioContext, at: number, notes: number[], gap: number, peak = 0.16, dur = 0.32) =>
  notes.forEach((n, i) => tone(c, at + i * gap, 'triangle', n, n, peak, dur, 0.008));

/** Schedules one cue at time `at` and returns how long to wait before the next one. */
function cue(c: AudioContext, name: Cue, at: number, pitch: number): number {
  switch (name) {
    case 'move':
      knock(c, at, pitch);
      return 0.12;
    case 'capture':
      knock(c, at, pitch * 1.25, 0.8);
      burst(c, at, 'highpass', 2600, 0.7, 0.3, 0.03);
      knock(c, at + 0.055, pitch * 0.85, 1.15);
      return 0.18;
    case 'castle':
      knock(c, at, pitch);
      knock(c, at + 0.11, pitch * 1.12, 0.9);
      return 0.24;
    case 'promote':
      knock(c, at, pitch);
      chime(c, at + 0.05, [659, 880, 1319], 0.075);
      return 0.36;
    case 'check':
      knock(c, at, pitch);
      chime(c, at + 0.03, [988, 784], 0.09, 0.18, 0.2);
      return 0.3;
    case 'boom':
      burst(c, at, 'lowpass', 500, 0.8, 1.1, 0.55);
      burst(c, at, 'bandpass', 2200, 0.6, 0.35, 0.09);
      tone(c, at, 'sine', 130, 38, 0.9, 0.5);
      return 0.4;
    case 'collapse':
      burst(c, at, 'lowpass', 180, 1, 0.9, 0.8);
      tone(c, at, 'sine', 70, 42, 0.5, 0.8, 0.05);
      return 0.4;
    case 'special':
      chime(c, at, [523, 784], 0.1, 0.14, 0.4);
      return 0.25;
    case 'out':
      chime(c, at, [392, 294], 0.14, 0.16, 0.4);
      return 0.3;
    case 'start':
      chime(c, at, [523, 659], 0.11, 0.13, 0.3);
      return 0.3;
    case 'end':
      chime(c, at, [523, 659, 784], 0.13, 0.15, 0.7);
      return 0.5;
  }
}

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
  for (const name of cues) at += cue(c, name, at, self ? 1 : 0.88);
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
