import type { IAIProvider } from '../ai-provider.js';
export declare class OllamaProvider implements IAIProvider {
    name: string;
    private endpoint;
    private defaultModel;
    private defaultMaxTokens;
    constructor(config: {
        endpoint: string;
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
//# sourceMappingURL=ollama.provider.d.ts.map