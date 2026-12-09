import type { ActionItem } from '../core/types.js';
import type { ResolvedActionItemConfig } from '../core/config.js';
import type { IStorageAdapter } from '../storage/storage-adapter.js';
import type { IActionItemStorage } from './action-item-storage.js';
import type { Logger } from '../core/logger.js';
export declare class ActionItemEngine {
    private actionItemStorage;
    private messageStorage;
    private chatNameMap;
    private worlds;
    private logger;
    constructor(actionItemStorage: IActionItemStorage, messageStorage: IStorageAdapter, chatNameMap: Map<string, string>, logger: Logger);
    initialize(configs: ResolvedActionItemConfig[]): Promise<void>;
    /** Process a world: query new messages since last extraction, send to AI. */
    processWorld(worldName: string): Promise<void>;
    /** Get open action items for a world (used by summary workflow). */
    getOpenItems(worldName: string): Promise<ActionItem[]>;
    /** Find which world a chatId belongs to (for action-item-enabled worlds only). */
    getWorldNameForChat(chatId: string): string | undefined;
    shutdown(): void;
    private getIngestionSheetTab;
    private emitAIRequest;
    private parseAIResponse;
}
//# sourceMappingURL=action-item-engine.d.ts.map