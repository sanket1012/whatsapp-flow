import { ACTION_ITEM_HEADERS, actionItemToRow, rowToActionItem, } from './action-item-mapper.js';
export class ActionItemSheetsStorage {
    client;
    logger;
    constructor(client, logger) {
        this.client = client;
        this.logger = logger.child({ module: 'action-item-storage' });
    }
    async initialize(sheetTab) {
        await this.client.getOrCreateSheet(sheetTab, ACTION_ITEM_HEADERS);
        this.logger.info({ sheetTab }, 'Action items sheet tab ready');
    }
    async getOpenItems(sheetTab, worldName) {
        const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
        return rows
            .filter((r) => r.data['Status'] === 'open')
            .map((r) => rowToActionItem(r.data, worldName));
    }
    async getAllItems(sheetTab, worldName) {
        const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
        return rows.map((r) => rowToActionItem(r.data, worldName));
    }
    async addItems(sheetTab, items) {
        if (items.length === 0)
            return;
        const rows = items.map(actionItemToRow);
        await this.client.addRows(sheetTab, rows);
        this.logger.info({ sheetTab, count: items.length }, 'Action items added');
    }
    async markComplete(sheetTab, actionItemIds, completedDate) {
        if (actionItemIds.length === 0)
            return;
        const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
        const targetIds = new Set(actionItemIds);
        for (const row of rows) {
            if (targetIds.has(row.data['ActionItemID'])) {
                row.set('Status', 'complete');
                row.set('CompletedDate', completedDate);
                await row.save();
            }
        }
        this.logger.info({ sheetTab, count: actionItemIds.length }, 'Action items marked complete');
    }
    async getLatestTimestamp(sheetTab) {
        const rows = await this.client.getRows(sheetTab, ACTION_ITEM_HEADERS);
        if (rows.length === 0)
            return null;
        let latest = null;
        for (const row of rows) {
            const created = row.data['CreatedDate'];
            const completed = row.data['CompletedDate'];
            if (created && (!latest || created > latest))
                latest = created;
            if (completed && (!latest || completed > latest))
                latest = completed;
        }
        return latest;
    }
}
//# sourceMappingURL=action-item-storage.js.map