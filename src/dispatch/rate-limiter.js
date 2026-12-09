export class RateLimiter {
    lastSendTime = new Map();
    minDelayMs;
    maxDelayMs;
    burstCount = new Map();
    burstLimit;
    constructor(options) {
        this.minDelayMs = options.minDelayMs;
        this.maxDelayMs = options.maxDelayMs;
        this.burstLimit = options.burstLimit;
    }
    /** Wait until it's safe to send a message to this chat */
    async acquire(chatId) {
        const lastTime = this.lastSendTime.get(chatId) || 0;
        const burst = this.burstCount.get(chatId) || 0;
        const now = Date.now();
        const elapsed = now - lastTime;
        // Calculate required delay
        let requiredDelay;
        if (burst >= this.burstLimit) {
            // After burst limit, use max delay
            requiredDelay = this.maxDelayMs;
            this.burstCount.set(chatId, 0); // Reset burst counter
        }
        else {
            // Random delay between min and max
            requiredDelay =
                this.minDelayMs +
                    Math.random() * (this.maxDelayMs - this.minDelayMs);
        }
        const waitTime = Math.max(0, requiredDelay - elapsed);
        if (waitTime > 0) {
            await new Promise((resolve) => setTimeout(resolve, waitTime));
        }
        this.lastSendTime.set(chatId, Date.now());
        this.burstCount.set(chatId, burst + 1);
        // Decay burst counter after inactivity
        setTimeout(() => {
            const current = this.burstCount.get(chatId) || 0;
            if (current > 0) {
                this.burstCount.set(chatId, current - 1);
            }
        }, this.maxDelayMs * 2);
    }
}
//# sourceMappingURL=rate-limiter.js.map