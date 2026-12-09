import { bus } from '../core/event-bus.js';
import { WorkflowEngine } from './workflow-engine.js';
import { forwardingWorkflow } from './workflows/forwarding.workflow.js';
import { summaryWorkflow } from './workflows/summary.workflow.js';
import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
import type { BaileysClient } from '../ingestion/baileys-client.js';

let workflowEngine: WorkflowEngine;

export function initWorkflow(
  config: AppConfig,
  resolved: ResolvedConfig,
  logger: Logger,
  _baileysClient: BaileysClient,
) {
  const log = logger.child({ module: 'workflow' });

  workflowEngine = new WorkflowEngine(config, resolved, logger);

  // Register built-in workflows
  workflowEngine.register(forwardingWorkflow);
  workflowEngine.register(summaryWorkflow);

  // Listen for triggers and execute workflows
  bus.on('trigger.detected', ({ trigger, sourceMessage }) => {
    workflowEngine
      .execute(trigger.workflowName, trigger, sourceMessage)
      .catch((err) => {
        bus.emit('error', {
          module: 'workflow',
          error: err as Error,
          context: { workflow: trigger.workflowName },
        });
      });
  });

  // Log workflow lifecycle events
  bus.on('workflow.started', ({ workflowId, name }) => {
    log.info({ workflowId, name }, 'Workflow started');
  });

  bus.on('workflow.step', ({ workflowId, stepName, stepIndex }) => {
    log.debug({ workflowId, stepName, stepIndex }, 'Workflow step');
  });

  bus.on('workflow.completed', ({ workflowId, name, result, error }) => {
    if (result === 'success') {
      log.info({ workflowId, name }, 'Workflow completed');
    } else {
      log.error({ workflowId, name, error }, 'Workflow failed');
    }
  });

  log.info('Workflow module initialized');
}

export function getWorkflowEngine(): WorkflowEngine {
  return workflowEngine;
}
