export declare class RateLimiter {
    private lastSendTime;
    private minDelayMs;
    private maxDelayMs;
    private burstCount;
    private burstLimit;
    constructor(options: {
        minDelayMs: number;
        maxDelayMs: number;
        burstLimit: number;
    });
    /** Wait until it's safe to send a message to this chat */
    acquire(chatId: string): Promise<void>;
}
//# sourceMappingURL=rate-limiter.d.ts.map