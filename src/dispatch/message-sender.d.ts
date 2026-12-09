import type { WASocket } from '@whiskeysockets/baileys';
import type { SendRequest, SendResult } from '../core/types.js';
import { RateLimiter } from './rate-limiter.js';
import type { Logger } from '../core/logger.js';
export declare class MessageSender {
    private socket;
    private rateLimiter;
    private logger;
    private queue;
    private processing;
    private maxQueueSize;
    constructor(rateLimiter: RateLimiter, logger: Logger, maxQueueSize?: number);
    setSocket(socket: WASocket): void;
    send(request: SendRequest): Promise<SendResult>;
}
//# sourceMappingURL=message-sender.d.ts.map