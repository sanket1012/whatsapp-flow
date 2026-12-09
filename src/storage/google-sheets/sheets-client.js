import { GoogleSpreadsheet, } from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import { SHEET_HEADERS } from './sheets-mapper.js';
export class SheetsClient {
    doc;
    sheetCache = new Map();
    logger;
    constructor(spreadsheetId, serviceAccountEmail, privateKey, logger) {
        this.logger = logger.child({ module: 'sheets-client' });
        const auth = new JWT({
            email: serviceAccountEmail,
            key: privateKey.replace(/\\n/g, '\n'),
            scopes: [
                'https://www.googleapis.com/auth/spreadsheets',
                'https://www.googleapis.com/auth/drive',
            ],
        });
        this.doc = new GoogleSpreadsheet(spreadsheetId, auth);
    }
    async initialize() {
        await this.doc.loadInfo();
        this.logger.info({ title: this.doc.title }, 'Connected to Google Spreadsheet');
    }
    async getOrCreateSheet(tabName, headerValues) {
        if (this.sheetCache.has(tabName)) {
            return this.sheetCache.get(tabName);
        }
        let sheet = this.doc.sheetsByTitle[tabName];
        if (!sheet) {
            this.logger.info({ tabName }, 'Creating new sheet tab');
            sheet = await this.doc.addSheet({
                title: tabName,
                headerValues: [...(headerValues ?? SHEET_HEADERS)],
            });
        }
        this.sheetCache.set(tabName, sheet);
        return sheet;
    }
    async addRows(tabName, rows) {
        const sheet = await this.getOrCreateSheet(tabName);
        if (rows.length > 0) {
            await sheet.addRows(rows);
        }
    }
    async getRows(tabName, headers) {
        const sheet = await this.getOrCreateSheet(tabName);
        await sheet.loadHeaderRow();
        const rows = await sheet.getRows();
        const cols = headers ?? SHEET_HEADERS;
        return rows.map((row, idx) => {
            const data = {};
            for (const header of cols) {
                data[header] = row.get(header) || '';
            }
            return {
                data,
                _rowIndex: idx,
                save: () => row.save(),
                set: (key, val) => row.set(key, val),
            };
        });
    }
    async getRowCount(tabName) {
        const sheet = await this.getOrCreateSheet(tabName);
        const rows = await sheet.getRows();
        return rows.length;
    }
}
//# sourceMappingURL=sheets-client.js.map