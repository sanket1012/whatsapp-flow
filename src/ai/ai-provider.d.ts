export interface IAIProvider {
    name: string;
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
//# sourceMappingURL=ai-provider.d.ts.map