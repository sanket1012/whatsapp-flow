import type { IAIProvider } from '../ai-provider.js';

export class ClaudeProvider implements IAIProvider {
  name = 'claude';
  private client: any = null;
  private defaultModel: string;
  private defaultMaxTokens: number;

  constructor(config: { model: string; maxTokens: number }) {
    this.defaultModel = config.model;
    this.defaultMaxTokens = config.maxTokens;
  }

  async initialize(): Promise<void> {
    // Lazy import to avoid requiring the SDK when not used
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    this.client = new Anthropic({ maxRetries: 3 });
  }

  async complete(request: {
    systemPrompt?: string;
    userPrompt: string;
    maxTokens?: number;
    temperature?: number;
    model?: string;
  }): Promise<{ content: string; tokensUsed: number }> {
    if (!this.client) throw new Error('Claude provider not initialized');

    const response = await this.client.messages.create({
      model: request.model || this.defaultModel,
      max_tokens: request.maxTokens || this.defaultMaxTokens,
      ...(request.systemPrompt && { system: request.systemPrompt }),
      messages: [{ role: 'user', content: request.userPrompt }],
    });

    const textBlock = response.content.find(
      (b: any) => b.type === 'text',
    );

    return {
      content: textBlock?.text || '',
      tokensUsed:
        (response.usage?.input_tokens || 0) +
        (response.usage?.output_tokens || 0),
    };
  }

  isAvailable(): boolean {
    return !!process.env.ANTHROPIC_API_KEY;
  }
}
