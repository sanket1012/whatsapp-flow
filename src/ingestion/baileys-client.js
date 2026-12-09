import  {makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion, makeCacheableSignalKeyStore, } from '@whiskeysockets/baileys';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import NodeCache from 'node-cache';
import qrcode from 'qrcode-terminal';
import { bus } from '../core/event-bus.js';
export class BaileysClient {
    sock = null;
    config;
    retryCount = 0;
    monitoredChatIds;
    altIdToCanonical;
    msgRetryCache = new NodeCache();
    logger;
    reconnectTimer = null;
    qrString = null;
    connectionStatus = 'disconnected';
    connecting = false; // guard against concurrent connect() calls
    contactNames = new Map(); // jid → display name
    groupNames = new Map(); // chatId → real WhatsApp group subject
    constructor(config, resolved, logger) {
        this.config = config;
        this.logger = logger.child({ module: 'baileys-client' });
        this.monitoredChatIds = resolved.monitoredChatIds;
        this.altIdToCanonical = resolved.altIdToCanonical;
    }
    async connect() {
        if (this.connecting) {
            this.logger.warn('connect() already in progress, skipping');
            return;
        }
        this.connecting = true;
        try {
            await this._doConnect();
        }
        catch (err) {
            this.logger.error({ err }, 'connect() failed — scheduling retry');
            this.connectionStatus = 'disconnected';
            // Schedule retry unless we've exhausted attempts
            if (this.retryCount < this.config.baileys.reconnect.maxRetries) {
                this.retryCount++;
                const delay = Math.min(this.config.baileys.reconnect.baseDelayMs *
                    Math.pow(2, this.retryCount - 1), this.config.baileys.reconnect.maxDelayMs);
                this.reconnectTimer = setTimeout(() => this.connect(), delay);
            }
        }
        finally {
            this.connecting = false;
        }
    }
    async _doConnect() {
        // Clean up any existing socket before creating a new one
        if (this.sock) {
            this.logger.info('Closing existing socket before reconnect');
            try {
                this.sock.end(undefined);
            }
            catch { /* ignore */ }
            this.sock = null;
        }
        const { state, saveCreds } = await useMultiFileAuthState(this.config.baileys.authDir);
        // WhatsApp rejects outdated versions with 405; Baileys' published list lags, so use the live
        // WhatsApp Web version and fall back to Baileys' list if that lookup fails.
        const webVersion = await fetchLatestWaWebVersion({});
        const { version, isLatest } = webVersion.isLatest ? webVersion : await fetchLatestBaileysVersion();
        this.logger.info({ version, isLatest }, 'Using Baileys version');
        this.sock = makeWASocket({
            version,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, this.logger),
            },
            syncFullHistory: this.config.baileys.syncFullHistory,
            markOnlineOnConnect: this.config.baileys.markOnlineOnConnect,
            msgRetryCounterCache: this.msgRetryCache,
            logger: this.logger,
            getMessage: async () => {
                return undefined;
            },
        });
        this.sock.ev.on('creds.update', saveCreds);
        this.sock.ev.on('groups.upsert', (groups) => {
            for (const g of groups) {
                if (g.id && g.subject)
                    this.groupNames.set(g.id, g.subject);
            }
        });
        this.sock.ev.on('groups.update', (updates) => {
            for (const g of updates) {
                if (g.id && g.subject)
                    this.groupNames.set(g.id, g.subject);
            }
        });
        this.sock.ev.on('contacts.upsert', (contacts) => {
            for (const c of contacts) {
                const name = c.name ?? c.notify ?? null;
                if (name)
                    this.contactNames.set(c.id, name);
            }
        });
        this.sock.ev.on('contacts.update', (updates) => {
            for (const c of updates) {
                if (!c.id)
                    continue;
                const name = c.name ?? c.notify ?? null;
                if (name)
                    this.contactNames.set(c.id, name);
            }
        });
        this.sock.ev.on('connection.update', (update) => {
            const { connection, lastDisconnect, qr } = update;
            if (qr) {
                qrcode.generate(qr, { small: true });
                this.qrString = qr;
                this.connectionStatus = 'qr';
                bus.emit('connection.qr', { qr });
                this.logger.info('QR code received — scan with WhatsApp');
            }
            if (connection === 'open') {
                this.retryCount = 0;
                this.connectionStatus = 'connected';
                this.qrString = null;
                this.logger.info('Connected to WhatsApp');
                bus.emit('connection.open', {});
            }
            if (connection === 'close') {
                const statusCode = lastDisconnect?.error?.output?.statusCode ?? 0;
                const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                const reasonName = Object.entries(DisconnectReason).find(([, v]) => v === statusCode)?.[0] ?? `unknown(${statusCode})`;
                this.logger.warn({ reason: reasonName, willReconnect: shouldReconnect }, 'Connection closed');
                this.connectionStatus = 'disconnected';
                // Keep the last QR visible during reconnect — a new QR will replace it when ready.
                // Only clear on logged-out so stale QR isn't shown after intentional disconnect.
                if (!shouldReconnect)
                    this.qrString = null;
                bus.emit('connection.close', {
                    reason: reasonName,
                    willReconnect: shouldReconnect,
                });
                if (shouldReconnect &&
                    this.retryCount < this.config.baileys.reconnect.maxRetries) {
                    this.retryCount++;
                    const delay = Math.min(this.config.baileys.reconnect.baseDelayMs *
                        Math.pow(2, this.retryCount - 1), this.config.baileys.reconnect.maxDelayMs);
                    this.logger.info({ delay, attempt: this.retryCount }, 'Scheduling reconnect');
                    this.reconnectTimer = setTimeout(() => this.connect(), delay);
                }
                else if (statusCode === DisconnectReason.loggedOut) {
                    this.logger.warn('Logged out — clearing auth_store and waiting for new QR scan');
                    // auth_store can be a Docker volume mount point: empty it instead of removing the folder.
                    const authDir = this.config.baileys.authDir;
                    readdir(authDir)
                        .catch(() => [])
                        .then((files) => Promise.all(files.map((f) => rm(join(authDir, f), { recursive: true, force: true }))))
                        .then(() => {
                        this.retryCount = 0;
                        this.reconnectTimer = setTimeout(() => this.connect(), 2000);
                    })
                        .catch((err) => this.logger.error({ err }, 'Failed to clear auth_store'));
                }
            }
        });
        this.sock.ev.on('messages.upsert', ({ messages, type }) => {
            if (type !== 'notify' && type !== 'append')
                return;
            const isHistorical = type === 'append';
            this.logger.info({ type, chatIds: messages.map(m => m.key.remoteJid) }, 'messages.upsert received');
            for (const msg of messages) {
                const rawChatId = msg.key.remoteJid;
                if (!rawChatId)
                    continue;
                if (rawChatId === 'status@broadcast')
                    continue;
                if (!this.monitoredChatIds.has(rawChatId)) {
                    this.logger.debug({ chatId: rawChatId }, 'Ignoring message from non-monitored chat');
                    continue;
                }
                // Canonicalize: map alternate IDs to the primary (first) ID
                const chatId = this.altIdToCanonical.get(rawChatId) ?? rawChatId;
                this.logger.debug({ chatId, rawChatId: rawChatId !== chatId ? rawChatId : undefined, messageId: msg.key.id, isHistorical }, 'Raw message received');
                bus.emit('message.raw', { message: msg, chatId, isHistorical });
            }
        });
    }
    getGroupName(chatId) {
        return this.groupNames.get(chatId) ?? null;
    }
    getQR() {
        return this.qrString;
    }
    getConnectionStatus() {
        return this.connectionStatus;
    }
    async getGroups() {
        if (!this.sock)
            throw new Error('Not connected');
        const all = await this.sock.groupFetchAllParticipating();
        return Object.values(all).map((g) => ({
            id: g.id,
            subject: g.subject,
            participants: (g.participants ?? []).map((p) => {
                // Try name from participant fields first, then contact cache
                const name = p.name ?? p.notify ?? this.contactNames.get(p.id) ?? null;
                // For LID-based IDs (@lid), the local part is not a phone number
                const isLid = p.id.endsWith('@lid');
                const phone = isLid ? null : p.id.replace(/@.+$/, '');
                return {
                    id: p.id,
                    // Only fall back to "+phone" for real phone JIDs, not LIDs
                    name: (name ?? (phone ? `+${phone}` : null)) ?? undefined,
                };
            }),
        }));
    }
    /** Hot-reload monitored chat IDs after config change (no reconnect needed). */
    reloadConfig(resolved) {
        this.monitoredChatIds = resolved.monitoredChatIds;
        this.altIdToCanonical = resolved.altIdToCanonical;
        this.logger.info({ chatIds: [...this.monitoredChatIds] }, 'Reloaded monitored chat IDs');
    }
    async disconnect() {
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
        this.sock?.end(undefined);
        this.sock = null;
        this.logger.info('Disconnected from WhatsApp');
    }
    isConnected() {
        return this.sock !== null;
    }
    getSocket() {
        if (!this.sock)
            throw new Error('Baileys socket not connected');
        return this.sock;
    }
}
//# sourceMappingURL=baileys-client.js.map