import { type WAMessage } from '@whiskeysockets/baileys';
import type { Logger } from '../core/logger.js';
export declare class MediaDownloader {
    private logger;
    constructor(logger: Logger);
    download(raw: WAMessage, messageId: string, chatId: string): Promise<{
        buffer: Buffer;
        mimetype: string;
        filename: string;
    } | null>;
}
//# sourceMappingURL=media-downloader.d.ts.map