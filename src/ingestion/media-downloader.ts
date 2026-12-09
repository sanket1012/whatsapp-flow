import { downloadMediaMessage, type WAMessage } from '@whiskeysockets/baileys';
import { bus } from '../core/event-bus.js';
import type { Logger } from '../core/logger.js';

export class MediaDownloader {
  private logger: Logger;

  constructor(logger: Logger) {
    this.logger = logger.child({ module: 'media-downloader' });
  }

  async download(
    raw: WAMessage,
    messageId: string,
    chatId: string,
  ): Promise<{ buffer: Buffer; mimetype: string; filename: string } | null> {
    try {
      const msg = raw.message;
      if (!msg) return null;

      const mediaMsg =
        msg.imageMessage ||
        msg.videoMessage ||
        msg.documentMessage ||
        msg.audioMessage;
      if (!mediaMsg) return null;

      const buffer = (await downloadMediaMessage(
        raw,
        'buffer',
        {},
      )) as Buffer;

      const mimetype =
        (mediaMsg as any).mimetype || 'application/octet-stream';
      const ext = mimetype.split('/')[1] || 'bin';
      const filename =
        (msg.documentMessage?.fileName) ||
        `media_${Date.now()}.${ext}`;

      this.logger.info(
        { messageId, chatId, mimetype, size: buffer.length },
        'Media downloaded',
      );

      bus.emit('message.media.downloaded', {
        messageId,
        chatId,
        buffer,
        mimetype,
        filename,
      });

      return { buffer, mimetype, filename };
    } catch (err) {
      this.logger.error({ err, messageId }, 'Failed to download media');
      return null;
    }
  }
}
