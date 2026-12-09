import type { ActionItem } from '../core/types.js';
import type { SheetsClient } from '../storage/google-sheets/sheets-client.js';
import type { Logger } from '../core/logger.js';
export interface IActionItemStorage {
    initialize(sheetTab: string): Promise<void>;
    getOpenItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
    getAllItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
    addItems(sheetTab: string, items: ActionItem[]): Promise<void>;
    markComplete(sheetTab: string, actionItemIds: string[], completedDate: string): Promise<void>;
    getLatestTimestamp(sheetTab: string): Promise<string | null>;
}
export declare class ActionItemSheetsStorage implements IActionItemStorage {
    private client;
    private logger;
    constructor(client: SheetsClient, logger: Logger);
    initialize(sheetTab: string): Promise<void>;
    getOpenItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
    getAllItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
    addItems(sheetTab: string, items: ActionItem[]): Promise<void>;
    markComplete(sheetTab: string, actionItemIds: string[], completedDate: string): Promise<void>;
    getLatestTimestamp(sheetTab: string): Promise<string | null>;
}
//# sourceMappingURL=action-item-storage.d.ts.map