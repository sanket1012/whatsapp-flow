import NodeCache from 'node-cache';
import { SheetsClient } from './sheets-client.js';
import { toRow, fromRow } from './sheets-mapper.js';
import type { IStorageAdapter } from '../storage-adapter.js';
import type { WaMessage } from '../../core/types.js';
import type { AppConfig, ResolvedConfig } from '../../core/config.js';
import type { Logger } from '../../core/logger.js';

export class GoogleSheetsAdapter implements IStorageAdapter {
  private client: SheetsClient;
  private resolved: ResolvedConfig;
  private messageIdCache: NodeCache;
  private logger: Logger;
  private chatTabMap: Map<string, string>; // chatId -> sheetTabName

  constructor(client: SheetsClient, config: AppConfig, resolved: ResolvedConfig, logger: Logger) {
    this.client = client;
    this.resolved = resolved;
    this.logger = logger.child({ module: 'sheets-adapter' });

    const cacheTTL = config.storage.cache?.messageIdsTTLSeconds ?? 300;
    this.messageIdCache = new NodeCache({ stdTTL: cacheTTL });

    // Build chatTabMap from resolved ingestion targets
    this.chatTabMap = new Map();
    for (const [chatId, target] of resolved.ingestionTargets) {
      if (target.sheetTab) {
        this.chatTabMap.set(chatId, target.sheetTab);
      }
    }
  }

  async initialize(): Promise<void> {
    await this.client.initialize();

    // Ensure tabs exist for all sheet tabs
    for (const sheetTab of this.resolved.sheetTabs) {
      await this.client.getOrCreateSheet(sheetTab);
      this.logger.info({ tab: sheetTab }, 'Sheet tab ready');
    }
  }

  async saveMessages(
    chatId: string,
    messages: WaMessage[],
  ): Promise<{ savedCount: number; duplicateCount: number }> {
    const tabName = this.getTabName(chatId);
    const existingIds = await this.getAllMessageIds(chatId);

    const newMessages = messages.filter(
      (m) => !existingIds.has(m.messageId),
    );
    const duplicateCount = messages.length - newMessages.length;

    if (newMessages.length > 0) {
      const rows = newMessages.map((m) => toRow(m));
      await this.client.addRows(tabName, rows);

      // Update cache
      for (const m of newMessages) {
        existingIds.add(m.messageId);
      }

      this.logger.info(
        { chatId, saved: newMessages.length, duplicates: duplicateCount },
        'Messages saved to Sheets',
      );
    } else {
      this.logger.debug(
        { chatId, duplicates: duplicateCount },
        'All messages were duplicates',
      );
    }

    return { savedCount: newMessages.length, duplicateCount };
  }

  async getUnforwardedMessages(
    chatId: string,
    limit?: number,
  ): Promise<WaMessage[]> {
    const tabName = this.getTabName(chatId);
    const chatName = this.resolved.chatNameMap.get(chatId) || chatId;
    const rows = await this.client.getRows(tabName);

    const unforwarded = rows
      .filter((row) => !row.data['Forwarded_Time'])
      .map((row) => fromRow(row.data, chatId, chatName));

    return limit ? unforwarded.slice(0, limit) : unforwarded;
  }

  async markAsForwarded(
    chatId: string,
    messageIds: string[],
    forwardedTime: string,
  ): Promise<void> {
    const tabName = this.getTabName(chatId);
    const rows = await this.client.getRows(tabName);
    const targetIds = new Set(messageIds);

    let updated = 0;
    for (const row of rows) {
      if (targetIds.has(row.data['messageID'])) {
        row.set('Forwarded_Time', forwardedTime);
        await row.save();
        updated++;
      }
    }

    this.logger.info(
      { chatId, updated, requested: messageIds.length },
      'Messages marked as forwarded',
    );
  }

  async updateMediaDriveId(chatId: string, messageId: string, driveId: string): Promise<void> {
    const tabName = this.getTabName(chatId);
    const rows = await this.client.getRows(tabName);
    for (const row of rows) {
      if (row.data['messageID'] === messageId) {
        row.set('media_drive_id', driveId);
        await row.save();
        this.logger.info({ chatId, messageId, driveId }, 'Media Drive ID saved to sheet');
        return;
      }
    }
    throw new Error(`Row not found for media_drive_id update: ${messageId}`);
  }

  async getMessagesWithMissingDriveId(chatId: string): Promise<WaMessage[]> {
    const tabName = this.getTabName(chatId);
    const chatName = this.resolved.chatNameMap.get(chatId) || chatId;
    const rows = await this.client.getRows(tabName);

    return rows
      .filter((row) => row.data['media_filename'] && !row.data['media_drive_id'])
      .map((row) => fromRow(row.data, chatId, chatName));
  }

  async getLastMessageId(chatId: string): Promise<string | null> {
    const tabName = this.getTabName(chatId);
    const rows = await this.client.getRows(tabName);
    if (rows.length === 0) return null;
    return rows[rows.length - 1].data['messageID'] || null;
  }

  async getAllMessageIds(chatId: string): Promise<Set<string>> {
    const cacheKey = `ids-${chatId}`;
    const cached = this.messageIdCache.get<Set<string>>(cacheKey);
    if (cached) return cached;

    const tabName = this.getTabName(chatId);
    const rows = await this.client.getRows(tabName);
    const ids = new Set(
      rows.map((r) => r.data['messageID']).filter(Boolean),
    );

    this.messageIdCache.set(cacheKey, ids);
    return ids;
  }

  async getState(chatId: string): Promise<{
    exists: boolean;
    empty: boolean;
    lastSavedMessageId: string | null;
    messageCount: number;
  }> {
    const tabName = this.getTabName(chatId);
    try {
      const count = await this.client.getRowCount(tabName);
      const lastId = count > 0 ? await this.getLastMessageId(chatId) : null;

      return {
        exists: true,
        empty: count === 0,
        lastSavedMessageId: lastId,
        messageCount: count,
      };
    } catch {
      return {
        exists: false,
        empty: true,
        lastSavedMessageId: null,
        messageCount: 0,
      };
    }
  }

  private getTabName(chatId: string): string {
    const tabName = this.chatTabMap.get(chatId);
    if (!tabName) {
      throw new Error(`No sheet tab configured for chatId: ${chatId}`);
    }
    return tabName;
  }
}
