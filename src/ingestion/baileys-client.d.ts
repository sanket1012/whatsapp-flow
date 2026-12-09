import { type WASocket } from '@whiskeysockets/baileys';
import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';
export interface GroupParticipant {
    id: string;
    name?: string;
}
export interface GroupInfo {
    id: string;
    subject: string;
    participants: GroupParticipant[];
}
export declare class BaileysClient {
    private sock;
    private config;
    private retryCount;
    private monitoredChatIds;
    private altIdToCanonical;
    private msgRetryCache;
    private logger;
    private reconnectTimer;
    private qrString;
    private connectionStatus;
    private connecting;
    private contactNames;
    private groupNames;
    constructor(config: AppConfig, resolved: ResolvedConfig, logger: Logger);
    connect(): Promise<void>;
    private _doConnect;
    getGroupName(chatId: string): string | null;
    getQR(): string | null;
    getConnectionStatus(): 'disconnected' | 'qr' | 'connected';
    getGroups(): Promise<GroupInfo[]>;
    /** Hot-reload monitored chat IDs after config change (no reconnect needed). */
    reloadConfig(resolved: ResolvedConfig): void;
    disconnect(): Promise<void>;
    isConnected(): boolean;
    getSocket(): WASocket;
}
//# sourceMappingURL=baileys-client.d.ts.map