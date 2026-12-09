import { ActionItemEngine } from './action-item-engine.js';
import type { SheetsClient } from '../storage/google-sheets/sheets-client.js';
import type { IStorageAdapter } from '../storage/storage-adapter.js';
import type { ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
export declare function initActionItems(resolved: ResolvedConfig, sheetsClient: SheetsClient | null, storageAdapter: IStorageAdapter | null, logger: Logger): Promise<void>;
export declare function getActionItemEngine(): ActionItemEngine | null;
//# sourceMappingURL=index.d.ts.map