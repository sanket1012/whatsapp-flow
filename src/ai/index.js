import { bus } from '../core/event-bus.js';
import { AIRouter } from './ai-router.js';
import { ClaudeProvider } from './providers/claude.provider.js';
import { OpenAIProvider } from './providers/openai.provider.js';
import { OllamaProvider } from './providers/ollama.provider.js';
import { GeminiProvider } from './providers/gemini.provider.js';
export function initAI(config, logger) {
    const log = logger.child({ module: 'ai' });
    const router = new AIRouter(logger);
    const aiConfig = config.ai;
    if (!aiConfig) {
        log.info('AI not configured — module disabled');
        setupPassthrough(log);
        return;
    }
    // Register providers based on config
    if (aiConfig.providers?.claude) {
        const provider = new ClaudeProvider(aiConfig.providers.claude);
        if (provider.isAvailable()) {
            provider.initialize().then(() => {
                router.registerProvider(provider);
                log.info('Claude provider initialized');
            }).catch((err) => {
                log.warn({ err }, 'Claude provider failed to initialize');
            });
        }
        else {
            log.debug('Claude provider not available (no API key)');
        }
    }
    if (aiConfig.providers?.openai) {
        const provider = new OpenAIProvider(aiConfig.providers.openai);
        if (provider.isAvailable()) {
            provider.initialize().then(() => {
                router.registerProvider(provider);
                log.info('OpenAI provider initialized');
            }).catch((err) => {
                log.warn({ err }, 'OpenAI provider failed to initialize');
            });
        }
        else {
            log.debug('OpenAI provider not available (no API key)');
        }
    }
    if (aiConfig.providers?.ollama) {
        const provider = new OllamaProvider(aiConfig.providers.ollama);
        // Don't initialize Ollama eagerly — it may not be running
        router.registerProvider(provider);
        log.info('Ollama provider registered (lazy initialization)');
    }
    if (aiConfig.providers?.gemini) {
        const provider = new GeminiProvider(process.env.GEMINI_API_KEY, aiConfig.providers.gemini.model);
        if (provider.isAvailable()) {
            provider.initialize().then(() => {
                router.registerProvider(provider);
                log.info('Gemini provider initialized');
            }).catch((err) => {
                log.warn({ err }, 'Gemini provider failed to initialize');
            });
        }
        else {
            log.debug('Gemini provider not available (no API key)');
        }
    }
    router.setDefaultProvider(aiConfig.defaultProvider);
    // Handle AI request events
    bus.on('ai.request', async (request) => {
        const response = await router.route(request);
        bus.emit('ai.response', response);
    });
    log.info({ defaultProvider: aiConfig.defaultProvider }, 'AI module initialized');
}
function setupPassthrough(log) {
    bus.on('ai.request', (request) => {
        log.warn({ requestId: request.requestId }, 'AI request received but AI is disabled');
        bus.emit('ai.response', {
            requestId: request.requestId,
            success: false,
            error: 'AI module not configured',
            workflowId: request.workflowId,
        });
    });
}
//# sourceMappingURL=index.js.map