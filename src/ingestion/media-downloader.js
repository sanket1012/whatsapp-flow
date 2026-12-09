import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { bus } from '../core/event-bus.js';
export class MediaDownloader {
    logger;
    constructor(logger) {
        this.logger = logger.child({ module: 'media-downloader' });
    }
    async download(raw, messageId, chatId) {
        try {
            const msg = raw.message;
            if (!msg)
                return null;
            const mediaMsg = msg.imageMessage ||
                msg.videoMessage ||
                msg.documentMessage ||
                msg.audioMessage;
            if (!mediaMsg)
                return null;
            const buffer = (await downloadMediaMessage(raw, 'buffer', {}));
            const mimetype = mediaMsg.mimetype || 'application/octet-stream';
            const ext = mimetype.split('/')[1] || 'bin';
            const filename = (msg.documentMessage?.fileName) ||
                `media_${Date.now()}.${ext}`;
            this.logger.info({ messageId, chatId, mimetype, size: buffer.length }, 'Media downloaded');
            bus.emit('message.media.downloaded', {
                messageId,
                chatId,
                buffer,
                mimetype,
                filename,
            });
            return { buffer, mimetype, filename };
        }
        catch (err) {
            this.logger.error({ err, messageId }, 'Failed to download media');
            return null;
        }
    }
}
//# sourceMappingURL=media-downloader.js.map