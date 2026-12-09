// Multi-tenant Baileys manager: one WhatsApp socket per non-admin user id.
// Each user's session credentials live under ./auth_store/user-<userId>/ and
// their inbound messages are posted to the Python agent with owner_user_id.
//
// This runs ALONGSIDE the existing admin singleton BaileysClient — the legacy
// admin flow is not touched. Requests for non-admins go through /mt/* routes
// while admin continues to use /status, /groups, etc.

import {
    makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
    downloadMediaMessage,
} from '@whiskeysockets/baileys';
import { rm, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import NodeCache from 'node-cache';

const AUTH_ROOT = path.resolve('./auth_store');
const MEDIA_ROOT = path.resolve('./media_store');
const AGENT_URL = process.env.AGENT_URL ?? 'http://localhost:8000';

/**
 * Very small filesystem-safe transform so user ids never contain path separators.
 * We only accept UUIDs anyway, but this is defense in depth.
 */
function userAuthDir(userId) {
    const clean = String(userId).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!clean) throw new Error('invalid userId');
    return path.join(AUTH_ROOT, `user-${clean}`);
}

class UserSession {
    constructor(userId, logger) {
        this.userId = userId;
        this.logger = logger.child({ module: 'mt-baileys', userId });
        this.sock = null;
        this.qrString = null;
        this.status = 'disconnected'; // disconnected | qr | connecting | connected
        this.retryCount = 0;
        this.reconnectTimer = null;
        this.msgRetryCache = new NodeCache();
        this.groupNames = new Map();
        this.contactNames = new Map();
        this.closing = false;
    }

    async ensureConnected() {
        if (this.status === 'connecting' || this.status === 'connected') return;
        await this._connect();
    }

    async _connect() {
        if (this.sock) {
            try { this.sock.end(undefined); } catch { /* ignore */ }
            this.sock = null;
        }
        this.status = 'connecting';
        const { state, saveCreds } = await useMultiFileAuthState(userAuthDir(this.userId));
        const { version } = await fetchLatestBaileysVersion();
        this.logger.info({ version }, 'starting socket');

        this.sock = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, this.logger),
            },
            // Full history sync so users see their existing messages after pairing,
            // not just the ones that arrive after the socket is up.
            syncFullHistory: true,
            markOnlineOnConnect: false,
            msgRetryCounterCache: this.msgRetryCache,
            logger: this.logger,
            getMessage: async () => undefined,
        });

        this.sock.ev.on('creds.update', saveCreds);
        this.sock.ev.on('groups.upsert', (groups) => {
            for (const g of groups) if (g.id && g.subject) this.groupNames.set(g.id, g.subject);
        });
        this.sock.ev.on('groups.update', (updates) => {
            for (const g of updates) if (g.id && g.subject) this.groupNames.set(g.id, g.subject);
        });
        this.sock.ev.on('contacts.upsert', (contacts) => {
            for (const c of contacts) {
                const name = c.name ?? c.notify ?? null;
                if (name) this.contactNames.set(c.id, name);
            }
        });
        this.sock.ev.on('contacts.update', (updates) => {
            for (const c of updates) {
                if (!c.id) continue;
                const name = c.name ?? c.notify ?? null;
                if (name) this.contactNames.set(c.id, name);
            }
        });

        this.sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;
            if (qr) {
                this.qrString = qr;
                this.status = 'qr';
                this.logger.info('QR issued');
            }
            if (connection === 'open') {
                this.retryCount = 0;
                this.qrString = null;
                this.status = 'connected';
                this.logger.info('connected');
            }
            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode ?? 0;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                const reasonName = Object.entries(DisconnectReason).find(([, v]) => v === statusCode)?.[0] ?? `unknown(${statusCode})`;
                this.logger.warn({ reason: reasonName, willReconnect: shouldReconnect }, 'connection closed');
                this.status = 'disconnected';
                if (!shouldReconnect) this.qrString = null;

                if (this.closing) return;
                if (shouldReconnect && this.retryCount < 5) {
                    this.retryCount++;
                    const delay = Math.min(1000 * Math.pow(2, this.retryCount - 1), 30_000);
                    this.reconnectTimer = setTimeout(() => this._connect().catch((e) => this.logger.error({ err: e }, 'reconnect failed')), delay);
                } else if (statusCode === DisconnectReason.loggedOut) {
                    this.logger.warn('logged out — clearing auth dir');
                    rm(userAuthDir(this.userId), { recursive: true, force: true })
                        .then(() => {
                            this.retryCount = 0;
                            this.reconnectTimer = setTimeout(() => this._connect().catch(() => {}), 2000);
                        })
                        .catch((err) => this.logger.error({ err }, 'clear auth failed'));
                }
            }
        });

        this.sock.ev.on('messages.upsert', ({ messages, type }) => {
            // 'notify' = new message, 'append' = history sync. Skip 'prepend' (older history above what we already saw).
            if (type !== 'notify' && type !== 'append') return;
            this.logger.info({ count: messages.length, type }, 'messages.upsert received');
            for (const msg of messages) {
                const chatId = msg.key.remoteJid;
                if (!chatId || chatId === 'status@broadcast') continue;
                // Groups only — skip 1-on-1 chats (@s.whatsapp.net, @lid). Group JIDs end with @g.us.
                if (!chatId.endsWith('@g.us')) continue;
                // Ignore messages we sent ourselves — pipeline is meant for INBOUND processing.
                if (msg.key.fromMe) continue;
                this.logger.info({ chatId, messageId: msg.key.id, fromMe: msg.key.fromMe }, 'ingesting message');
                this._forwardToAgent(msg, chatId).catch((err) => {
                    this.logger.error({ err, messageId: msg.key.id }, 'ingest post failed');
                });
            }
        });

        // History sync also arrives via messaging-history.set for the bulk chat backfill.
        this.sock.ev.on('messaging-history.set', ({ chats, messages, isLatest }) => {
            this.logger.info({ chatsCount: chats?.length ?? 0, msgsCount: messages?.length ?? 0, isLatest }, 'history batch');
            for (const msg of messages ?? []) {
                const chatId = msg.key?.remoteJid;
                if (!chatId || chatId === 'status@broadcast') continue;
                if (!chatId.endsWith('@g.us')) continue;   // groups only
                if (msg.key?.fromMe) continue;
                this._forwardToAgent(msg, chatId).catch((err) => {
                    this.logger.error({ err, messageId: msg.key?.id }, 'history ingest post failed');
                });
            }
        });
    }

    async _downloadMediaAttachment(msg, messageId) {
        // Mirrors src/ingestion/media-downloader.js: pulls the media buffer,
        // writes it to media_store/, and returns the {filename, mimetype, local_path}
        // that /ingest expects. Returns null when the message has no media.
        try {
            const body = msg.message || {};
            const mediaMsg = body.imageMessage
                || body.videoMessage
                || body.documentMessage
                || body.audioMessage;
            if (!mediaMsg) return null;

            const buffer = await downloadMediaMessage(msg, 'buffer', {});
            const mimetype = mediaMsg.mimetype || 'application/octet-stream';
            const ext = (mimetype.split('/')[1] || 'bin').split(';')[0];
            const filename = body.documentMessage?.fileName
                || `media_${messageId}_${Date.now()}.${ext}`;

            await mkdir(MEDIA_ROOT, { recursive: true });
            const localPath = path.join(MEDIA_ROOT, filename);
            await writeFile(localPath, buffer);

            this.logger.info({ messageId, mimetype, bytes: buffer.length, filename }, 'media downloaded');
            return {
                filename,
                mimetype,
                local_path: localPath,
                caption: mediaMsg.caption || '',
            };
        } catch (err) {
            this.logger.warn({ err: String(err), messageId }, 'media download failed');
            return null;
        }
    }

    async _forwardToAgent(msg, chatId) {
        // Build a payload for the Python /ingest endpoint. The agent will
        // ensure a seller row exists (owner_user_id = this.userId) and classify.
        const messageBody = msg.message || {};
        const text = messageBody.conversation
            || messageBody.extendedTextMessage?.text
            || messageBody.imageMessage?.caption
            || messageBody.videoMessage?.caption
            || messageBody.documentMessage?.caption
            || '';
        const sender = msg.pushName || (msg.key.participant || msg.key.remoteJid || '').replace(/@.+$/, '');
        const senderPhone = (msg.key.participant || msg.key.remoteJid || '').replace(/@.+$/, '');
        const messageId = msg.key.id;
        const ts = Number(msg.messageTimestamp || Math.floor(Date.now() / 1000));

        // Detect + download any media on the message. Admin does the same via
        // MediaDownloader → agent will then OCR + upload to S3 downstream.
        const hasMedia = !!(messageBody.imageMessage
            || messageBody.videoMessage
            || messageBody.documentMessage
            || messageBody.audioMessage);
        const attachments = [];
        if (hasMedia) {
            const att = await this._downloadMediaAttachment(msg, messageId);
            if (att) attachments.push(att);
        }

        const payload = {
            message_id: messageId,
            timestamp: new Date(ts * 1000).toISOString(),
            group_id: chatId,
            sender,
            sender_phone: senderPhone,
            text,
            message_type: hasMedia ? 'media' : 'conversation',
            attachments,
            owner_user_id: this.userId,
        };

        try {
            const res = await fetch(`${AGENT_URL}/ingest`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                this.logger.warn({ status: res.status, body: body.slice(0, 200) }, 'ingest non-2xx');
            } else {
                this.logger.info({ messageId, chatId, ownerUserId: this.userId, hasMedia, attachedCount: attachments.length }, 'ingest OK');
            }
        } catch (e) {
            this.logger.warn({ err: String(e) }, 'ingest fetch error');
        }
    }

    async getGroups() {
        if (this.status !== 'connected' || !this.sock) throw new Error('not connected');
        const all = await this.sock.groupFetchAllParticipating();
        return Object.values(all).map((g) => ({
            id: g.id,
            subject: g.subject,
            participants: (g.participants ?? []).map((p) => {
                const name = p.name ?? p.notify ?? this.contactNames.get(p.id) ?? null;
                const isLid = p.id.endsWith('@lid');
                const phone = isLid ? null : p.id.replace(/@.+$/, '');
                return { id: p.id, name: name ?? (phone ? `+${phone}` : undefined) };
            }),
        }));
    }

    async disconnect() {
        this.closing = true;
        if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
        try { this.sock?.end(undefined); } catch { /* ignore */ }
        this.sock = null;
        this.status = 'disconnected';
        this.qrString = null;
    }

    async logout() {
        this.closing = true;
        try { await this.sock?.logout(); } catch { /* ignore */ }
        try { this.sock?.end(undefined); } catch { /* ignore */ }
        this.sock = null;
        this.status = 'disconnected';
        this.qrString = null;
        await rm(userAuthDir(this.userId), { recursive: true, force: true }).catch(() => {});
    }

    getState() {
        return { status: this.status, qr: this.qrString };
    }
}

export class MultiTenantManager {
    constructor(logger) {
        this.logger = logger.child({ module: 'mt-manager' });
        this.sessions = new Map(); // userId -> UserSession
    }

    _get(userId, autoCreate = true) {
        let s = this.sessions.get(userId);
        if (!s && autoCreate) {
            s = new UserSession(userId, this.logger);
            this.sessions.set(userId, s);
        }
        return s ?? null;
    }

    /** Start (or reuse) a socket for the user. Idempotent. */
    async start(userId) {
        const s = this._get(userId, true);
        await s.ensureConnected();
        return s.getState();
    }

    getState(userId) {
        const s = this._get(userId, false);
        if (!s) return { status: 'disconnected', qr: null };
        return s.getState();
    }

    async getGroups(userId) {
        const s = this._get(userId, false);
        if (!s) throw new Error('no session');
        return s.getGroups();
    }

    async disconnect(userId) {
        const s = this._get(userId, false);
        if (!s) return;
        await s.disconnect();
    }

    async logout(userId) {
        const s = this._get(userId, false);
        if (!s) return;
        await s.logout();
        this.sessions.delete(userId);
    }

    async shutdownAll() {
        for (const s of this.sessions.values()) await s.disconnect();
    }

    /**
     * Scan auth_store for previously-paired non-admin users and boot each of their
     * sockets automatically. Called once at process startup so users don't have to
     * click "Start" on the connect page after every bot restart to receive messages.
     */
    async restorePersistedSessions() {
        let dirs;
        try {
            dirs = await readdir(AUTH_ROOT);
        } catch {
            return; // no auth_store yet
        }
        for (const entry of dirs) {
            if (!entry.startsWith('user-')) continue;
            const userId = entry.slice('user-'.length);
            const credsPath = path.join(AUTH_ROOT, entry, 'creds.json');
            try {
                const s = await stat(credsPath);
                if (!s.isFile()) continue;
            } catch {
                continue;   // no creds -> not yet paired
            }
            this.logger.info({ userId }, 'restoring persisted session');
            try {
                await this.start(userId);
            } catch (e) {
                this.logger.error({ err: String(e), userId }, 'restore failed');
            }
        }
    }
}
