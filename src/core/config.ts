import { readFileSync, truncate } from 'fs';
import { parse } from 'yaml';
import { z } from 'zod';
import type { TriggerDefinition } from './types.js';

// ── Chat definition ──
const ChatDefinitionSchema = z.object({
  id: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  name: z.string().min(1),
});

// ── Trigger block (used inside workflows) ──
const TriggerSchema = z.object({
  chat: z.string().min(1),
  pattern: z.string().default(''),
  matchType: z.enum(['exact', 'startsWith', 'regex', 'contains', 'any']),
  cooldownMs: z.number().default(0),
  expiryMs: z.number().default(86400000), // 24h default
});

// ── Workflow storage block ──
const WorkflowStorageSchema = z.object({
  sheetTab: z.string().min(1),
  captureMedia: z.boolean().default(true),
});

// ── Workflow schemas (discriminated union on "type") ──
const CaptureWorkflowSchema = z.object({
  name: z.string().min(1),
  type: z.literal('capture'),
  sourceChat: z.string().min(1),
  storage: WorkflowStorageSchema,
  trigger: z.undefined().optional(),
  options: z.record(z.unknown()).default({}),
});

const ForwardingWorkflowSchema = z.object({
  name: z.string().min(1),
  type: z.literal('forwarding'),
  sourceChat: z.string().min(1),
  targetChat: z.string().min(1),
  trigger: TriggerSchema,
  storage: WorkflowStorageSchema.optional(),
  options: z.record(z.unknown()).default({}),
});

const SummaryWorkflowSchema = z.object({
  name: z.string().min(1),
  type: z.literal('summary'),
  sourceChat: z.string().min(1),
  trigger: TriggerSchema,
  storage: WorkflowStorageSchema.optional(),
  options: z.record(z.unknown()).default({}),
});

const CustomWorkflowSchema = z.object({
  name: z.string().min(1),
  type: z.literal('custom'),
  sourceChat: z.string().min(1),
  workflowHandler: z.string().min(1),
  trigger: TriggerSchema.optional(),
  storage: WorkflowStorageSchema.optional(),
  params: z.record(z.string()).default({}),
  options: z.record(z.unknown()).default({}),
});

const WorkflowSchema = z.discriminatedUnion('type', [
  CaptureWorkflowSchema,
  ForwardingWorkflowSchema,
  SummaryWorkflowSchema,
  CustomWorkflowSchema,
]);

// ── Action Items config (optional per world) ──
const ActionItemConfigSchema = z.object({
  sheetTab: z.string().min(1),
  batchIntervalMs: z.number().default(14400000), // 4 hours
});

// ── World definition ──
const WorldSchema = z.object({
  chats: z.array(z.string().min(1)).min(1),
  actionItems: ActionItemConfigSchema.optional(),
  workflows: z.array(WorkflowSchema),
});

// ── Main config schema ──
const ConfigSchema = z
  .object({
    app: z.object({
      name: z.string().default('wa-bot'),
      logLevel: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
      triggerPrefix: z.string().default(''),
    }),
    baileys: z.object({
      authDir: z.string().default('./auth_store'),
      syncFullHistory: z.boolean().default(false),
      markOnlineOnConnect: z.boolean().default(false),
      reconnect: z.object({
        maxRetries: z.number().default(10),
        baseDelayMs: z.number().default(3000),
        maxDelayMs: z.number().default(60000),
      }),
    }),
    chats: z.record(z.string(), ChatDefinitionSchema),
    worlds: z.record(z.string(), WorldSchema),
    storage: z.object({
      type: z.string().default('google-sheets'),
      googleSheets: z
        .object({ spreadsheetId: z.string() })
        .optional(),
      googleDrive: z
        .object({ folderId: z.string() })
        .optional(),
      localStorage: z
        .object({ mediaDir: z.string().default('./media_store') })
        .optional(),
      cache: z
        .object({ messageIdsTTLSeconds: z.number().default(300) })
        .optional(),
    }),
    ai: z
      .object({
        defaultProvider: z.string().default('claude'),
        providers: z
          .object({
            claude: z
              .object({
                model: z.string().default('claude-sonnet-4-20250514'),
                maxTokens: z.number().default(4096),
              })
              .optional(),
            openai: z
              .object({
                model: z.string().default('gpt-4o'),
                maxTokens: z.number().default(4096),
              })
              .optional(),
            gemini: z
              .object({
                model: z.string().default('gemini-2.0-flash'),
                maxTokens: z.number().default(4096),
              })
              .optional(),
            ollama: z
              .object({
                endpoint: z.string().default('http://localhost:11434'),
                model: z.string().default('llama3.2'),
                maxTokens: z.number().default(2048),
              })
              .optional(),
          })
          .optional(),
      })
      .optional(),
    dispatch: z
      .object({
        rateLimit: z
          .object({
            minDelayMs: z.number().default(1000),
            maxDelayMs: z.number().default(3000),
            burstLimit: z.number().default(5),
          })
          .optional(),
        queue: z
          .object({ maxQueueSize: z.number().default(100) })
          .optional(),
      })
      .optional(),
  })
  .superRefine((config, ctx) => {
    const chatAliases = new Set(Object.keys(config.chats));

    // Collect all workflows across all worlds for global checks
    const allWorkflows: z.infer<typeof WorkflowSchema>[] = [];

    for (const [worldName, world] of Object.entries(config.worlds)) {
      // Validate world chat references exist in top-level chats
      for (const alias of world.chats) {
        if (!chatAliases.has(alias)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `World "${worldName}" references unknown chat alias "${alias}"`,
          });
        }
      }

      for (const wf of world.workflows) {
        // Existing: validate chat alias references
        if (!chatAliases.has(wf.sourceChat)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Workflow "${wf.name}" references unknown sourceChat "${wf.sourceChat}"`,
          });
        }
        if (wf.trigger && !chatAliases.has(wf.trigger.chat)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Workflow "${wf.name}" trigger references unknown chat "${wf.trigger.chat}"`,
          });
        }
        if (wf.type === 'forwarding' && !chatAliases.has(wf.targetChat)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Workflow "${wf.name}" references unknown targetChat "${wf.targetChat}"`,
          });
        }
      }

      allWorkflows.push(...world.workflows);
    }

    // Workflow names must be unique (across all worlds)
    const seen = new Set<string>();
    for (const wf of allWorkflows) {
      if (seen.has(wf.name)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Duplicate workflow name: "${wf.name}"`,
        });
      }
      seen.add(wf.name);
    }

    // Every sourceChat used by forwarding/summary must have storage
    const capturedChats = new Set(
      allWorkflows.filter((w) => w.type === 'capture').map((w) => w.sourceChat),
    );
    for (const wf of allWorkflows) {
      if (
        (wf.type === 'forwarding' || wf.type === 'summary') &&
        !capturedChats.has(wf.sourceChat) &&
        !wf.storage
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Workflow "${wf.name}" uses sourceChat "${wf.sourceChat}" which has no capture workflow. Add a capture workflow or include storage.sheetTab on this workflow.`,
        });
      }
    }
  });

// ── Exported types ──
export type AppConfig = z.infer<typeof ConfigSchema>;
export type WorkflowConfig = z.infer<typeof WorkflowSchema>;
export type ChatDefinition = z.infer<typeof ChatDefinitionSchema>;
export type WorldConfig = z.infer<typeof WorldSchema>;
export type ActionItemConfig = z.infer<typeof ActionItemConfigSchema>;

// ── Resolved config (computed at startup) ──
export interface IngestionTarget {
  chatId: string;
  chatAlias: string;
  sheetTab: string | null;
  captureMedia: boolean;
  needsStorage: boolean;
}

export interface ResolvedWorkflow {
  name: string;
  type: string;
  sourceChatId: string;
  sourceChatAlias: string;
  targetChatId?: string;
  triggerChatId?: string;
  triggerPattern?: string;
  triggerMatchType?: string;
  triggerCooldownMs?: number;
  sheetTab?: string;
  options: Record<string, unknown>;
}

export interface ResolvedWorld {
  name: string;
  chatIds: Set<string>;
  chatAliases: string[];
  workflowNames: string[];
  actionItems?: ResolvedActionItemConfig;
}

export interface ResolvedActionItemConfig {
  sheetTab: string;
  batchIntervalMs: number;
  worldName: string;
  /** Chat IDs of all groups in this world (for querying message sheets) */
  chatIds: Set<string>;
}

export interface ResolvedConfig {
  monitoredChatIds: Set<string>;
  chatNameMap: Map<string, string>;
  altIdToCanonical: Map<string, string>;
  ingestionTargets: Map<string, IngestionTarget>;
  triggerDefinitions: TriggerDefinition[];
  workflowMap: Map<string, ResolvedWorkflow>;
  sheetTabs: string[];
  worlds: Map<string, ResolvedWorld>;
  actionItemConfigs: ResolvedActionItemConfig[];
  chatIdToWorlds: Map<string, string[]>;
}

function applyTriggerPrefix(pattern: string, prefix: string): string {
  if (!prefix) return pattern;
  if (pattern.startsWith('/')) return '/' + prefix + pattern.slice(1);
  return prefix + pattern;
}

export function resolveConfig(config: AppConfig): ResolvedConfig {
  const triggerPrefix = config.app.triggerPrefix;
  const chatAliasToId = new Map<string, string>();
  const chatNameMap = new Map<string, string>();
  const altIdToCanonical = new Map<string, string>();
  for (const [alias, def] of Object.entries(config.chats)) {
    const ids = Array.isArray(def.id) ? def.id : [def.id];
    const canonicalId = ids[0];
    chatAliasToId.set(alias, canonicalId);
    chatNameMap.set(canonicalId, def.name);
    for (const id of ids) {
      altIdToCanonical.set(id, canonicalId);
    }
  }

  const monitoredChatIds = new Set<string>();
  const ingestionTargets = new Map<string, IngestionTarget>();
  const triggerDefinitions: TriggerDefinition[] = [];
  const workflowMap = new Map<string, ResolvedWorkflow>();
  const sheetTabs: string[] = [];
  const worlds = new Map<string, ResolvedWorld>();
  const actionItemConfigs: ResolvedActionItemConfig[] = [];
  const chatIdToWorlds = new Map<string, string[]>();

  for (const [worldName, worldConfig] of Object.entries(config.worlds)) {
    // Resolve world chat IDs
    const worldChatIds = new Set<string>();
    const worldChatAliasSet = new Set(worldConfig.chats);
    for (const alias of worldConfig.chats) {
      const id = chatAliasToId.get(alias);
      if (id) {
        worldChatIds.add(id);
        monitoredChatIds.add(id);
        const existing = chatIdToWorlds.get(id) || [];
        existing.push(worldName);
        chatIdToWorlds.set(id, existing);
      }
    }

    const workflowNames: string[] = [];

    for (const wf of worldConfig.workflows) {
      // Cross-world guardrail: skip workflows whose chats are not in world
      if (!worldChatAliasSet.has(wf.sourceChat)) {
        console.warn(`[config] World "${worldName}", workflow "${wf.name}": sourceChat "${wf.sourceChat}" not in world's chats — skipping`);
        continue;
      }
      if (wf.trigger && !worldChatAliasSet.has(wf.trigger.chat)) {
        console.warn(`[config] World "${worldName}", workflow "${wf.name}": trigger.chat "${wf.trigger.chat}" not in world's chats — skipping`);
        continue;
      }
      if (wf.type === 'forwarding' && !worldChatAliasSet.has(wf.targetChat)) {
        console.warn(`[config] World "${worldName}", workflow "${wf.name}": targetChat "${wf.targetChat}" not in world's chats — skipping`);
        continue;
      }

      const sourceChatId = chatAliasToId.get(wf.sourceChat)!;
      monitoredChatIds.add(sourceChatId);

      // Resolve target chat (forwarding only)
      let targetChatId: string | undefined;
      if (wf.type === 'forwarding') {
        targetChatId = chatAliasToId.get(wf.targetChat)!;
      }

      // Resolve trigger
      let triggerChatId: string | undefined;
      if (wf.trigger) {
        triggerChatId = chatAliasToId.get(wf.trigger.chat)!;
        monitoredChatIds.add(triggerChatId);

        triggerDefinitions.push({
          name: wf.name,
          pattern: applyTriggerPrefix(wf.trigger.pattern, triggerPrefix),
          type: wf.trigger.matchType,
          chatId: triggerChatId,
          workflowName: wf.name,
          cooldownMs: wf.trigger.cooldownMs,
          expiryMs: wf.trigger.expiryMs,
          sourceChatId,
          targetChatId,
        });
      }

      // Determine sheet tab
      const sheetTab =
        wf.type === 'capture'
          ? wf.storage.sheetTab
          : wf.storage?.sheetTab;

      if (sheetTab && !sheetTabs.includes(sheetTab)) {
        sheetTabs.push(sheetTab);
      }

      // Build / merge ingestion target for sourceChat
      const existing = ingestionTargets.get(sourceChatId);
      if (existing) {
        existing.needsStorage = existing.needsStorage || wf.type !== 'custom';
        existing.captureMedia =
          existing.captureMedia || (wf.type === 'capture' && wf.storage.captureMedia);
        if (sheetTab && !existing.sheetTab) {
          existing.sheetTab = sheetTab;
        }
      } else {
        ingestionTargets.set(sourceChatId, {
          chatId: sourceChatId,
          chatAlias: wf.sourceChat,
          sheetTab: sheetTab || null,
          captureMedia: wf.type === 'capture' && wf.storage.captureMedia,
          needsStorage: wf.type !== 'custom',
        });
      }

      // Also add trigger-only chats (no storage)
      if (triggerChatId && !ingestionTargets.has(triggerChatId)) {
        ingestionTargets.set(triggerChatId, {
          chatId: triggerChatId,
          chatAlias: wf.trigger!.chat,
          sheetTab: null,
          captureMedia: true,
          needsStorage: false,
        });
      }

      // Build resolved workflow
      workflowMap.set(wf.name, {
        name: wf.name,
        type: wf.type,
        sourceChatId,
        sourceChatAlias: wf.sourceChat,
        targetChatId,
        triggerChatId,
        triggerPattern: wf.trigger ? applyTriggerPrefix(wf.trigger.pattern, triggerPrefix) : undefined,
        triggerMatchType: wf.trigger?.matchType,
        triggerCooldownMs: wf.trigger?.cooldownMs,
        sheetTab,
        options: wf.options ?? {},
      });

      workflowNames.push(wf.name);
    }

    // Resolve action items config
    let resolvedActionItems: ResolvedActionItemConfig | undefined;
    if (worldConfig.actionItems) {
      resolvedActionItems = {
        sheetTab: worldConfig.actionItems.sheetTab,
        batchIntervalMs: worldConfig.actionItems.batchIntervalMs,
        worldName,
        chatIds: worldChatIds,
      };
      actionItemConfigs.push(resolvedActionItems);

      if (!sheetTabs.includes(worldConfig.actionItems.sheetTab)) {
        sheetTabs.push(worldConfig.actionItems.sheetTab);
      }
    }

    worlds.set(worldName, {
      name: worldName,
      chatIds: worldChatIds,
      chatAliases: worldConfig.chats,
      workflowNames,
      actionItems: resolvedActionItems,
    });
  }

  // Ensure all alternate IDs are monitored alongside their canonical IDs
  for (const [altId, canonId] of altIdToCanonical) {
    if (monitoredChatIds.has(canonId)) {
      monitoredChatIds.add(altId);
    }
  }

  return {
    monitoredChatIds,
    chatNameMap,
    altIdToCanonical,
    ingestionTargets,
    triggerDefinitions,
    workflowMap,
    sheetTabs,
    worlds,
    actionItemConfigs,
    chatIdToWorlds,
  };
}

export function loadConfig(path: string = `./config/default_${process.env.APP_ENV ?? 'stage'}.yaml`): AppConfig {
  const raw = readFileSync(path, 'utf-8');
  const parsed = parse(raw);

  if (process.env.LOG_LEVEL) {
    parsed.app = parsed.app || {};
    parsed.app.logLevel = process.env.LOG_LEVEL;
  }

  if (process.env.TRIGGER_PREFIX) {
    parsed.app = parsed.app || {};
    parsed.app.triggerPrefix = process.env.TRIGGER_PREFIX;
  }

  return ConfigSchema.parse(parsed);
}
