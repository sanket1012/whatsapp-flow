import type { TriggerDefinition, TriggerMatch, WaMessage } from '../core/types.js';
import type { Logger } from '../core/logger.js';

export class TriggerEngine {
  private triggers: TriggerDefinition[] = [];
  private cooldowns = new Map<string, number>(); // triggerName -> lastFireTimestamp
  private logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger.child({ module: 'trigger-engine' });
  }

  register(definition: TriggerDefinition): void {
    this.triggers.push(definition);
    this.logger.info(
      { name: definition.name, type: definition.type, pattern: definition.pattern, chatId: definition.chatId },
      'Trigger registered',
    );
  }

  registerAll(definitions: TriggerDefinition[]): void {
    for (const d of definitions) {
      this.register(d);
    }
  }

  remove(name: string): void {
    this.triggers = this.triggers.filter((t) => t.name !== name);
    this.cooldowns.delete(name);
  }

  evaluate(message: WaMessage): TriggerMatch | null {
    for (const trigger of this.triggers) {
      // Triggers are bound to a specific chat
      if (trigger.chatId !== message.chatId) {
        continue;
      }

      // Check message expiry — skip if message is older than expiryMs
      if (trigger.expiryMs > 0) {
        const messageAge = Date.now() - new Date(message.timestamp).getTime();
        if (messageAge > trigger.expiryMs) {
          this.logger.warn(
            { trigger: trigger.name, messageAge, expiryMs: trigger.expiryMs },
            'Trigger skipped — message expired',
          );
          continue;
        }
      }

      // Check cooldown
      if (trigger.cooldownMs > 0) {
        const lastFired = this.cooldowns.get(trigger.name) || 0;
        if (Date.now() - lastFired < trigger.cooldownMs) {
          this.logger.debug({ trigger: trigger.name }, 'Trigger on cooldown');
          continue;
        }
      }

      // "any" type matches every message (no pattern check)
      if (trigger.type === 'any') {
        this.cooldowns.set(trigger.name, Date.now());
        const match: TriggerMatch = {
          triggerName: trigger.name,
          pattern: '',
          chatId: message.chatId,
          workflowName: trigger.workflowName,
          params: {},
          sourceChatId: trigger.sourceChatId,
          targetChatId: trigger.targetChatId,
        };
        this.logger.info(
          { trigger: trigger.name, workflow: trigger.workflowName, chatId: message.chatId },
          'Trigger matched (any)',
        );
        return match;
      }

      // Pattern-based triggers require text
      const text = message.text.trim();
      if (!text) continue;

      const matched = this.matchPattern(text, trigger);
      if (!matched) continue;

      // Record cooldown
      this.cooldowns.set(trigger.name, Date.now());

      const match: TriggerMatch = {
        triggerName: trigger.name,
        pattern: trigger.pattern,
        chatId: message.chatId,
        workflowName: trigger.workflowName,
        params: matched.params,
        sourceChatId: trigger.sourceChatId,
        targetChatId: trigger.targetChatId,
      };

      this.logger.info(
        { trigger: trigger.name, workflow: trigger.workflowName, chatId: message.chatId },
        'Trigger matched',
      );

      return match;
    }

    return null;
  }

  private matchPattern(
    text: string,
    trigger: TriggerDefinition,
  ): { params: Record<string, string> } | null {
    switch (trigger.type) {
      case 'exact':
        return text === trigger.pattern ? { params: {} } : null;

      case 'startsWith':
        if (text.startsWith(trigger.pattern)) {
          const rest = text.slice(trigger.pattern.length).trim();
          return { params: rest ? { args: rest } : {} };
        }
        return null;

      case 'contains':
        return text.includes(trigger.pattern) ? { params: {} } : null;

      case 'regex': {
        const regex = new RegExp(trigger.pattern);
        const match = text.match(regex);
        if (!match) return null;
        const params: Record<string, string> = {};
        match.forEach((val, idx) => {
          if (idx > 0 && val !== undefined) {
            params[`group${idx}`] = val;
          }
        });
        if (match.groups) {
          Object.assign(params, match.groups);
        }
        return { params };
      }

      default:
        return null;
    }
  }
}
