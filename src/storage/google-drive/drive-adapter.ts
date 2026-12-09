import { DriveClient } from './drive-client.js';
import type { IMediaStorage } from '../storage-adapter.js';
import type { Logger } from '../../core/logger.js';

export class GoogleDriveAdapter implements IMediaStorage {
  private client: DriveClient;
  private logger: Logger;

  constructor(client: DriveClient, logger: Logger) {
    this.client = client;
    this.logger = logger.child({ module: 'drive-adapter' });
  }

  async initialize(): Promise<void> {
    this.logger.info('Google Drive adapter initialized');
  }

  async upload(
    buffer: Buffer,
    filename: string,
    mimetype: string,
  ): Promise<string> {
    return this.client.upload(buffer, filename, mimetype);
  }

  async download(fileId: string): Promise<Buffer> {
    return this.client.download(fileId);
  }

  getUrl(fileId: string): string {
    return this.client.getUrl(fileId);
  }
}
