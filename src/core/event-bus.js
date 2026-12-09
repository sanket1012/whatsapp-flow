import { EventEmitter } from 'events';
class TypedEventBus {
    emitter = new EventEmitter();
    constructor() {
        // Allow many listeners (one per module per event)
        this.emitter.setMaxListeners(50);
    }
    emit(event, payload) {
        this.emitter.emit(event, payload);
    }
    on(event, handler) {
        this.emitter.on(event, handler);
    }
    once(event, handler) {
        this.emitter.once(event, handler);
    }
    off(event, handler) {
        this.emitter.off(event, handler);
    }
    removeAllListeners(event) {
        if (event) {
            this.emitter.removeAllListeners(event);
        }
        else {
            this.emitter.removeAllListeners();
        }
    }
}
export const bus = new TypedEventBus();
//# sourceMappingURL=event-bus.js.map