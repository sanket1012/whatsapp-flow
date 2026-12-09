import { v4 as uuid } from 'uuid';
import { bus } from '../core/event-bus.js';
export class WorkflowEngine {
    registry = new Map();
    running = new Map();
    maxConcurrent;
    config;
    workflowMap;
    logger;
    storageAdapter = null;
    mediaStorage = null;
    constructor(config, resolved, logger, maxConcurrent = 3) {
        this.config = config;
        this.workflowMap = resolved.workflowMap;
        this.logger = logger.child({ module: 'workflow-engine' });
        this.maxConcurrent = maxConcurrent;
    }
    setStorageAdapter(adapter) {
        this.storageAdapter = adapter;
    }
    setMediaStorage(storage) {
        this.mediaStorage = storage;
    }
    register(definition) {
        this.registry.set(definition.name, definition);
        this.logger.info({ name: definition.name }, 'Workflow registered');
    }
    getRunningWorkflows() {
        return [...this.running.values()];
    }
    cancelWorkflow(workflowId) {
        const state = this.running.get(workflowId);
        if (state) {
            state.status = 'failed';
            state.completedAt = new Date().toISOString();
            this.running.delete(workflowId);
            this.logger.info({ workflowId }, 'Workflow cancelled');
        }
    }
    async execute(workflowName, trigger, sourceMessage) {
        let definition = this.registry.get(workflowName);
        if (!definition) {
            const resolved = this.workflowMap.get(workflowName);
            if (resolved)
                definition = this.registry.get(resolved.type);
        }
        if (!definition) {
            this.logger.error({ workflowName }, 'Workflow not registered');
            return;
        }
        if (this.running.size >= this.maxConcurrent) {
            this.logger.warn({ workflowName, running: this.running.size }, 'Max concurrent workflows reached — rejecting');
            return;
        }
        const workflowId = uuid();
        const state = {
            id: workflowId,
            name: workflowName,
            status: 'running',
            currentStep: 0,
            data: {},
            startedAt: new Date().toISOString(),
        };
        this.running.set(workflowId, state);
        bus.emit('workflow.started', { workflowId, name: workflowName, state });
        this.logger.info({ workflowId, name: workflowName }, 'Workflow started');
        const ctx = this.buildContext(state, trigger, sourceMessage);
        for (let i = 0; i < definition.steps.length; i++) {
            const step = definition.steps[i];
            state.currentStep = i;
            bus.emit('workflow.step', {
                workflowId,
                stepName: step.name,
                stepIndex: i,
            });
            this.logger.info({ workflowId, step: step.name, index: i }, 'Executing step');
            try {
                await step.execute(ctx);
            }
            catch (error) {
                const err = error;
                this.logger.error({ workflowId, step: step.name, err }, 'Step failed');
                if (definition.onError) {
                    const action = await definition.onError(ctx, err, step.name);
                    if (action === 'retry') {
                        i--;
                        continue;
                    }
                    if (action === 'skip')
                        continue;
                }
                // Default: abort
                state.status = 'failed';
                state.completedAt = new Date().toISOString();
                this.running.delete(workflowId);
                bus.emit('workflow.completed', {
                    workflowId,
                    name: workflowName,
                    result: 'failure',
                    error: err.message,
                });
                return;
            }
        }
        state.status = 'completed';
        state.completedAt = new Date().toISOString();
        this.running.delete(workflowId);
        bus.emit('workflow.completed', {
            workflowId,
            name: workflowName,
            result: 'success',
        });
        this.logger.info({ workflowId, name: workflowName }, 'Workflow completed');
    }
    buildContext(state, trigger, sourceMessage) {
        const resolvedWf = this.workflowMap.get(trigger.workflowName);
        return {
            state,
            trigger,
            sourceMessage,
            bus,
            config: this.config,
            logger: this.logger.child({ workflow: trigger.workflowName, workflowId: state.id }),
            workflowOptions: resolvedWf?.options ?? {},
            storageAdapter: this.storageAdapter,
            mediaStorage: this.mediaStorage,
            emitSend: (req) => {
                const requestId = uuid();
                return this.requestResponse('message.send', { ...req, requestId, workflowId: state.id }, 'message.sent', (r) => r.requestId === requestId, 30000);
            },
            emitStorageSave: (req) => {
                const requestId = uuid();
                return this.requestResponse('storage.save', { ...req, requestId, workflowId: state.id }, 'storage.saved', (r) => r.requestId === requestId, 15000);
            },
            emitAIRequest: (req) => {
                const requestId = uuid();
                return this.requestResponse('ai.request', { ...req, requestId, workflowId: state.id }, 'ai.response', (r) => r.requestId === requestId, 60000);
            },
            waitForEvent: (event, filter, timeoutMs) => this.waitForEvent(event, filter, timeoutMs),
        };
    }
    requestResponse(reqEvent, reqPayload, resEvent, filter, timeoutMs) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                bus.off(resEvent, handler);
                reject(new Error(`Timeout waiting for ${String(resEvent)}`));
            }, timeoutMs);
            const handler = (payload) => {
                if (filter(payload)) {
                    clearTimeout(timer);
                    bus.off(resEvent, handler);
                    resolve(payload);
                }
            };
            bus.on(resEvent, handler);
            bus.emit(reqEvent, reqPayload);
        });
    }
    waitForEvent(event, filter, timeoutMs) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                bus.off(event, handler);
                reject(new Error(`Timeout waiting for ${String(event)}`));
            }, timeoutMs);
            const handler = (payload) => {
                if (filter(payload)) {
                    clearTimeout(timer);
                    bus.off(event, handler);
                    resolve(payload);
                }
            };
            bus.on(event, handler);
        });
    }
}
//# sourceMappingURL=workflow-engine.js.map