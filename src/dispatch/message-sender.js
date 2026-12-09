export class MessageSender {
    socket = null;
    rateLimiter;
    logger;
    queue = [];
    processing = false;
    maxQueueSize;
    constructor(rateLimiter, logger, maxQueueSize = 100) {
        this.rateLimiter = rateLimiter;
        this.logger = logger.child({ module: 'message-sender' });
        this.maxQueueSize = maxQueueSize;
    }
    setSocket(socket) {
        this.socket = socket;
    }
    async send(request) {
        if (!this.socket) {
            return {
                requestId: request.requestId,
                success: false,
                error: 'Socket not connected',
                workflowId: request.workflowId,
            };
        }
        try {
            // Rate limit
            await this.rateLimiter.acquire(request.chatId);
            let sentMsg;
            switch (request.type) {
                case 'text':
                    sentMsg = await this.socket.sendMessage(request.chatId, {
                        text: request.text || '',
                    });
                    break;
                case 'image':
                    if (!request.mediaBuffer) {
                        throw new Error('Image requires mediaBuffer');
                    }
                    sentMsg = await this.socket.sendMessage(request.chatId, {
                        image: request.mediaBuffer,
                        caption: request.caption || request.text,
                        mimetype: request.mimetype || 'image/jpeg',
                    });
                    break;
                case 'video':
                    if (!request.mediaBuffer) {
                        throw new Error('Video requires mediaBuffer');
                    }
                    sentMsg = await this.socket.sendMessage(request.chatId, {
                        video: request.mediaBuffer,
                        caption: request.caption || request.text,
                        mimetype: request.mimetype || 'video/mp4',
                    });
                    break;
                case 'document':
                    if (!request.mediaBuffer) {
                        throw new Error('Document requires mediaBuffer');
                    }
                    sentMsg = await this.socket.sendMessage(request.chatId, {
                        document: request.mediaBuffer,
                        fileName: request.filename || 'document',
                        mimetype: request.mimetype || 'application/octet-stream',
                    });
                    break;
                case 'audio':
                    if (!request.mediaBuffer) {
                        throw new Error('Audio requires mediaBuffer');
                    }
                    sentMsg = await this.socket.sendMessage(request.chatId, {
                        audio: request.mediaBuffer,
                        mimetype: request.mimetype || 'audio/ogg',
                        ptt: false,
                    });
                    break;
                case 'forward':
                    if (!request.rawMessage) {
                        throw new Error('Native forward requires rawMessage');
                    }
                    this.logger.debug({
                        requestId: request.requestId,
                        chatId: request.chatId,
                        msgKey: request.rawMessage.key,
                        msgType: request.rawMessage.message
                            ? Object.keys(request.rawMessage.message)[0]
                            : 'unknown',
                    }, 'Attempting native Baileys forward');
                    // forceForward is not in Baileys' public TS types but is read internally
                    sentMsg = await this.socket.sendMessage(request.chatId, { forward: request.rawMessage });
                    break;
                default:
                    throw new Error(`Unknown message type: ${request.type}`);
            }
            this.logger.info({
                requestId: request.requestId,
                chatId: request.chatId,
                type: request.type,
                waMessageId: sentMsg?.key?.id ?? undefined,
            }, 'Message sent');
            return {
                requestId: request.requestId,
                success: true,
                waMessageId: sentMsg?.key?.id ?? undefined,
                workflowId: request.workflowId,
            };
        }
        catch (err) {
            this.logger.error({ err, requestId: request.requestId, chatId: request.chatId }, 'Failed to send message');
            return {
                requestId: request.requestId,
                success: false,
                error: err.message,
                workflowId: request.workflowId,
            };
        }
    }
}
//# sourceMappingURL=message-sender.js.map