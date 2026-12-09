import type { AppConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { BaileysClient } from '../ingestion/baileys-client.js';
export declare function initDispatch(config: AppConfig, logger: Logger, baileysClient: BaileysClient): void;
export { MessageSender } from './message-sender.js';
export { RateLimiter } from './rate-limiter.js';
//# sourceMappingURL=index.d.ts.map