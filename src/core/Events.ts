import type { GameEvents } from '../types';

type Handler<T> = (payload: T) => void;

/**
 * Typed event bus. Synchronous: emit() calls handlers immediately, in
 * subscription order. A handler throwing is logged and does not stop others.
 *
 *   const off = game.events.on('noise', (e) => ...);  off();  // unsubscribe
 */
export class EventBus<E extends object = GameEvents> {
  private handlers = new Map<keyof E, Set<Handler<any>>>();

  on<K extends keyof E>(name: K, fn: Handler<E[K]>): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn);
    return () => this.off(name, fn);
  }

  once<K extends keyof E>(name: K, fn: Handler<E[K]>): () => void {
    const off = this.on(name, (p) => {
      off();
      fn(p);
    });
    return off;
  }

  off<K extends keyof E>(name: K, fn: Handler<E[K]>): void {
    this.handlers.get(name)?.delete(fn);
  }

  emit<K extends keyof E>(name: K, payload: E[K]): void {
    const set = this.handlers.get(name);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[events] handler for "${String(name)}" threw`, err);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}
