import {
  GoogleSpreadsheet,
  type GoogleSpreadsheetWorksheet,
} from 'google-spreadsheet';
import { JWT } from 'google-auth-library';
import { SHEET_HEADERS } from './sheets-mapper.js';
import type { Logger } from '../../core/logger.js';

export class SheetsClient {
  private doc: GoogleSpreadsheet;
  private sheetCache = new Map<string, GoogleSpreadsheetWorksheet>();
  private logger: Logger;

  constructor(
    spreadsheetId: string,
    serviceAccountEmail: string,
    privateKey: string,
    logger: Logger,
  ) {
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

  async initialize(): Promise<void> {
    await this.doc.loadInfo();
    this.logger.info(
      { title: this.doc.title },
      'Connected to Google Spreadsheet',
    );
  }

  async getOrCreateSheet(
    tabName: string,
    headerValues?: readonly string[],
  ): Promise<GoogleSpreadsheetWorksheet> {
    if (this.sheetCache.has(tabName)) {
      return this.sheetCache.get(tabName)!;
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

  async addRows(
    tabName: string,
    rows: Record<string, string>[],
  ): Promise<void> {
    const sheet = await this.getOrCreateSheet(tabName);
    if (rows.length > 0) {
      await sheet.addRows(rows as any);
    }
  }

  async getRows(
    tabName: string,
    headers?: readonly string[],
  ): Promise<Array<{ data: Record<string, string>; _rowIndex: number; save: () => Promise<void>; set: (key: string, val: string) => void }>> {
    const sheet = await this.getOrCreateSheet(tabName);
    await sheet.loadHeaderRow();
    const rows = await sheet.getRows();
    const cols = headers ?? SHEET_HEADERS;

    return rows.map((row, idx) => {
      const data: Record<string, string> = {};
      for (const header of cols) {
        data[header] = row.get(header) || '';
      }
      return {
        data,
        _rowIndex: idx,
        save: () => row.save(),
        set: (key: string, val: string) => row.set(key, val),
      };
    });
  }

  async getRowCount(tabName: string): Promise<number> {
    const sheet = await this.getOrCreateSheet(tabName);
    const rows = await sheet.getRows();
    return rows.length;
  }
}
