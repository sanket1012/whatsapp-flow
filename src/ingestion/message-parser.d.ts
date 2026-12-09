import type { WAMessage } from '@whiskeysockets/baileys';
import type { WaMessage } from '../core/types.js';
import type { ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
export declare class MessageParser {
    private chatNameMap;
    private logger;
    constructor(resolved: ResolvedConfig, logger: Logger);
    parse(raw: WAMessage, chatId: string): WaMessage | null;
    private extractText;
    private extractMediaInfo;
    private extractMentions;
    private extractPhoneNumber;
    private formatDate;
    private formatTime;
}
//# sourceMappingURL=message-parser.d.ts.map