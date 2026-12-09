import { type GoogleSpreadsheetWorksheet } from 'google-spreadsheet';
import type { Logger } from '../../core/logger.js';
export declare class SheetsClient {
    private doc;
    private sheetCache;
    private logger;
    constructor(spreadsheetId: string, serviceAccountEmail: string, privateKey: string, logger: Logger);
    initialize(): Promise<void>;
    getOrCreateSheet(tabName: string, headerValues?: readonly string[]): Promise<GoogleSpreadsheetWorksheet>;
    addRows(tabName: string, rows: Record<string, string>[]): Promise<void>;
    getRows(tabName: string, headers?: readonly string[]): Promise<Array<{
        data: Record<string, string>;
        _rowIndex: number;
        save: () => Promise<void>;
        set: (key: string, val: string) => void;
    }>>;
    getRowCount(tabName: string): Promise<number>;
}
//# sourceMappingURL=sheets-client.d.ts.map