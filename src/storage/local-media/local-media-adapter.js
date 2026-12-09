import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join, extname } from 'path';
import { randomUUID } from 'crypto';
export class LocalMediaAdapter {
    mediaDir;
    logger;
    constructor(mediaDir, logger) {
        this.mediaDir = mediaDir;
        this.logger = logger.child({ module: 'local-media' });
    }
    async initialize() {
        mkdirSync(this.mediaDir, { recursive: true });
        this.logger.info({ mediaDir: this.mediaDir }, 'Local media storage initialized');
    }
    async upload(buffer, filename, mimetype) {
        const ext = extname(filename) || `.${mimetype.split('/')[1] || 'bin'}`;
        const fileId = `${randomUUID()}${ext}`;
        const filePath = join(this.mediaDir, fileId);
        writeFileSync(filePath, buffer);
        this.logger.info({ fileId, size: buffer.length, mimetype }, 'Media saved locally');
        return fileId;
    }
    async download(fileId) {
        const filePath = join(this.mediaDir, fileId);
        if (!existsSync(filePath)) {
            throw new Error(`Local media file not found: ${fileId}`);
        }
        return readFileSync(filePath);
    }
    getUrl(fileId) {
        return join(this.mediaDir, fileId);
    }
}
//# sourceMappingURL=local-media-adapter.js.map