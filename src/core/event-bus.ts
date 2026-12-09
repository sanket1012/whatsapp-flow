import { EventEmitter } from 'events';
import type { EventMap } from './events.js';

class TypedEventBus {
  private emitter = new EventEmitter();

  constructor() {
    // Allow many listeners (one per module per event)
    this.emitter.setMaxListeners(50);
  }

  emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void {
    this.emitter.emit(event as string, payload);
  }

  on<K extends keyof EventMap>(
    event: K,
    handler: (payload: EventMap[K]) => void,
  ): void {
    this.emitter.on(event as string, handler as (...args: any[]) => void);
  }

  once<K extends keyof EventMap>(
    event: K,
    handler: (payload: EventMap[K]) => void,
  ): void {
    this.emitter.once(event as string, handler as (...args: any[]) => void);
  }

  off<K extends keyof EventMap>(
    event: K,
    handler: (payload: EventMap[K]) => void,
  ): void {
    this.emitter.off(event as string, handler as (...args: any[]) => void);
  }

  removeAllListeners<K extends keyof EventMap>(event?: K): void {
    if (event) {
      this.emitter.removeAllListeners(event as string);
    } else {
      this.emitter.removeAllListeners();
    }
  }
}

export const bus = new TypedEventBus();
export type { TypedEventBus };
