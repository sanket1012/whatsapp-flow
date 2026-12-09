export class ClaudeProvider {
    name = 'claude';
    client = null;
    defaultModel;
    defaultMaxTokens;
    constructor(config) {
        this.defaultModel = config.model;
        this.defaultMaxTokens = config.maxTokens;
    }
    async initialize() {
        // Lazy import to avoid requiring the SDK when not used
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        this.client = new Anthropic({ maxRetries: 3 });
    }
    async complete(request) {
        if (!this.client)
            throw new Error('Claude provider not initialized');
        const response = await this.client.messages.create({
            model: request.model || this.defaultModel,
            max_tokens: request.maxTokens || this.defaultMaxTokens,
            ...(request.systemPrompt && { system: request.systemPrompt }),
            messages: [{ role: 'user', content: request.userPrompt }],
        });
        const textBlock = response.content.find((b) => b.type === 'text');
        return {
            content: textBlock?.text || '',
            tokensUsed: (response.usage?.input_tokens || 0) +
                (response.usage?.output_tokens || 0),
        };
    }
    isAvailable() {
        return !!process.env.ANTHROPIC_API_KEY;
    }
}
//# sourceMappingURL=claude.provider.js.map