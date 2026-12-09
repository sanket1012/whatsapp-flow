import { SheetsClient } from './sheets-client.js';
import type { IStorageAdapter } from '../storage-adapter.js';
import type { WaMessage } from '../../core/types.js';
import type { AppConfig, ResolvedConfig } from '../../core/config.js';
import type { Logger } from '../../core/logger.js';
export declare class GoogleSheetsAdapter implements IStorageAdapter {
    private client;
    private resolved;
    private messageIdCache;
    private logger;
    private chatTabMap;
    constructor(client: SheetsClient, config: AppConfig, resolved: ResolvedConfig, logger: Logger);
    initialize(): Promise<void>;
    saveMessages(chatId: string, messages: WaMessage[]): Promise<{
        savedCount: number;
        duplicateCount: number;
    }>;
    getUnforwardedMessages(chatId: string, limit?: number): Promise<WaMessage[]>;
    markAsForwarded(chatId: string, messageIds: string[], forwardedTime: string): Promise<void>;
    updateMediaDriveId(chatId: string, messageId: string, driveId: string): Promise<void>;
    getMessagesWithMissingDriveId(chatId: string): Promise<WaMessage[]>;
    getLastMessageId(chatId: string): Promise<string | null>;
    getAllMessageIds(chatId: string): Promise<Set<string>>;
    getState(chatId: string): Promise<{
        exists: boolean;
        empty: boolean;
        lastSavedMessageId: string | null;
        messageCount: number;
    }>;
    private getTabName;
}
//# sourceMappingURL=sheets-adapter.d.ts.map