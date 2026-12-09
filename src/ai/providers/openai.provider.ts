import type { IAIProvider } from '../ai-provider.js';

export class OpenAIProvider implements IAIProvider {
  name = 'openai';
  private client: any = null;
  private defaultModel: string;
  private defaultMaxTokens: number;

  constructor(config: { model: string; maxTokens: number }) {
    this.defaultModel = config.model;
    this.defaultMaxTokens = config.maxTokens;
  }

  async initialize(): Promise<void> {
    const { default: OpenAI } = await import('openai');
    this.client = new OpenAI({ maxRetries: 3 });
  }

  async complete(request: {
    systemPrompt?: string;
    userPrompt: string;
    maxTokens?: number;
    temperature?: number;
    model?: string;
  }): Promise<{ content: string; tokensUsed: number }> {
    if (!this.client) throw new Error('OpenAI provider not initialized');

    const messages: any[] = [];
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

  isAvailable(): boolean {
    return !!process.env.OPENAI_API_KEY;
  }
}
