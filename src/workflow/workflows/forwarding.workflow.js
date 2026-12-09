import { rawMessageStore } from '../../core/raw-message-store.js';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export const forwardingWorkflow = {
    name: 'forwarding',
    description: 'Fetch unforwarded messages from source group and send them to the target group',
    steps: [
        {
            name: 'resolve-forwarding-params',
            execute: async (ctx) => {
                const sourceChatId = ctx.trigger.sourceChatId;
                const targetChatId = ctx.trigger.targetChatId;
                if (!sourceChatId || !targetChatId) {
                    throw new Error(`Trigger "${ctx.trigger.triggerName}" missing sourceChatId or targetChatId`);
                }
                ctx.state.data.sourceChatId = sourceChatId;
                ctx.state.data.targetChatId = targetChatId;
            },
        },
        {
            name: 'fetch-unforwarded-messages',
            execute: async (ctx) => {
                const sourceChatId = ctx.state.data.sourceChatId;
                const batchSize = ctx.workflowOptions.batchSize ?? 20;
                if (!ctx.storageAdapter) {
                    throw new Error('Storage adapter not available');
                }
                const messages = await ctx.storageAdapter.getUnforwardedMessages(sourceChatId, batchSize);
                ctx.state.data.messagesToForward = messages;
                ctx.state.data.forwardedIds = [];
            },
        },
        {
            name: 'send-messages-to-target',
            execute: async (ctx) => {
                const log = ctx.logger.child({ step: 'send-messages-to-target' });
                const targetChatId = ctx.state.data.targetChatId;
                const messages = ctx.state.data.messagesToForward;
                const forwardedIds = ctx.state.data.forwardedIds;
                const delayMs = ctx.workflowOptions.delayBetweenMessagesMs ?? 1000;
                if (messages.length === 0) {
                    await ctx.emitSend({
                        chatId: ctx.trigger.chatId,
                        type: 'text',
                        text: 'No unforwarded messages found.',
                    });
                    return;
                }
                log.info({ count: messages.length, targetChatId }, 'Starting to forward messages');
                await ctx.emitSend({
                    chatId: ctx.trigger.chatId,
                    type: 'text',
                    text: `Forwarding ${messages.length} message(s)...`,
                });
                for (const msg of messages) {
                    log.info({
                        messageId: msg.messageId,
                        hasText: !!msg.text,
                        hasMedia: !!msg.mediaMimetype,
                        mediaDriveId: msg.mediaDriveId ?? null,
                    }, 'Processing message');
                    try {
                        // ── PRIMARY: native forward via Baileys relay ────────────────────
                        const rawMsg = rawMessageStore.get(msg.messageId);
                        if (rawMsg) {
                            log.info({ messageId: msg.messageId, hasMessage: !!rawMsg.message }, 'Raw WAMessage found in cache — attempting native forward');
                            let nativeResult;
                            try {
                                nativeResult = await ctx.emitSend({
                                    chatId: targetChatId,
                                    type: 'forward',
                                    rawMessage: rawMsg,
                                });
                            }
                            catch (fwdErr) {
                                log.error({ messageId: msg.messageId, err: fwdErr }, 'Native forward threw an exception');
                                nativeResult = { success: false, error: String(fwdErr) };
                            }
                            log.info({
                                messageId: msg.messageId,
                                success: nativeResult.success,
                                error: nativeResult.error ?? null,
                                waMessageId: nativeResult.waMessageId ?? null,
                            }, 'Native forward result');
                            if (nativeResult.success) {
                                forwardedIds.push(msg.messageId);
                                await delay(delayMs);
                                continue;
                            }
                            log.warn({ messageId: msg.messageId, error: nativeResult.error }, 'Native forward failed — falling back to text+local media backup');
                        }
                        else {
                            log.warn({ messageId: msg.messageId }, 'No raw WAMessage in cache — skipping native forward, using backup');
                        }
                        // ── BACKUP: text + local media ──────────────────────────────────
                        if (msg.text) {
                            const formattedText = `*${msg.contactName}* (${msg.messageDate} ${msg.messageTime}):\n${msg.text}`;
                            const result = await ctx.emitSend({
                                chatId: targetChatId,
                                type: 'text',
                                text: formattedText,
                            });
                            log.info({ messageId: msg.messageId, success: result.success, error: result.error ?? null }, 'Backup text send result');
                            if (result.success) {
                                forwardedIds.push(msg.messageId);
                            }
                        }
                        if (msg.mediaDriveId && ctx.mediaStorage) {
                            log.info({ messageId: msg.messageId, mediaDriveId: msg.mediaDriveId }, 'Reading local media for backup send');
                            try {
                                const buffer = await ctx.mediaStorage.download(msg.mediaDriveId);
                                let mediaType;
                                if (msg.mediaMimetype?.startsWith('video/'))
                                    mediaType = 'video';
                                else if (msg.mediaMimetype?.startsWith('audio/'))
                                    mediaType = 'audio';
                                else if (msg.mediaMimetype?.startsWith('image/'))
                                    mediaType = 'image';
                                else
                                    mediaType = 'document';
                                const mediaResult = await ctx.emitSend({
                                    chatId: targetChatId,
                                    type: mediaType,
                                    mediaBuffer: buffer,
                                    mimetype: msg.mediaMimetype,
                                    caption: msg.text || undefined,
                                    filename: msg.mediaFilename,
                                });
                                log.info({ messageId: msg.messageId, mediaType, success: mediaResult.success, error: mediaResult.error ?? null }, 'Backup media send result');
                                if (mediaResult.success && !forwardedIds.includes(msg.messageId)) {
                                    forwardedIds.push(msg.messageId);
                                }
                            }
                            catch (dlErr) {
                                log.error({ messageId: msg.messageId, mediaDriveId: msg.mediaDriveId, err: dlErr }, 'Local media read failed in backup path');
                            }
                        }
                        else if (msg.mediaMimetype && !msg.mediaDriveId) {
                            log.warn({ messageId: msg.messageId, mimetype: msg.mediaMimetype }, 'Message has media but no mediaDriveId — media cannot be sent via backup path');
                        }
                        if (!msg.text && !msg.mediaDriveId) {
                            log.warn({ messageId: msg.messageId }, 'No text and no Drive ID — marking as forwarded to avoid infinite retry');
                            forwardedIds.push(msg.messageId);
                        }
                    }
                    catch (outerErr) {
                        log.error({ messageId: msg.messageId, err: outerErr }, 'Unexpected error processing message — skipping to next');
                    }
                    await delay(delayMs);
                }
                log.info({ forwarded: forwardedIds.length, total: messages.length }, 'Forward loop complete');
                ctx.state.data.forwardedIds = forwardedIds;
            },
        },
        {
            name: 'mark-forwarded-in-storage',
            execute: async (ctx) => {
                const sourceChatId = ctx.state.data.sourceChatId;
                const forwardedIds = ctx.state.data.forwardedIds;
                if (forwardedIds.length === 0)
                    return;
                if (!ctx.storageAdapter) {
                    throw new Error('Storage adapter not available');
                }
                const now = new Date().toISOString();
                await ctx.storageAdapter.markAsForwarded(sourceChatId, forwardedIds, now);
                await ctx.emitSend({
                    chatId: ctx.trigger.chatId,
                    type: 'text',
                    text: `Forwarded ${forwardedIds.length} message(s) successfully.`,
                });
            },
        },
    ],
    onError: async (ctx, error, stepName) => {
        ctx.bus.emit('error', {
            module: 'forwarding-workflow',
            error,
            context: { stepName, workflowId: ctx.state.id },
        });
        try {
            await ctx.emitSend({
                chatId: ctx.trigger.chatId,
                type: 'text',
                text: `Forwarding error at step "${stepName}": ${error.message}`,
            });
        }
        catch {
            // Can't send error notification
        }
        return 'abort';
    },
    timeoutMs: 120000,
};
//# sourceMappingURL=forwarding.workflow.js.map