import { bus } from '../core/event-bus.js';
import { MessageSender } from './message-sender.js';
import { RateLimiter } from './rate-limiter.js';
export function initDispatch(config, logger, baileysClient) {
    const log = logger.child({ module: 'dispatch' });
    const rateLimiter = new RateLimiter({
        minDelayMs: config.dispatch?.rateLimit?.minDelayMs ?? 1000,
        maxDelayMs: config.dispatch?.rateLimit?.maxDelayMs ?? 3000,
        burstLimit: config.dispatch?.rateLimit?.burstLimit ?? 5,
    });
    const sender = new MessageSender(rateLimiter, logger, config.dispatch?.queue?.maxQueueSize ?? 100);
    // Set socket when connected
    bus.on('connection.open', () => {
        try {
            sender.setSocket(baileysClient.getSocket());
            log.info('Dispatch connected to Baileys socket');
        }
        catch (err) {
            log.error({ err }, 'Failed to get Baileys socket for dispatch');
        }
    });
    // Handle send events
    bus.on('message.send', async (request) => {
        const result = await sender.send(request);
        bus.emit('message.sent', result);
    });
    log.info('Dispatch module initialized');
}
export { MessageSender } from './message-sender.js';
export { RateLimiter } from './rate-limiter.js';
//# sourceMappingURL=index.js.map