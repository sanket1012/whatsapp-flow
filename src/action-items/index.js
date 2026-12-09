import { ActionItemEngine } from './action-item-engine.js';
import { ActionItemSheetsStorage } from './action-item-storage.js';
let actionItemEngine = null;
export async function initActionItems(resolved, sheetsClient, storageAdapter, logger) {
    const log = logger.child({ module: 'action-items' });
    if (resolved.actionItemConfigs.length === 0) {
        log.info('No worlds with actionItems configured — module disabled');
        return;
    }
    if (!sheetsClient) {
        log.warn('Sheets client not available — action items disabled');
        return;
    }
    if (!storageAdapter) {
        log.warn('Storage adapter not available — action items disabled');
        return;
    }
    const storage = new ActionItemSheetsStorage(sheetsClient, logger);
    actionItemEngine = new ActionItemEngine(storage, storageAdapter, resolved.chatNameMap, logger);
    await actionItemEngine.initialize(resolved.actionItemConfigs);
    log.info({ worlds: resolved.actionItemConfigs.map((c) => c.worldName) }, 'Action items module initialized');
}
export function getActionItemEngine() {
    return actionItemEngine;
}
//# sourceMappingURL=index.js.map