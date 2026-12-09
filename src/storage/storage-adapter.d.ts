import type { WaMessage } from '../core/types.js';
export interface IStorageAdapter {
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
}
export interface IMediaStorage {
    initialize(): Promise<void>;
    upload(buffer: Buffer, filename: string, mimetype: string): Promise<string>;
    download(fileId: string): Promise<Buffer>;
    getUrl(fileId: string): string;
}
//# sourceMappingURL=storage-adapter.d.ts.map