import { google, type drive_v3 } from 'googleapis';
import { JWT } from 'google-auth-library';
import { Readable } from 'stream';
import type { Logger } from '../../core/logger.js';

export class DriveClient {
  private drive: drive_v3.Drive;
  private folderId: string;
  private logger: Logger;

  constructor(
    folderId: string,
    serviceAccountEmail: string,
    privateKey: string,
    logger: Logger,
  ) {
    this.folderId = folderId;
    this.logger = logger.child({ module: 'drive-client' });

    const auth = new JWT({
      email: serviceAccountEmail,
      key: privateKey.replace(/\\n/g, '\n'),
      scopes: ['https://www.googleapis.com/auth/drive'],
    });

    this.drive = google.drive({ version: 'v3', auth });
  }

  async upload(
    buffer: Buffer,
    filename: string,
    mimetype: string,
  ): Promise<string> {
    const response = await this.drive.files.create({
      supportsAllDrives: true,
      requestBody: {
        name: filename,
        parents: [this.folderId],
      },
      media: {
        mimeType: mimetype,
        body: Readable.from(buffer),
      },
      fields: 'id',
    });

    const fileId = response.data.id;
    if (!fileId) throw new Error('Drive upload returned no file ID');

    this.logger.info({ fileId, filename }, 'File uploaded to Drive');
    return fileId;
  }

  async download(fileId: string): Promise<Buffer> {
    const response = await this.drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'arraybuffer' },
    );

    return Buffer.from(response.data as ArrayBuffer);
  }

  getUrl(fileId: string): string {
    return `https://drive.google.com/file/d/${fileId}/view`;
  }
}
