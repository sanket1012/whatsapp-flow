import { LocalMediaAdapter } from './local-media/local-media-adapter.js';
import { getWorkflowEngine } from '../workflow/index.js';
let mediaStorage = null;
export async function initStorage(config, resolved, logger) {
    const log = logger.child({ module: 'storage' });
    // Local media storage for attachments
    const mediaDir = config.storage.localStorage?.mediaDir ?? './media_store';
    mediaStorage = new LocalMediaAdapter(mediaDir, logger);
    try {
        await mediaStorage.initialize();
        log.info({ mediaDir }, 'Local media storage initialized');
    }
    catch (err) {
        log.error({ err }, 'Failed to initialize local media storage — media disabled');
        mediaStorage = null;
    }
    // Wire media storage to workflow engine
    try {
        const engine = getWorkflowEngine();
        if (mediaStorage)
            engine.setMediaStorage(mediaStorage);
    }
    catch {
        // Workflow engine might not be initialized yet
    }
    log.info({ mediaEnabled: !!mediaStorage }, 'Storage module initialized');
    return { sheetsClient: null, storageAdapter: null };
}
export function getMediaStorage() {
    return mediaStorage;
}
//# sourceMappingURL=index.js.map