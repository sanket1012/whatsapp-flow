import type { IAIProvider } from '../ai-provider.js';

export class OllamaProvider implements IAIProvider {
  name = 'ollama';
  private endpoint: string;
  private defaultModel: string;
  private defaultMaxTokens: number;

  constructor(config: { endpoint: string; model: string; maxTokens: number }) {
    this.endpoint = config.endpoint;
    this.defaultModel = config.model;
    this.defaultMaxTokens = config.maxTokens;
  }

  async initialize(): Promise<void> {
    try {
      const res = await fetch(`${this.endpoint}/api/tags`);
      if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
    } catch (err) {
      throw new Error(
        `Ollama not reachable at ${this.endpoint}: ${(err as Error).message}`,
      );
    }
  }

  async complete(request: {
    systemPrompt?: string;
    userPrompt: string;
    maxTokens?: number;
    temperature?: number;
    model?: string;
  }): Promise<{ content: string; tokensUsed: number }> {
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

    const data = (await res.json()) as {
      response: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };

    return {
      content: data.response,
      tokensUsed:
        (data.prompt_eval_count || 0) + (data.eval_count || 0),
    };
  }

  isAvailable(): boolean {
    return true; // Always "available" — errors caught in complete()
  }
}
