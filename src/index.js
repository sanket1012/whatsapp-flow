import './env.js';
import http from 'node:http';
import * as fs from 'node:fs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { parse as yamlParse, stringify as yamlStringify } from 'yaml';
import { loadConfig, resolveConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { bus } from './core/event-bus.js';
import { BaileysClient } from './ingestion/baileys-client.js';
import { initIngestion, reloadIngestionConfig } from './ingestion/index.js';
import { initTrigger } from './trigger/index.js';
import { initWorkflow } from './workflow/index.js';
import { initStorage } from './storage/index.js';
import { initAI } from './ai/index.js';
import { initDispatch } from './dispatch/index.js';
import { initActionItems } from './action-items/index.js';
import { MultiTenantManager } from './multi-tenant-bot.js';
async function main() {
    // Load and resolve config
    const config = loadConfig();
    const resolved = resolveConfig(config);
    const logger = createLogger(config.app.logLevel, config.app.name);
    logger.info({ name: config.app.name }, 'Starting bot');
    logger.info({ chats: [...resolved.chatNameMap.values()] }, 'Monitored chats');
    // Global error handler on bus
    bus.on('error', ({ module, error, context }) => {
        logger.error({ module, err: error, ...context }, 'Bus error');
    });
    // Initialize all modules
    const baileysClient = new BaileysClient(config, resolved, logger);
    // Layer 1: Ingestion (message parsing)
    initIngestion(resolved, logger, baileysClient);
    // Layer 2: Trigger detection
    initTrigger(resolved, logger);
    // Layer 3: Workflow engine
    initWorkflow(config, resolved, logger, baileysClient);
    // Layer 4: Storage
    const { sheetsClient, storageAdapter } = await initStorage(config, resolved, logger);
    // Layer 5: AI
    initAI(config, logger);
    // Layer 6: Dispatch
    initDispatch(config, logger, baileysClient);
    // Layer 7: Action Items (must come after storage + AI)
    await initActionItems(resolved, sheetsClient, storageAdapter, logger);
    // ── Control HTTP server (port 3001) ──────────────────────────────────────
    const CONFIG_PATH = path.resolve(`./config/default_${process.env.APP_ENV ?? 'stage'}.yaml`);
    const SELLERS_DIR = path.resolve('./sellers');
    const CONTROL_PORT = 3001;
    // Per-user Baileys sessions (non-admin isolation). Admin continues to use the
    // legacy singleton `baileysClient` above; each non-admin user gets their own
    // socket + auth_store/user-<uuid>/ directory here.
    const mt = new MultiTenantManager(logger);
    // Auto-boot any previously-paired non-admin sessions so their history sync
    // fires and their dashboards keep receiving messages across bot restarts.
    mt.restorePersistedSessions().catch((e) => logger.error({ err: String(e) }, 'restorePersistedSessions failed'));
    const controlServer = http.createServer(async (req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }
        const url = new URL(req.url ?? '/', `http://localhost:${CONTROL_PORT}`);
        // GET /status
        if (req.method === 'GET' && url.pathname === '/status') {
            res.writeHead(200);
            res.end(JSON.stringify({
                status: baileysClient.getConnectionStatus(),
                qr: baileysClient.getQR(),
            }));
            return;
        }
        // GET /groups
        if (req.method === 'GET' && url.pathname === '/groups') {
            if (baileysClient.getConnectionStatus() !== 'connected') {
                res.writeHead(503);
                res.end(JSON.stringify({ error: 'bot not connected' }));
                return;
            }
            try {
                const groups = await baileysClient.getGroups();
                res.writeHead(200);
                res.end(JSON.stringify(groups));
            }
            catch (e) {
                res.writeHead(500);
                res.end(JSON.stringify({ error: String(e) }));
            }
            return;
        }
        // POST /config
        if (req.method === 'POST' && url.pathname === '/config') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', () => {
                try {
                    const { sellerId, groups, members } = JSON.parse(body);
                    // ── Update config/default_<env>.yaml ──
                    const raw = readFileSync(CONFIG_PATH, 'utf-8');
                    const cfg = yamlParse(raw);
                    const chats = (cfg.chats ?? {});
                    const worlds = (cfg.worlds ?? {});
                    const newAliases = [];
                    for (const g of groups) {
                        if (!chats[g.alias]) {
                            chats[g.alias] = { id: g.id, name: g.subject };
                        }
                        newAliases.push(g.alias);
                    }
                    if (!worlds[sellerId]) {
                        worlds[sellerId] = {
                            chats: newAliases,
                            workflows: newAliases.map((alias) => ({
                                name: `capture-${sellerId}-${alias}`,
                                type: 'capture',
                                sourceChat: alias,
                                storage: { sheetTab: alias, captureMedia: true },
                            })),
                        };
                    }
                    cfg.chats = chats;
                    cfg.worlds = worlds;
                    writeFileSync(CONFIG_PATH, yamlStringify(cfg));
                    // Hot-reload config so the bot monitors the new chats immediately
                    const freshConfig = loadConfig();
                    const freshResolved = resolveConfig(freshConfig);
                    baileysClient.reloadConfig(freshResolved);
                    reloadIngestionConfig(freshResolved);
                    // ── Write members.json ──
                    const sellerDir = path.join(SELLERS_DIR, String(sellerId));
                    mkdirSync(sellerDir, { recursive: true });
                    const membersOut = members.map((m) => ({
                        name: m.name ?? m.id,
                        role: m.role ?? 'other',
                    }));
                    writeFileSync(path.join(sellerDir, 'members.json'), JSON.stringify(membersOut, null, 2));
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true }));
                }
                catch (e) {
                    res.writeHead(500);
                    res.end(JSON.stringify({ error: String(e) }));
                }
            });
            return;
        }
        // POST /media/backfill — download media from cache files and upload to S3 via agent
        if (req.method === 'POST' && url.pathname === '/media/backfill') {
            let body = '';
            req.on('data', (chunk) => { body += chunk; });
            req.on('end', async () => {
                try {
                    const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
                    const s3 = new S3Client({
                        region: process.env.S3_REGION ?? 'ap-south-1',
                        credentials: {
                            accessKeyId: process.env.S3_ACCESS_KEY ?? '',
                            secretAccessKey: process.env.S3_SECRET_KEY ?? '',
                        },
                    });
                    const CACHE_DIR = path.resolve('./message_cache');
                    const AGENT_URL_LOCAL = process.env.AGENT_URL ?? 'http://localhost:8000';
                    const BUCKET = process.env.S3_BUCKET ?? 'your-docs-bucket';
                    const PREFIX = process.env.S3_PREFIX ?? 'Marketplace/stage';
                    const results = [];
                    const chatDirs = fs.readdirSync(CACHE_DIR).filter(d => fs.statSync(path.join(CACHE_DIR, d)).isDirectory());
                    for (const chatDir of chatDirs) {
                        const files = fs.readdirSync(path.join(CACHE_DIR, chatDir))
                            .filter((f) => f.endsWith('.json') && f !== 'media_index.json');
                        for (const fname of files) {
                            const raw = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, chatDir, fname), 'utf-8'));
                            const msgBody = raw?.message?.message ?? {};
                            const mediaMsg = msgBody.imageMessage || msgBody.videoMessage || msgBody.documentMessage || msgBody.audioMessage;
                            if (!mediaMsg)
                                continue;
                            const messageId = raw.messageId;
                            const mimetype = mediaMsg.mimetype || 'application/octet-stream';
                            const ext = mimetype.split('/')[1]?.split(';')[0] || 'bin';
                            const filename = msgBody.documentMessage?.fileName || `img_${raw.message?.messageTimestamp ?? Date.now()}.${ext}`;
                            try {
                                const { downloadMediaMessage } = await import('@whiskeysockets/baileys');
                                // Reconstruct a minimal WAMessage for download
                                const waMsg = {
                                    key: raw.message?.key,
                                    message: msgBody,
                                    messageTimestamp: raw.message?.messageTimestamp,
                                };
                                const buffer = await downloadMediaMessage(waMsg, 'buffer', {});
                                const s3Key = `${PREFIX}/attachments/${messageId}/${filename}`;
                                const s3Url = `https://${BUCKET}.s3.${process.env.S3_REGION ?? 'ap-south-1'}.amazonaws.com/${s3Key}`;
                                await s3.send(new PutObjectCommand({
                                    Bucket: BUCKET,
                                    Key: s3Key,
                                    Body: buffer,
                                    ContentType: mimetype,
                                }));
                                // Notify agent to update DB
                                const updateBody = JSON.stringify({ message_id: messageId, filename, s3_key: s3Key, s3_url: s3Url });
                                await fetch(`${AGENT_URL_LOCAL}/api/attachments/update-s3`, {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: updateBody,
                                });
                                results.push({ messageId, filename, s3_url: s3Url });
                                logger.info({ messageId, filename }, 'Media backfill: uploaded to S3');
                            }
                            catch (e) {
                                results.push({ messageId, filename, s3_url: null, error: String(e) });
                                logger.warn({ err: e, messageId }, 'Media backfill: download/upload failed');
                            }
                        }
                    }
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true, count: results.filter(r => r.s3_url).length, results }));
                }
                catch (e) {
                    res.writeHead(500);
                    res.end(JSON.stringify({ error: String(e) }));
                }
            });
            return;
        }
        // ── Per-user (multi-tenant) endpoints: /mt/* ─────────────────────────
        // These are used by non-admin users. Each user is identified by ?user=<uuid>
        // which the Next.js proxy pulls from the wa_auth cookie.
        if (url.pathname.startsWith('/mt/')) {
            const userId = url.searchParams.get('user');
            if (!userId || !/^[0-9a-fA-F-]{8,64}$/.test(userId)) {
                res.writeHead(400);
                res.end(JSON.stringify({ error: 'user query param required' }));
                return;
            }
            try {
                if (req.method === 'POST' && url.pathname === '/mt/start') {
                    const state = await mt.start(userId);
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true, ...state }));
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/mt/status') {
                    res.writeHead(200);
                    res.end(JSON.stringify(mt.getState(userId)));
                    return;
                }
                if (req.method === 'GET' && url.pathname === '/mt/groups') {
                    const st = mt.getState(userId);
                    if (st.status !== 'connected') {
                        res.writeHead(503);
                        res.end(JSON.stringify({ error: 'bot not connected', status: st.status }));
                        return;
                    }
                    const groups = await mt.getGroups(userId);
                    res.writeHead(200);
                    res.end(JSON.stringify(groups));
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/mt/disconnect') {
                    await mt.disconnect(userId);
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                if (req.method === 'POST' && url.pathname === '/mt/logout') {
                    await mt.logout(userId);
                    res.writeHead(200);
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                res.writeHead(404);
                res.end(JSON.stringify({ error: 'unknown /mt route' }));
                return;
            } catch (e) {
                res.writeHead(500);
                res.end(JSON.stringify({ error: String(e) }));
                return;
            }
        }
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'not found' }));
    });
    controlServer.on('error', (e) => {
        if (e.code === 'EADDRINUSE') {
            logger.warn({ port: CONTROL_PORT }, 'Control port already in use — skipping');
        }
        else {
            logger.error({ err: e }, 'Control server error');
        }
    });
    controlServer.listen(CONTROL_PORT, () => {
        logger.info({ port: CONTROL_PORT }, 'Control server listening');
    });
    // Connect to WhatsApp
    bus.on('connection.open', () => {
        logger.info('WhatsApp connection established — monitoring active');
    });
    bus.on('connection.close', ({ reason, willReconnect }) => {
        logger.warn({ reason, willReconnect }, 'WhatsApp disconnected');
    });
    await baileysClient.connect();
    // Graceful shutdown
    const shutdown = async (signal) => {
        logger.info({ signal }, 'Shutting down');
        const { getActionItemEngine } = await import('./action-items/index.js');
        getActionItemEngine()?.shutdown();
        controlServer.close();
        await baileysClient.disconnect();
        process.exit(0);
    };
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
}
// Baileys fires unhandled rejections from internal init queries (fetchProps, etc.)
// that would otherwise crash the process. Log them but keep the bot alive.
process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    process.stderr.write(`[unhandledRejection] ${msg}\n`);
});
main().catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack : undefined;
    process.stderr.write(`Fatal error: ${message}\n`);
    if (stack)
        process.stderr.write(`${stack}\n`);
    process.exit(1);
});
//# sourceMappingURL=index.js.map