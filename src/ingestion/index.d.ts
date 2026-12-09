import type { ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { BaileysClient } from './baileys-client.js';
/** Hot-reload ingestion targets after config change. */
export declare function reloadIngestionConfig(resolved: ResolvedConfig): void;
export declare function initIngestion(resolved: ResolvedConfig, logger: Logger, baileysClient?: BaileysClient): void;
export { BaileysClient } from './baileys-client.js';
export { MessageParser } from './message-parser.js';
export { MediaDownloader } from './media-downloader.js';
//# sourceMappingURL=index.d.ts.map