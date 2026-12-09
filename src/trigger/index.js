import { bus } from '../core/event-bus.js';
import { TriggerEngine } from './trigger-engine.js';
export function initTrigger(resolved, logger) {
    const log = logger.child({ module: 'trigger' });
    const engine = new TriggerEngine(logger);
    // Register all trigger definitions (already flattened by resolveConfig)
    engine.registerAll(resolved.triggerDefinitions);
    bus.on('message.parsed', ({ message, isHistorical }) => {
        // Never fire triggers for backfilled/historical messages — only real-time ones
        if (isHistorical)
            return;
        try {
            const match = engine.evaluate(message);
            if (match) {
                bus.emit('trigger.detected', {
                    trigger: match,
                    sourceMessage: message,
                });
            }
        }
        catch (err) {
            bus.emit('error', {
                module: 'trigger',
                error: err,
                context: { messageId: message.messageId },
            });
        }
    });
    log.info({ triggerCount: resolved.triggerDefinitions.length }, 'Trigger module initialized');
}
export { TriggerEngine } from './trigger-engine.js';
//# sourceMappingURL=index.js.map