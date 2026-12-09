import { randomUUID } from 'crypto';
import { bus } from '../core/event-bus.js';
import type { WaMessage, ActionItem, AIResponse } from '../core/types.js';
import type { ResolvedActionItemConfig } from '../core/config.js';
import type { IStorageAdapter } from '../storage/storage-adapter.js';
import type { IActionItemStorage } from './action-item-storage.js';
import type { Logger } from '../core/logger.js';
import { buildExtractionPrompt } from './action-item-prompts.js';

interface WorldState {
  config: ResolvedActionItemConfig;
  timer: ReturnType<typeof setInterval>;
  processing: boolean; // guard against concurrent runs
}

export class ActionItemEngine {
  private worlds = new Map<string, WorldState>();
  private logger: Logger;

  constructor(
    private actionItemStorage: IActionItemStorage,
    private messageStorage: IStorageAdapter,
    private chatNameMap: Map<string, string>,
    logger: Logger,
  ) {
    this.logger = logger.child({ module: 'action-items' });
  }

  async initialize(configs: ResolvedActionItemConfig[]): Promise<void> {
    for (const config of configs) {
      await this.actionItemStorage.initialize(config.sheetTab);

      const state: WorldState = {
        config,
        timer: setInterval(
          () => this.processWorld(config.worldName),
          config.batchIntervalMs,
        ),
        processing: false,
      };

      this.worlds.set(config.worldName, state);
      this.logger.info(
        { world: config.worldName, intervalMs: config.batchIntervalMs },
        'Action item tracking enabled',
      );
    }
  }

  /** Process a world: query new messages since last extraction, send to AI. */
  async processWorld(worldName: string): Promise<void> {
    const state = this.worlds.get(worldName);
    if (!state) return;
    if (state.processing) {
      this.logger.debug({ world: worldName }, 'Skipping — already processing');
      return;
    }

    state.processing = true;
    try {
      const { config } = state;

      // 1. Get watermark: latest CreatedDate ∪ CompletedDate from action items sheet
      const watermark = await this.actionItemStorage.getLatestTimestamp(
        config.sheetTab,
      );

      // 2. Query message sheets for all groups in this world, after watermark
      const allMessages: WaMessage[] = [];
      for (const chatId of config.chatIds) {
        const target = this.getIngestionSheetTab(chatId);
        if (!target) continue;

        const messages =
          await this.messageStorage.getUnforwardedMessages(chatId);
        if (watermark) {
          // Filter to messages after the watermark
          allMessages.push(
            ...messages.filter((m) => m.timestamp > watermark),
          );
        } else {
          allMessages.push(...messages);
        }
      }

      if (allMessages.length === 0) {
        this.logger.debug({ world: worldName }, 'No new messages to process');
        return;
      }

      this.logger.info(
        { world: worldName, messageCount: allMessages.length },
        'Processing action items',
      );

      // 3. Get existing open items for de-dup context
      const openItems = await this.actionItemStorage.getOpenItems(
        config.sheetTab,
        worldName,
      );

      // 4. Build conversation text with mention metadata
      const conversationText = allMessages
        .map((m) => {
          const mentionStr =
            m.mentions && m.mentions.length > 0
              ? ` (@mentioned: ${m.mentions.join(', ')})`
              : '';
          return `[${m.messageDate} ${m.messageTime}] [${m.chatName}] ${m.contactName}${mentionStr}: ${m.text}`;
        })
        .join('\n');

      // 5. Build prompt and call AI
      const { systemPrompt, userPrompt } = buildExtractionPrompt(
        conversationText,
        openItems.map((i) => ({
          id: i.actionItemId,
          description: i.description,
          assignee: i.assignee,
        })),
      );

      const aiResponse = await this.emitAIRequest({
        systemPrompt,
        userPrompt,
        maxTokens: 1024,
      });

      if (!aiResponse.success || !aiResponse.content) {
        this.logger.error(
          { world: worldName, error: aiResponse.error },
          'AI extraction failed',
        );
        return;
      }

      // 6. Parse AI response
      const parsed = this.parseAIResponse(aiResponse.content);
      if (!parsed) {
        this.logger.error(
          { world: worldName, content: aiResponse.content },
          'Failed to parse AI response',
        );
        return;
      }

      const now = new Date().toISOString();

      // 7. Create and save new ActionItem objects
      const newItems: ActionItem[] = parsed.newItems.map((item) => ({
        actionItemId: randomUUID(),
        description: item.description,
        assignee: item.assignee,
        confidence: item.confidence === 'high' ? 'high' : 'low',
        status: 'open' as const,
        sourceGroup: item.sourceGroup,
        sourceChatId: '',
        createdDate: now,
        worldName,
      }));

      if (newItems.length > 0) {
        await this.actionItemStorage.addItems(config.sheetTab, newItems);
        this.logger.info(
          { world: worldName, count: newItems.length },
          'New action items created',
        );
      }

      // 8. Mark completed items
      if (parsed.completedItemIds.length > 0) {
        await this.actionItemStorage.markComplete(
          config.sheetTab,
          parsed.completedItemIds,
          now,
        );
        this.logger.info(
          { world: worldName, count: parsed.completedItemIds.length },
          'Action items marked complete',
        );
      }

      bus.emit('actionitems.extraction.complete', {
        worldName,
        newItems,
        completedItemIds: parsed.completedItemIds,
      });
    } catch (err) {
      this.logger.error({ err, world: worldName }, 'Action item processing failed');
    } finally {
      state.processing = false;
    }
  }

  /** Get open action items for a world (used by summary workflow). */
  async getOpenItems(worldName: string): Promise<ActionItem[]> {
    const state = this.worlds.get(worldName);
    if (!state) return [];
    return this.actionItemStorage.getOpenItems(state.config.sheetTab, worldName);
  }

  /** Find which world a chatId belongs to (for action-item-enabled worlds only). */
  getWorldNameForChat(chatId: string): string | undefined {
    for (const [worldName, state] of this.worlds) {
      if (state.config.chatIds.has(chatId)) return worldName;
    }
    return undefined;
  }

  shutdown(): void {
    for (const state of this.worlds.values()) {
      clearInterval(state.timer);
    }
    this.worlds.clear();
  }

  private getIngestionSheetTab(chatId: string): string | null {
    // The chatNameMap tells us which chats are known; the actual sheet tab
    // comes from the storage adapter's internal mapping. We rely on the
    // storage adapter's getUnforwardedMessages to handle the chatId→tab lookup.
    return this.chatNameMap.has(chatId) ? chatId : null;
  }

  private emitAIRequest(req: {
    systemPrompt: string;
    userPrompt: string;
    maxTokens: number;
  }): Promise<AIResponse> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        bus.off('ai.response', handler);
        resolve({
          requestId,
          success: false,
          error: 'Timeout waiting for ai.response',
        });
      }, 60000);

      const handler = (payload: AIResponse) => {
        if (payload.requestId === requestId) {
          clearTimeout(timer);
          bus.off('ai.response', handler);
          resolve(payload);
        }
      };

      bus.on('ai.response', handler);
      bus.emit('ai.request', { ...req, requestId });
    });
  }

  private parseAIResponse(content: string): {
    newItems: Array<{
      description: string;
      assignee: string;
      confidence: string;
      sourceGroup: string;
    }>;
    completedItemIds: string[];
  } | null {
    try {
      const cleaned = content
        .replace(/```json?\n?/g, '')
        .replace(/```/g, '')
        .trim();
      const parsed = JSON.parse(cleaned);
      if (
        Array.isArray(parsed.newItems) &&
        Array.isArray(parsed.completedItemIds)
      ) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }
}
