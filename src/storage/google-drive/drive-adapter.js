export class GoogleDriveAdapter {
    client;
    logger;
    constructor(client, logger) {
        this.client = client;
        this.logger = logger.child({ module: 'drive-adapter' });
    }
    async initialize() {
        this.logger.info('Google Drive adapter initialized');
    }
    async upload(buffer, filename, mimetype) {
        return this.client.upload(buffer, filename, mimetype);
    }
    async download(fileId) {
        return this.client.download(fileId);
    }
    getUrl(fileId) {
        return this.client.getUrl(fileId);
    }
}
//# sourceMappingURL=drive-adapter.js.map