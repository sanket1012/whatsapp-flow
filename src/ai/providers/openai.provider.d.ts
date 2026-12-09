import type { IAIProvider } from '../ai-provider.js';
export declare class OpenAIProvider implements IAIProvider {
    name: string;
    private client;
    private defaultModel;
    private defaultMaxTokens;
    constructor(config: {
        model: string;
        maxTokens: number;
    });
    initialize(): Promise<void>;
    complete(request: {
        systemPrompt?: string;
        userPrompt: string;
        maxTokens?: number;
        temperature?: number;
        model?: string;
    }): Promise<{
        content: string;
        tokensUsed: number;
    }>;
    isAvailable(): boolean;
}
//# sourceMappingURL=openai.provider.d.ts.map