import type { IMediaStorage } from './storage-adapter.js';
import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
export declare function initStorage(config: AppConfig, resolved: ResolvedConfig, logger: Logger): Promise<{
    sheetsClient: null;
    storageAdapter: null;
}>;
export declare function getMediaStorage(): IMediaStorage | null;
//# sourceMappingURL=index.d.ts.map