import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join, extname } from 'path';
import { randomUUID } from 'crypto';
import type { IMediaStorage } from '../storage-adapter.js';
import type { Logger } from '../../core/logger.js';

export class LocalMediaAdapter implements IMediaStorage {
  private mediaDir: string;
  private logger: Logger;

  constructor(mediaDir: string, logger: Logger) {
    this.mediaDir = mediaDir;
    this.logger = logger.child({ module: 'local-media' });
  }

  async initialize(): Promise<void> {
    mkdirSync(this.mediaDir, { recursive: true });
    this.logger.info({ mediaDir: this.mediaDir }, 'Local media storage initialized');
  }

  async upload(buffer: Buffer, filename: string, mimetype: string): Promise<string> {
    const ext = extname(filename) || `.${mimetype.split('/')[1] || 'bin'}`;
    const fileId = `${randomUUID()}${ext}`;
    const filePath = join(this.mediaDir, fileId);

    writeFileSync(filePath, buffer);
    this.logger.info({ fileId, size: buffer.length, mimetype }, 'Media saved locally');

    return fileId;
  }

  async download(fileId: string): Promise<Buffer> {
    const filePath = join(this.mediaDir, fileId);
    if (!existsSync(filePath)) {
      throw new Error(`Local media file not found: ${fileId}`);
    }
    return readFileSync(filePath);
  }

  getUrl(fileId: string): string {
    return join(this.mediaDir, fileId);
  }
}
