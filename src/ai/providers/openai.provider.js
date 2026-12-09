export class OpenAIProvider {
    name = 'openai';
    client = null;
    defaultModel;
    defaultMaxTokens;
    constructor(config) {
        this.defaultModel = config.model;
        this.defaultMaxTokens = config.maxTokens;
    }
    async initialize() {
        const { default: OpenAI } = await import('openai');
        this.client = new OpenAI({ maxRetries: 3 });
    }
    async complete(request) {
        if (!this.client)
            throw new Error('OpenAI provider not initialized');
        const messages = [];
        if (request.systemPrompt) {
            messages.push({ role: 'system', content: request.systemPrompt });
        }
        messages.push({ role: 'user', content: request.userPrompt });
        const response = await this.client.chat.completions.create({
            model: request.model || this.defaultModel,
            max_tokens: request.maxTokens || this.defaultMaxTokens,
            messages,
        });
        return {
            content: response.choices?.[0]?.message?.content || '',
            tokensUsed: response.usage?.total_tokens || 0,
        };
    }
    isAvailable() {
        return !!process.env.OPENAI_API_KEY;
    }
}
//# sourceMappingURL=openai.provider.js.map