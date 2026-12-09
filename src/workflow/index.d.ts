import { WorkflowEngine } from './workflow-engine.js';
import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { BaileysClient } from '../ingestion/baileys-client.js';
export declare function initWorkflow(config: AppConfig, resolved: ResolvedConfig, logger: Logger, _baileysClient: BaileysClient): void;
export declare function getWorkflowEngine(): WorkflowEngine;
//# sourceMappingURL=index.d.ts.map