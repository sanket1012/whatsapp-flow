import type { IStorageAdapter, IMediaStorage } from './storage-adapter.js';
import { LocalMediaAdapter } from './local-media/local-media-adapter.js';
import { getWorkflowEngine } from '../workflow/index.js';
import type { AppConfig, ResolvedConfig } from '../core/config.js';
import type { Logger } from '../core/logger.js';

let mediaStorage: IMediaStorage | null = null;

export async function initStorage(config: AppConfig, resolved: ResolvedConfig, logger: Logger): Promise<{ sheetsClient: null; storageAdapter: null }> {
  const log = logger.child({ module: 'storage' });

  // Local media storage for attachments
  const mediaDir = config.storage.localStorage?.mediaDir ?? './media_store';
  mediaStorage = new LocalMediaAdapter(mediaDir, logger);
  try {
    await mediaStorage.initialize();
    log.info({ mediaDir }, 'Local media storage initialized');
  } catch (err) {
    log.error({ err }, 'Failed to initialize local media storage — media disabled');
    mediaStorage = null;
  }

  // Wire media storage to workflow engine
  try {
    const engine = getWorkflowEngine();
    if (mediaStorage) engine.setMediaStorage(mediaStorage);
  } catch {
    // Workflow engine might not be initialized yet
  }

  log.info({ mediaEnabled: !!mediaStorage }, 'Storage module initialized');

  return { sheetsClient: null, storageAdapter: null };
}

export function getMediaStorage(): IMediaStorage | null {
  return mediaStorage;
}
