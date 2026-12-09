import { ActionItemEngine } from './action-item-engine.js';
import { ActionItemSheetsStorage } from './action-item-storage.js';
import type { SheetsClient } from '../storage/google-sheets/sheets-client.js';
import type { IStorageAdapter } from '../storage/storage-adapter.js';
import type { ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';

let actionItemEngine: ActionItemEngine | null = null;

export async function initActionItems(
  resolved: ResolvedConfig,
  sheetsClient: SheetsClient | null,
  storageAdapter: IStorageAdapter | null,
  logger: Logger,
): Promise<void> {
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
  actionItemEngine = new ActionItemEngine(
    storage,
    storageAdapter,
    resolved.chatNameMap,
    logger,
  );

  await actionItemEngine.initialize(resolved.actionItemConfigs);

  log.info(
    { worlds: resolved.actionItemConfigs.map((c) => c.worldName) },
    'Action items module initialized',
  );
}

export function getActionItemEngine(): ActionItemEngine | null {
  return actionItemEngine;
}
