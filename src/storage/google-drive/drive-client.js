import { google } from 'googleapis';
import { JWT } from 'google-auth-library';
import { Readable } from 'stream';
export class DriveClient {
    drive;
    folderId;
    logger;
    constructor(folderId, serviceAccountEmail, privateKey, logger) {
        this.folderId = folderId;
        this.logger = logger.child({ module: 'drive-client' });
        const auth = new JWT({
            email: serviceAccountEmail,
            key: privateKey.replace(/\\n/g, '\n'),
            scopes: ['https://www.googleapis.com/auth/drive'],
        });
        this.drive = google.drive({ version: 'v3', auth });
    }
    async upload(buffer, filename, mimetype) {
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
        if (!fileId)
            throw new Error('Drive upload returned no file ID');
        this.logger.info({ fileId, filename }, 'File uploaded to Drive');
        return fileId;
    }
    async download(fileId) {
        const response = await this.drive.files.get({ fileId, alt: 'media' }, { responseType: 'arraybuffer' });
        return Buffer.from(response.data);
    }
    getUrl(fileId) {
        return `https://drive.google.com/file/d/${fileId}/view`;
    }
}
//# sourceMappingURL=drive-client.js.map