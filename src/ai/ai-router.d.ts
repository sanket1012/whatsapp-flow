import type { IAIProvider } from './ai-provider.js';
import type { AIRequest, AIResponse } from '../core/types.js';
import type { Logger } from '../core/logger.js';
export declare class AIRouter {
    private providers;
    private defaultProvider;
    private logger;
    constructor(logger: Logger);
    registerProvider(provider: IAIProvider): void;
    setDefaultProvider(name: string): void;
    route(request: AIRequest): Promise<AIResponse>;
}
//# sourceMappingURL=ai-router.d.ts.map