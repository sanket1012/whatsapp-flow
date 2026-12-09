import type { TypedEventBus } from '../core/event-bus.js';
import type { EventMap } from '../core/events.js';
import type { AppConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { WaMessage, TriggerMatch, WorkflowState, SendRequest, SendResult, StorageSaveRequest, StorageSaveResult, AIRequest, AIResponse } from '../core/types.js';
import type { IStorageAdapter, IMediaStorage } from '../storage/storage-adapter.js';
export interface WorkflowStepContext {
    state: WorkflowState;
    trigger: TriggerMatch;
    sourceMessage: WaMessage;
    bus: TypedEventBus;
    config: AppConfig;
    logger: Logger;
    /** Per-workflow options from the config (e.g., batchSize, maxMessages) */
    workflowOptions: Record<string, unknown>;
    /** Emit a send request and wait for the result */
    emitSend(request: Omit<SendRequest, 'requestId' | 'workflowId'>): Promise<SendResult>;
    /** Emit a storage save and wait for the result */
    emitStorageSave(request: Omit<StorageSaveRequest, 'requestId' | 'workflowId'>): Promise<StorageSaveResult>;
    /** Emit an AI request and wait for the response */
    emitAIRequest(request: Omit<AIRequest, 'requestId' | 'workflowId'>): Promise<AIResponse>;
    /** Wait for a specific event matching a filter, with timeout */
    waitForEvent<K extends keyof EventMap>(event: K, filter: (p: EventMap[K]) => boolean, timeoutMs: number): Promise<EventMap[K]>;
    /** Direct access to storage adapter for complex queries */
    storageAdapter: IStorageAdapter | null;
    /** Direct access to media storage for Drive operations */
    mediaStorage: IMediaStorage | null;
}
export type WorkflowStepFn = (ctx: WorkflowStepContext) => Promise<void>;
export interface WorkflowDefinition {
    name: string;
    description: string;
    steps: Array<{
        name: string;
        execute: WorkflowStepFn;
    }>;
    onError?: (ctx: WorkflowStepContext, error: Error, stepName: string) => Promise<'retry' | 'skip' | 'abort'>;
    maxRetries?: number;
    timeoutMs?: number;
}
//# sourceMappingURL=workflow-types.d.ts.map