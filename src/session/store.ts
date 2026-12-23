import { useSyncExternalStore } from 'react';

/** Minimal observable snapshot for sessions; React reads it with useStore(). */
export class Store<T> {
  private listeners = new Set<() => void>();
  constructor(protected snap: T) {}

  getSnap = (): T => this.snap;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  protected set(patch: Partial<T>) {
    this.snap = { ...this.snap, ...patch };
    this.listeners.forEach((f) => f());
  }
}

export function useStore<T>(s: Store<T>): T {
  return useSyncExternalStore(s.subscribe, s.getSnap);
}
