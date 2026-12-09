import type { Logger } from '../../core/logger.js';
export declare class DriveClient {
    private drive;
    private folderId;
    private logger;
    constructor(folderId: string, serviceAccountEmail: string, privateKey: string, logger: Logger);
    upload(buffer: Buffer, filename: string, mimetype: string): Promise<string>;
    download(fileId: string): Promise<Buffer>;
    getUrl(fileId: string): string;
}
//# sourceMappingURL=drive-client.d.ts.map