import { GoogleGenAI } from '@google/genai';
export class GeminiProvider {
    name = 'gemini';
    client = null;
    apiKey;
    defaultModel;
    constructor(apiKey, model = 'gemini-2.0-flash') {
        this.apiKey = apiKey;
        this.defaultModel = model;
    }
    async initialize() {
        this.client = new GoogleGenAI({ apiKey: this.apiKey });
    }
    isAvailable() {
        return this.client !== null;
    }
    async complete(request) {
        if (!this.client)
            throw new Error('GeminiProvider not initialized');
        const response = await this.client.models.generateContent({
            model: request.model ?? this.defaultModel,
            contents: request.userPrompt,
            config: {
                ...(request.systemPrompt && { systemInstruction: request.systemPrompt }),
                ...(request.maxTokens && { maxOutputTokens: request.maxTokens }),
                ...(request.temperature !== undefined && { temperature: request.temperature }),
            },
        });
        return {
            content: response.text ?? '',
            tokensUsed: response.usageMetadata?.totalTokenCount ?? 0,
        };
    }
}
//# sourceMappingURL=gemini.provider.js.map