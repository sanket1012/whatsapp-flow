import type { ActionItem } from '../core/types.js';
import type { SheetsClient } from '../storage/google-sheets/sheets-client.js';
import type { Logger } from '../core/logger.js';
import {
  ACTION_ITEM_HEADERS,
  actionItemToRow,
  rowToActionItem,
} from './action-item-mapper.js';

export interface IActionItemStorage {
  initialize(sheetTab: string): Promise<void>;
  getOpenItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
  getAllItems(sheetTab: string, worldName: string): Promise<ActionItem[]>;
  addItems(sheetTab: string, items: ActionItem[]): Promise<void>;
  markComplete(
    sheetTab: string,
    actionItemIds: string[],
    completedDate: string,
  ): Promise<void>;
  getLatestTimestamp(sheetTab: string): Promise<string | null>;
}

export class ActionItemSheetsStorage implements IActionItemStorage {
  private logger: Logger;

  constructor(
    private client: SheetsClient,
    logger: Logger,
  ) {
    this.logger = logger.child({ module: 'action-item-storage' });
  }

  async initialize(sheetTab: string): Promise<void> {
    await this.client.getOrCreateSheet(sheetTab, ACTION_ITEM_HEADERS);
    this.logger.info({ sheetTab }, 'Action items sheet tab ready');
  }

  async getOpenItems(sheetTab: string, worldName: string): Promise<ActionItem[]> {
    const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
    return rows
      .filter((r) => r.data['Status'] === 'open')
      .map((r) => rowToActionItem(r.data, worldName));
  }

  async getAllItems(sheetTab: string, worldName: string): Promise<ActionItem[]> {
    const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
    return rows.map((r) => rowToActionItem(r.data, worldName));
  }

  async addItems(sheetTab: string, items: ActionItem[]): Promise<void> {
    if (items.length === 0) return;
    const rows = items.map(actionItemToRow);
    await this.client.addRows(sheetTab, rows);
    this.logger.info({ sheetTab, count: items.length }, 'Action items added');
  }

  async markComplete(
    sheetTab: string,
    actionItemIds: string[],
    completedDate: string,
  ): Promise<void> {
    if (actionItemIds.length === 0) return;
    const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
    const targetIds = new Set(actionItemIds);

    for (const row of rows) {
      if (targetIds.has(row.data['ActionItemID'])) {
        row.set('Status', 'complete');
        row.set('CompletedDate', completedDate);
        await row.save();
      }
    }

    this.logger.info(
      { sheetTab, count: actionItemIds.length },
      'Action items marked complete',
    );
  }

  async getLatestTimestamp(sheetTab: string): Promise<string | null> {
    const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
    if (rows.length === 0) return null;

    let latest: string | null = null;
    for (const row of rows) {
      const created = row.data['CreatedDate'];
      const completed = row.data['CompletedDate'];
      if (created && (!latest || created > latest)) latest = created;
      if (completed && (!latest || completed > latest)) latest = completed;
    }
    return latest;
  }
}
