import type { WAMessage } from '@whiskeysockets/baileys';
declare class RawMessageStore {
    private ram;
    private cleanupTimer;
    private chatIdMap;
    /** Must be called once at startup to prepare the cache directory and start cleanup. */
    init(): void;
    /** Store a raw WAMessage. Only call this when captureMedia=true for the chat. */
    set(messageId: string, chatId: string, msg: WAMessage): void;
    /** Retrieve a raw WAMessage. Checks RAM first, then disk. Returns undefined if expired/missing. */
    get(messageId: string): WAMessage | undefined;
    /** Check whether a disk cache file exists for a messageId (without loading into RAM). */
    hasDiskEntry(messageId: string): boolean;
    /** Delete the disk file for a messageId (call after forward succeeds, optional). */
    delete(messageId: string): void;
    private filePath;
    private runCleanup;
}
export declare const rawMessageStore: RawMessageStore;
export {};
//# sourceMappingURL=raw-message-store.d.ts.map