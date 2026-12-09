import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { TriggerMatch, WaMessage, WorkflowState } from '../core/types.js';
import type { WorkflowDefinition } from './workflow-types.js';
import type { IStorageAdapter, IMediaStorage } from '../storage/storage-adapter.js';
export declare class WorkflowEngine {
    private registry;
    private running;
    private maxConcurrent;
    private config;
    private workflowMap;
    private logger;
    private storageAdapter;
    private mediaStorage;
    constructor(config: AppConfig, resolved: ResolvedConfig, logger: Logger, maxConcurrent?: number);
    setStorageAdapter(adapter: IStorageAdapter): void;
    setMediaStorage(storage: IMediaStorage): void;
    register(definition: WorkflowDefinition): void;
    getRunningWorkflows(): WorkflowState[];
    cancelWorkflow(workflowId: string): void;
    execute(workflowName: string, trigger: TriggerMatch, sourceMessage: WaMessage): Promise<void>;
    private buildContext;
    private requestResponse;
    private waitForEvent;
}
//# sourceMappingURL=workflow-engine.d.ts.map