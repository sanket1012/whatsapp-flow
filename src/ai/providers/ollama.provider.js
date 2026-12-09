export class OllamaProvider {
    name = 'ollama';
    endpoint;
    defaultModel;
    defaultMaxTokens;
    constructor(config) {
        this.endpoint = config.endpoint;
        this.defaultModel = config.model;
        this.defaultMaxTokens = config.maxTokens;
    }
    async initialize() {
        try {
            const res = await fetch(`${this.endpoint}/api/tags`);
            if (!res.ok)
                throw new Error(`Ollama returned ${res.status}`);
        }
        catch (err) {
            throw new Error(`Ollama not reachable at ${this.endpoint}: ${err.message}`);
        }
    }
    async complete(request) {
        const res = await fetch(`${this.endpoint}/api/generate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: request.model || this.defaultModel,
                prompt: request.userPrompt,
                system: request.systemPrompt,
                stream: false,
                options: {
                    num_predict: request.maxTokens || this.defaultMaxTokens,
                },
            }),
        });
        if (!res.ok) {
            throw new Error(`Ollama returned ${res.status}: ${await res.text()}`);
        }
        const data = (await res.json());
        return {
            content: data.response,
            tokensUsed: (data.prompt_eval_count || 0) + (data.eval_count || 0),
        };
    }
    isAvailable() {
        return true; // Always "available" — errors caught in complete()
    }
}
//# sourceMappingURL=ollama.provider.js.map