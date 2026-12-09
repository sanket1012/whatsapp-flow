import * as fs from 'fs';
import * as path from 'path';
const CACHE_DIR = './message_cache';
const RAM_TTL_MS = 2 * 24 * 60 * 60 * 1000; // 2 days
const DISK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
/**
 * Custom replacer: serialize Buffer, Uint8Array, and Long (protobuf 64-bit int)
 * as tagged objects so they can be faithfully reconstructed on deserialization.
 *
 * Baileys WAMessage uses:
 *   - Buffer / Uint8Array for binary fields (media keys, SHA hashes, etc.)
 *   - Long objects (from the `long` npm package) for fileLength, mediaKeyTimestamp, etc.
 *
 * Without handling Long, deserialized messages have plain { low, high, unsigned }
 * objects where Baileys expects Long instances — causing .toNumber() / .toString()
 * crashes when the message is used for native forwarding.
 */
function replacer(_key, value) {
    if (Buffer.isBuffer(value)) {
        return { _t: 'Buffer', d: value.toString('base64') };
    }
    if (value instanceof Uint8Array) {
        return { _t: 'Uint8Array', d: Buffer.from(value).toString('base64') };
    }
    // Detect Long instances (from the `long` npm package used by protobufjs)
    if (value !== null &&
        typeof value === 'object' &&
        typeof value.low === 'number' &&
        typeof value.high === 'number' &&
        typeof value.unsigned === 'boolean' &&
        typeof value.toNumber === 'function') {
        const l = value;
        return { _t: 'Long', low: l.low, high: l.high, unsigned: l.unsigned };
    }
    return value;
}
/** Custom reviver: reconstruct Buffer, Uint8Array, and Long from tagged objects */
function reviver(_key, value) {
    if (value && typeof value === 'object' && '_t' in value) {
        const v = value;
        if (v._t === 'Buffer')
            return Buffer.from(v.d, 'base64');
        if (v._t === 'Uint8Array')
            return new Uint8Array(Buffer.from(v.d, 'base64'));
        if (v._t === 'Long') {
            // Reconstruct a Long-compatible object that Baileys / protobufjs accepts.
            const low = v.low ?? 0;
            const high = v.high ?? 0;
            const unsigned = v.unsigned ?? false;
            try {
                // eslint-disable-next-line @typescript-eslint/no-var-requires
                const LongCtor = require('long');
                return new LongCtor(low, high, unsigned);
            }
            catch {
                // If `long` is not installed, provide a duck-typed shim.
                // Covers the common case where only .toNumber() / .toString() are called.
                const num = unsigned
                    ? (high >>> 0) * 4294967296 + (low >>> 0)
                    : high * 4294967296 + (low >>> 0);
                return {
                    low,
                    high,
                    unsigned,
                    toNumber: () => num,
                    toString: () => String(num),
                    toJSON: () => String(num),
                };
            }
        }
    }
    return value;
}
class RawMessageStore {
    ram = new Map();
    cleanupTimer = null;
    // In-memory map so get()/delete()/hasDiskEntry() can find the per-chatId subdir
    chatIdMap = new Map();
    /** Must be called once at startup to prepare the cache directory and start cleanup. */
    init() {
        if (!fs.existsSync(CACHE_DIR)) {
            fs.mkdirSync(CACHE_DIR, { recursive: true });
        }
        this.runCleanup();
        this.cleanupTimer = setInterval(() => this.runCleanup(), CLEANUP_INTERVAL_MS);
    }
    /** Store a raw WAMessage. Only call this when captureMedia=true for the chat. */
    set(messageId, chatId, msg) {
        // Write to RAM
        this.ram.set(messageId, { msg, expiresAt: Date.now() + RAM_TTL_MS });
        this.chatIdMap.set(messageId, chatId);
        // Write to disk in per-chatId subdir (fire-and-forget; non-critical)
        try {
            const entry = {
                messageId,
                chatId,
                storedAt: Date.now(),
                message: msg,
            };
            const filePath = this.filePath(messageId, chatId);
            fs.mkdirSync(path.dirname(filePath), { recursive: true });
            fs.writeFileSync(filePath, JSON.stringify(entry, replacer), 'utf8');
        }
        catch {
            // Disk write failure is non-fatal — RAM cache still works
        }
    }
    /** Retrieve a raw WAMessage. Checks RAM first, then disk. Returns undefined if expired/missing. */
    get(messageId) {
        // Check RAM
        const ramEntry = this.ram.get(messageId);
        if (ramEntry) {
            if (Date.now() <= ramEntry.expiresAt)
                return ramEntry.msg;
            this.ram.delete(messageId);
        }
        // Check disk — try subdir first (chatId known), fall back to root-level flat file
        const candidates = [];
        const chatId = this.chatIdMap.get(messageId);
        if (chatId)
            candidates.push(this.filePath(messageId, chatId));
        candidates.push(this.filePath(messageId)); // backward-compat flat file
        for (const filePath of candidates) {
            if (!fs.existsSync(filePath))
                continue;
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                const entry = JSON.parse(raw, reviver);
                if (Date.now() - entry.storedAt > DISK_TTL_MS) {
                    fs.unlinkSync(filePath);
                    continue;
                }
                const msg = entry.message;
                const remainingMs = DISK_TTL_MS - (Date.now() - entry.storedAt);
                const ramTtl = Math.min(remainingMs, RAM_TTL_MS);
                this.ram.set(messageId, { msg, expiresAt: Date.now() + ramTtl });
                if (entry.chatId)
                    this.chatIdMap.set(messageId, entry.chatId);
                return msg;
            }
            catch {
                // Skip corrupt file
            }
        }
        return undefined;
    }
    /** Check whether a disk cache file exists for a messageId (without loading into RAM). */
    hasDiskEntry(messageId) {
        const candidates = [];
        const chatId = this.chatIdMap.get(messageId);
        if (chatId)
            candidates.push(this.filePath(messageId, chatId));
        candidates.push(this.filePath(messageId));
        for (const filePath of candidates) {
            if (!fs.existsSync(filePath))
                continue;
            try {
                const raw = fs.readFileSync(filePath, 'utf8');
                const entry = JSON.parse(raw);
                if (Date.now() - entry.storedAt <= DISK_TTL_MS)
                    return true;
            }
            catch {
                // Skip corrupt
            }
        }
        return false;
    }
    /** Delete the disk file for a messageId (call after forward succeeds, optional). */
    delete(messageId) {
        this.ram.delete(messageId);
        const chatId = this.chatIdMap.get(messageId);
        this.chatIdMap.delete(messageId);
        const candidates = [];
        if (chatId)
            candidates.push(this.filePath(messageId, chatId));
        candidates.push(this.filePath(messageId));
        for (const filePath of candidates) {
            if (fs.existsSync(filePath)) {
                try {
                    fs.unlinkSync(filePath);
                }
                catch { /* ignore */ }
            }
        }
    }
    filePath(messageId, chatId) {
        const safe = messageId.replace(/[^a-zA-Z0-9_\-]/g, '_');
        if (chatId) {
            const safeChat = chatId.replace(/[^a-zA-Z0-9_\-]/g, '_');
            return path.join(CACHE_DIR, safeChat, `${safe}.json`);
        }
        return path.join(CACHE_DIR, `${safe}.json`);
    }
    runCleanup() {
        // Evict expired RAM entries
        const now = Date.now();
        for (const [id, entry] of this.ram) {
            if (now > entry.expiresAt) {
                this.ram.delete(id);
                this.chatIdMap.delete(id);
            }
        }
        if (!fs.existsSync(CACHE_DIR))
            return;
        try {
            const entries = fs.readdirSync(CACHE_DIR, { withFileTypes: true });
            for (const ent of entries) {
                if (ent.isDirectory()) {
                    // Per-chatId subdir: clean its json files
                    const subDir = path.join(CACHE_DIR, ent.name);
                    try {
                        for (const file of fs.readdirSync(subDir)) {
                            if (!file.endsWith('.json'))
                                continue;
                            const filePath = path.join(subDir, file);
                            try {
                                const raw = fs.readFileSync(filePath, 'utf8');
                                const entry = JSON.parse(raw);
                                if (now - entry.storedAt > DISK_TTL_MS)
                                    fs.unlinkSync(filePath);
                            }
                            catch {
                                try {
                                    fs.unlinkSync(filePath);
                                }
                                catch { /* ignore */ }
                            }
                        }
                    }
                    catch { /* ignore */ }
                }
                else if (ent.isFile() && ent.name.endsWith('.json')) {
                    // Flat root-level file (old format — keep cleaning until migrated)
                    const filePath = path.join(CACHE_DIR, ent.name);
                    try {
                        const raw = fs.readFileSync(filePath, 'utf8');
                        const entry = JSON.parse(raw);
                        if (now - entry.storedAt > DISK_TTL_MS)
                            fs.unlinkSync(filePath);
                    }
                    catch {
                        try {
                            fs.unlinkSync(filePath);
                        }
                        catch { /* ignore */ }
                    }
                }
            }
        }
        catch {
            // Ignore cleanup errors
        }
    }
}
export const rawMessageStore = new RawMessageStore();
//# sourceMappingURL=raw-message-store.js.map