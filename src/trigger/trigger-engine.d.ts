import type { TriggerDefinition, TriggerMatch, WaMessage } from '../core/types.js';
import type { Logger } from '../core/logger.js';
export declare class TriggerEngine {
    private triggers;
    private cooldowns;
    private logger;
    constructor(logger: Logger);
    register(definition: TriggerDefinition): void;
    registerAll(definitions: TriggerDefinition[]): void;
    remove(name: string): void;
    evaluate(message: WaMessage): TriggerMatch | null;
    private matchPattern;
}
//# sourceMappingURL=trigger-engine.d.ts.map