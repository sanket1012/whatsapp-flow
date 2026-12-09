export class AIRouter {
    providers = new Map();
    defaultProvider = '';
    logger;
    constructor(logger) {
        this.logger = logger.child({ module: 'ai-router' });
    }
    registerProvider(provider) {
        this.providers.set(provider.name, provider);
        this.logger.info({ provider: provider.name, available: provider.isAvailable() }, 'AI provider registered');
    }
    setDefaultProvider(name) {
        if (!this.providers.has(name)) {
            this.logger.warn({ name }, 'Default provider not registered — will use first available');
        }
        this.defaultProvider = name;
    }
    async route(request) {
        const providerName = request.provider || this.defaultProvider;
        let provider = this.providers.get(providerName);
        // Fallback: try any available provider
        if (!provider || !provider.isAvailable()) {
            for (const [, p] of this.providers) {
                if (p.isAvailable()) {
                    provider = p;
                    this.logger.info({ requested: providerName, fallback: p.name }, 'Falling back to available provider');
                    break;
                }
            }
        }
        if (!provider || !provider.isAvailable()) {
            return {
                requestId: request.requestId,
                success: false,
                error: `No AI provider available (requested: ${providerName})`,
                workflowId: request.workflowId,
            };
        }
        const maxRetries = 3;
        let lastError = null;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const result = await provider.complete({
                    systemPrompt: request.systemPrompt,
                    userPrompt: request.userPrompt,
                    maxTokens: request.maxTokens,
                    model: request.model,
                });
                this.logger.info({
                    provider: provider.name,
                    tokensUsed: result.tokensUsed,
                    requestId: request.requestId,
                    attempt,
                }, 'AI request completed');
                return {
                    requestId: request.requestId,
                    success: true,
                    content: result.content,
                    tokensUsed: result.tokensUsed,
                    workflowId: request.workflowId,
                };
            }
            catch (err) {
                lastError = err;
                const status = err.status;
                const isRetryable = status === 429 || status === 529 || status >= 500;
                if (isRetryable && attempt < maxRetries) {
                    const delayMs = Math.min(1000 * 2 ** (attempt - 1), 15000);
                    this.logger.warn({
                        provider: provider.name,
                        requestId: request.requestId,
                        attempt,
                        status,
                        delayMs,
                    }, 'AI request failed, retrying');
                    await new Promise((r) => setTimeout(r, delayMs));
                    continue;
                }
                this.logger.error({ err, provider: provider.name, requestId: request.requestId, attempt }, 'AI request failed');
                break;
            }
        }
        return {
            requestId: request.requestId,
            success: false,
            error: lastError?.message || 'AI request failed after retries',
            workflowId: request.workflowId,
        };
    }
}
//# sourceMappingURL=ai-router.js.map