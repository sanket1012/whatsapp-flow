import type { IMediaStorage } from '../storage-adapter.js';
import type { Logger } from '../../core/logger.js';
export declare class LocalMediaAdapter implements IMediaStorage {
    private mediaDir;
    private logger;
    constructor(mediaDir: string, logger: Logger);
    initialize(): Promise<void>;
    upload(buffer: Buffer, filename: string, mimetype: string): Promise<string>;
    download(fileId: string): Promise<Buffer>;
    getUrl(fileId: string): string;
}
//# sourceMappingURL=local-media-adapter.d.ts.map