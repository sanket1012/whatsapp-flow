import { DriveClient } from './drive-client.js';
import type { IMediaStorage } from '../storage-adapter.js';
import type { Logger } from '../../core/logger.js';
export declare class GoogleDriveAdapter implements IMediaStorage {
    private client;
    private logger;
    constructor(client: DriveClient, logger: Logger);
    initialize(): Promise<void>;
    upload(buffer: Buffer, filename: string, mimetype: string): Promise<string>;
    download(fileId: string): Promise<Buffer>;
    getUrl(fileId: string): string;
}
//# sourceMappingURL=drive-adapter.d.ts.map