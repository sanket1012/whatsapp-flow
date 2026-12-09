import type { IAIProvider } from '../ai-provider.ts';
export declare class GeminiProvider implements IAIProvider {
    readonly name = "gemini";
    private client;
    private apiKey;
    private defaultModel;
    constructor(apiKey: string, model?: string);
    initialize(): Promise<void>;
    isAvailable(): boolean;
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
}
//# sourceMappingURL=gemini.provider.d.ts.map