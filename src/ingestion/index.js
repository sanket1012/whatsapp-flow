import { bus } from '../core/event-bus.js';
import { MessageParser } from './message-parser.js';
import { MediaDownloader } from './media-downloader.js';
import { rawMessageStore } from '../core/raw-message-store.js';
import * as fs from 'fs';
import * as path from 'path';
import { request as httpRequest } from 'node:http';
const MEDIA_STORE_DIR = path.resolve('./media_store');
const AGENT_URL = process.env.AGENT_URL ?? 'http://localhost:8000';
/** Delete a media_store file that will never reach S3 (the agent deletes it after uploading). */
function removeLocalMedia(localPath) {
    if (!localPath)
        return;
    try {
        fs.rmSync(localPath, { force: true });
    }
    catch { /* ignore */ }
}
function postToIngest(payload, log, localPath = null) {
    const body = JSON.stringify(payload);
    const url = new URL(`${AGENT_URL}/ingest`);
    const req = httpRequest({ hostname: url.hostname, port: url.port || 80, path: url.pathname, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        if (res.statusCode && res.statusCode >= 400) {
            log.warn({ status: res.statusCode }, 'Ingest returned error');
            removeLocalMedia(localPath);
        }
        res.resume(); // drain
    });
    req.on('error', (err) => {
        log.warn({ err }, 'Failed to POST to /ingest');
        removeLocalMedia(localPath);
    });
    req.write(body);
    req.end();
}
const MESSAGE_CACHE_DIR = './message_cache';
function writeToCacheDir(chatId, messageId, data) {
    try {
        const safeChat = chatId.replace(/[^a-zA-Z0-9_\-]/g, '_');
        const safeMsg = messageId.replace(/[^a-zA-Z0-9_\-]/g, '_');
        const dir = path.join(MESSAGE_CACHE_DIR, safeChat);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${safeMsg}.json`), JSON.stringify(data), 'utf8');
    }
    catch { /* non-fatal */ }
}
let currentResolved;
/** Hot-reload ingestion targets after config change. */
export function reloadIngestionConfig(resolved) {
    currentResolved = resolved;
}
export function initIngestion(resolved, logger, baileysClient) {
    currentResolved = resolved;
    const log = logger.child({ module: 'ingestion' });
    const parser = new MessageParser(resolved, logger);
    const mediaDownloader = new MediaDownloader(logger);
    // Initialize the persistent raw-message cache (cleanup old disk files, start 24h interval)
    rawMessageStore.init();
    bus.on('message.raw', ({ message, chatId, isHistorical }) => {
        const parsed = parser.parse(message, chatId);
        if (!parsed) {
            log.debug({ chatId, id: message.key.id }, 'Message filtered out');
            return;
        }
        const target = currentResolved.ingestionTargets.get(chatId);
        log.info({
            messageId: parsed.messageId,
            chatName: parsed.chatName,
            from: parsed.contactName,
            needsStorage: target?.needsStorage ?? false,
            hasMedia: !!parsed.mediaFilename,
            isHistorical,
        }, 'Message parsed');
        // Persist raw message to disk cache ONLY for chats with captureMedia enabled.
        // The presence of a disk cache file is later used as the indicator that a
        // Drive upload was intended — enabling orphaned-upload recovery on restart.
        if (target?.captureMedia) {
            rawMessageStore.set(parsed.messageId, chatId, message);
        }
        // Always write a lightweight cache entry for every monitored chat so the
        // Next.js UI can discover live groups and display messages in the dashboard.
        const realGroupName = baileysClient?.getGroupName(chatId) ?? parsed.chatName;
        writeToCacheDir(chatId, parsed.messageId, {
            messageId: parsed.messageId,
            chatId,
            groupName: realGroupName,
            storedAt: Date.now(),
            message: {
                pushName: parsed.contactName,
                messageTimestamp: message.messageTimestamp,
                key: message.key,
                message: message.message,
            },
        });
        // Always emit parsed event (trigger engine listens)
        bus.emit('message.parsed', { message: parsed, isHistorical });
        // POST to FastAPI /ingest — if media, download first to get real local path
        if (target) {
            const hasMedia = !!parsed.mediaFilename && target.captureMedia;
            if (hasMedia) {
                // Download media, save to media_store, then POST with real path
                (async () => {
                    let localPath = null;
                    let filePath = null;
                    try {
                        const dl = await mediaDownloader.download(message, parsed.messageId, chatId);
                        if (dl) {
                            const safeFilename = parsed.mediaFilename;
                            const mediaDir = MEDIA_STORE_DIR;
                            fs.mkdirSync(mediaDir, { recursive: true });
                            filePath = path.join(mediaDir, safeFilename);
                            fs.writeFileSync(filePath, dl.buffer);
                            localPath = filePath;
                        }
                    }
                    catch (err) {
                        log.warn({ err, messageId: parsed.messageId }, 'Media download failed — ingesting without attachment');
                        removeLocalMedia(filePath); // partial write (e.g. disk full)
                    }
                    postToIngest({
                        message_id: parsed.messageId,
                        timestamp: parsed.timestamp,
                        group_id: parsed.chatId,
                        sender: parsed.contactName,
                        sender_phone: parsed.phoneNumber,
                        text: parsed.text,
                        message_type: 'media',
                        attachments: localPath ? [{
                                filename: parsed.mediaFilename,
                                mimetype: parsed.mediaMimetype ?? 'application/octet-stream',
                                local_path: localPath,
                                caption: '',
                            }] : [],
                    }, logger, localPath);
                })().catch((err) => log.error({ err, messageId: parsed.messageId }, 'Media ingest failed'));
            }
            else {
                postToIngest({
                    message_id: parsed.messageId,
                    timestamp: parsed.timestamp,
                    group_id: parsed.chatId,
                    sender: parsed.contactName,
                    sender_phone: parsed.phoneNumber,
                    text: parsed.text,
                    message_type: parsed.mediaFilename ? 'media' : 'conversation',
                    attachments: [],
                }, logger);
            }
        }
    });
    // Handle media recovery requests from the storage module.
    // Fires on connection.open for any rows where the Drive upload never completed.
    bus.on('media.recover.needed', ({ messageId, chatId }) => {
        const rawMsg = rawMessageStore.get(messageId);
        if (!rawMsg) {
            log.warn({ messageId }, 'Media recovery: no cached WAMessage on disk, skipping');
            return;
        }
        log.info({ messageId, chatId }, 'Media recovery: re-downloading for Drive upload');
        mediaDownloader.download(rawMsg, messageId, chatId).catch((err) => {
            log.error({ err, messageId }, 'Media recovery download failed');
        });
    });
    const targetEntries = Object.fromEntries([...resolved.ingestionTargets.entries()].map(([id, t]) => [
        t.chatAlias,
        { needsStorage: t.needsStorage, captureMedia: t.captureMedia },
    ]));
    log.info({ targets: targetEntries }, 'Ingestion module initialized');
}
export { BaileysClient } from './baileys-client.js';
export { MessageParser } from './message-parser.js';
export { MediaDownloader } from './media-downloader.js';
//# sourceMappingURL=index.js.map