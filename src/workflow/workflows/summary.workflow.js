import { getActionItemEngine } from '../../action-items/index.js';
const DEFAULT_SYSTEM_PROMPT = 'You are a helpful assistant that summarizes WhatsApp group conversations concisely. Use bullet points for clarity. Keep it under 500 words.';
export const summaryWorkflow = {
    name: 'summary',
    description: 'Summarize recent messages from the source chat using AI',
    steps: [
        {
            name: 'fetch-data',
            execute: async (ctx) => {
                if (!ctx.storageAdapter) {
                    throw new Error('Storage adapter not available');
                }
                const dataSources = ctx.workflowOptions.dataSources ?? [
                    'messages',
                ];
                const maxMessages = ctx.workflowOptions.maxMessages ?? 50;
                // Fetch messages if needed
                if (dataSources.includes('messages')) {
                    const messages = await ctx.storageAdapter.getUnforwardedMessages(ctx.trigger.sourceChatId, maxMessages);
                    ctx.state.data.messages = messages;
                }
                // Fetch action items if needed
                if (dataSources.includes('actionItems')) {
                    const engine = getActionItemEngine();
                    if (engine) {
                        const worldName = engine.getWorldNameForChat(ctx.trigger.sourceChatId);
                        if (worldName) {
                            // On-demand delta: process any new messages before fetching items
                            await engine.processWorld(worldName);
                            const openItems = await engine.getOpenItems(worldName);
                            ctx.state.data.actionItems = openItems;
                        }
                    }
                }
                // Skip AI if no data was fetched
                const messages = ctx.state.data.messages;
                const actionItems = ctx.state.data.actionItems;
                if ((!messages || messages.length === 0) &&
                    (!actionItems || actionItems.length === 0)) {
                    ctx.state.data.skipAI = true;
                }
                ctx.state.data.dataSources = dataSources;
            },
        },
        {
            name: 'generate-response',
            execute: async (ctx) => {
                if (ctx.state.data.skipAI)
                    return;
                const messages = ctx.state.data.messages;
                const actionItems = ctx.state.data.actionItems;
                const args = ctx.trigger.params.args;
                // Build template variable values
                const messagesText = messages && messages.length > 0
                    ? messages
                        .map((m) => `[${m.messageDate} ${m.messageTime}] ${m.contactName}: ${m.text}`)
                        .join('\n')
                    : '';
                const actionItemsText = actionItems && actionItems.length > 0
                    ? actionItems
                        .map((item) => `- ${item.description} (Assignee: ${item.assignee}, Confidence: ${item.confidence})`)
                        .join('\n')
                    : '';
                const chatName = ctx.config.chats[Object.keys(ctx.config.chats).find((alias) => ctx.config.chats[alias].id === ctx.trigger.sourceChatId) || '']?.name || ctx.trigger.sourceChatId;
                // Resolve prompts: use config overrides or defaults
                const systemPrompt = ctx.workflowOptions.systemPrompt ??
                    DEFAULT_SYSTEM_PROMPT;
                let userPrompt;
                if (ctx.workflowOptions.userPrompt) {
                    // Template variable substitution
                    userPrompt = ctx.workflowOptions.userPrompt
                        .replace(/\{messages\}/g, messagesText)
                        .replace(/\{actionItems\}/g, actionItemsText)
                        .replace(/\{groupName\}/g, chatName);
                }
                else if (args) {
                    userPrompt = `${args}\n\nConversation:\n${messagesText}`;
                }
                else {
                    userPrompt = `Summarize the following WhatsApp conversation. Highlight key topics, decisions, and action items.\n\nConversation:\n${messagesText}`;
                }
                const aiResponse = await ctx.emitAIRequest({
                    systemPrompt,
                    userPrompt,
                    maxTokens: 1024,
                });
                if (!aiResponse.success) {
                    throw new Error(aiResponse.error || 'AI request failed');
                }
                ctx.state.data.summary = aiResponse.content;
            },
        },
        {
            name: 'send-response',
            execute: async (ctx) => {
                if (ctx.state.data.skipAI) {
                    await ctx.emitSend({
                        chatId: ctx.trigger.chatId,
                        type: 'text',
                        text: 'No recent data to process.',
                    });
                    return;
                }
                const summary = ctx.state.data.summary;
                await ctx.emitSend({
                    chatId: ctx.trigger.chatId,
                    type: 'text',
                    text: `*Summary*\n\n${summary}`,
                });
            },
        },
    ],
    onError: async (ctx, error, _stepName) => {
        try {
            await ctx.emitSend({
                chatId: ctx.trigger.chatId,
                type: 'text',
                text: `Summary error: ${error.message}`,
            });
        }
        catch {
            // ignore
        }
        return 'abort';
    },
    timeoutMs: 90000,
};
//# sourceMappingURL=summary.workflow.js.map