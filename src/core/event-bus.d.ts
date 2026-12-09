import type { EventMap } from './events.js';
declare class TypedEventBus {
    private emitter;
    constructor();
    emit<K extends keyof EventMap>(event: K, payload: EventMap[K]): void;
    on<K extends keyof EventMap>(event: K, handler: (payload: EventMap[K]) => void): void;
    once<K extends keyof EventMap>(event: K, handler: (payload: EventMap[K]) => void): void;
    off<K extends keyof EventMap>(event: K, handler: (payload: EventMap[K]) => void): void;
    removeAllListeners<K extends keyof EventMap>(event?: K): void;
}
export declare const bus: TypedEventBus;
export type { TypedEventBus };
//# sourceMappingURL=event-bus.d.ts.map