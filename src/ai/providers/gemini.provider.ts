import { GoogleGenAI } from '@google/genai';
import type { IAIProvider } from '../ai-provider.ts';

export class GeminiProvider implements IAIProvider {
  readonly name = 'gemini';
  private client: GoogleGenAI | null = null;
  private apiKey: string;
  private defaultModel: string;

  constructor(apiKey: string, model = 'gemini-2.0-flash') {
    this.apiKey = apiKey;
    this.defaultModel = model;
  }

  async initialize(): Promise<void> {
    this.client = new GoogleGenAI({ apiKey: this.apiKey });
  }

  isAvailable(): boolean {
    return this.client !== null;
  }

  async complete(request: {
    systemPrompt?: string;
    userPrompt: string;
    maxTokens?: number;
    temperature?: number;
    model?: string;
  }): Promise<{ content: string; tokensUsed: number }> {
    if (!this.client) throw new Error('GeminiProvider not initialized');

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