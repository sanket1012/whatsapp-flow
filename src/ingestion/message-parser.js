export class MessageParser {
    chatNameMap;
    logger;
    constructor(resolved, logger) {
        this.logger = logger.child({ module: 'message-parser' });
        this.chatNameMap = resolved.chatNameMap;
    }
    parse(raw, chatId) {
        try {
            const msg = raw.message;
            if (!msg)
                return null;
            // Skip protocol/system messages
            if (msg.protocolMessage || msg.reactionMessage) {
                return null;
            }
            const text = this.extractText(msg);
            const mediaInfo = this.extractMediaInfo(msg);
            // Skip messages with no text and no media
            if (!text && !mediaInfo)
                return null;
            const timestamp = raw.messageTimestamp
                ? new Date(typeof raw.messageTimestamp === 'number'
                    ? raw.messageTimestamp * 1000
                    : Number(raw.messageTimestamp) * 1000)
                : new Date();
            const phoneNumber = this.extractPhoneNumber(raw, chatId);
            const messageId = `${raw.key.fromMe ? 'true' : 'false'}_${chatId}_${raw.key.id}`;
            const mentions = this.extractMentions(msg);
            return {
                messageId,
                timestamp: timestamp.toISOString(),
                phoneNumber,
                contactName: raw.pushName || phoneNumber,
                chatId,
                chatName: this.chatNameMap.get(chatId) || chatId,
                messageDate: this.formatDate(timestamp),
                messageTime: this.formatTime(timestamp),
                text: text || '',
                mediaFilename: mediaInfo?.filename,
                mediaMimetype: mediaInfo?.mimetype,
                mediaDriveId: undefined,
                forwardedTime: undefined,
                isForwarded: false,
                mentions: mentions.length > 0 ? mentions : undefined,
            };
        }
        catch (err) {
            this.logger.error({ err, messageId: raw.key.id }, 'Failed to parse message');
            return null;
        }
    }
    extractText(msg) {
        if (!msg)
            return undefined;
        return (msg.conversation ||
            msg.extendedTextMessage?.text ||
            msg.imageMessage?.caption ||
            msg.videoMessage?.caption ||
            msg.documentMessage?.caption ||
            undefined);
    }
    extractMediaInfo(msg) {
        if (!msg)
            return undefined;
        if (msg.imageMessage) {
            const ext = msg.imageMessage.mimetype?.split('/')?.[1] || 'jpg';
            return {
                mimetype: msg.imageMessage.mimetype || 'image/jpeg',
                filename: `img_${Date.now()}.${ext}`,
            };
        }
        if (msg.videoMessage) {
            const ext = msg.videoMessage.mimetype?.split('/')?.[1] || 'mp4';
            return {
                mimetype: msg.videoMessage.mimetype || 'video/mp4',
                filename: `vid_${Date.now()}.${ext}`,
            };
        }
        if (msg.documentMessage) {
            return {
                mimetype: msg.documentMessage.mimetype || 'application/octet-stream',
                filename: msg.documentMessage.fileName || `doc_${Date.now()}`,
            };
        }
        if (msg.audioMessage) {
            return {
                mimetype: msg.audioMessage.mimetype || 'audio/ogg',
                filename: `audio_${Date.now()}.ogg`,
            };
        }
        return undefined;
    }
    extractMentions(msg) {
        if (!msg)
            return [];
        // contextInfo exists on extendedTextMessage, imageMessage, videoMessage, etc.
        const contextInfo = msg.extendedTextMessage?.contextInfo ||
            msg.imageMessage?.contextInfo ||
            msg.videoMessage?.contextInfo ||
            msg.documentMessage?.contextInfo;
        const jids = contextInfo?.mentionedJid;
        if (!jids || jids.length === 0)
            return [];
        // Resolve JIDs to contact names where possible
        return jids.map((jid) => {
            const name = this.chatNameMap.get(jid);
            if (name)
                return name;
            // Strip @s.whatsapp.net / @lid suffix to get a readable identifier
            return jid.replace(/@s\.whatsapp\.net$/, '').replace(/@lid$/, '');
        });
    }
    extractPhoneNumber(raw, chatId) {
        if (chatId.endsWith('@g.us')) {
            return raw.key.participant?.replace('@s.whatsapp.net', '') || 'unknown';
        }
        return chatId.replace('@s.whatsapp.net', '');
    }
    formatDate(d) {
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yyyy = d.getFullYear();
        return `${dd}-${mm}-${yyyy}`;
    }
    formatTime(d) {
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        return `${hh}:${mm}`;
    }
}
//# sourceMappingURL=message-parser.js.map