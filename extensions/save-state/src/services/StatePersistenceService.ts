import { PubSubService } from '@ohif/core';
import type { StateStorageAdapter } from './storage/StateStorageAdapter';
import { IndexedDbAdapter } from './storage/IndexedDbAdapter';
import { CaptureRegistry } from '../registry/captureRegistry';
import { resolveScope } from '../utils/resolveScope';
import { resolveModeId } from '../utils/resolveModeId';
import { captureGrid, restoreGrid } from '../serialize/grid';

export const SCHEMA_VERSION = 1;

/**
 * Orchestrates capture/restore of viewer state.
 *
 * - `capture()` snapshots every registered domain (grid + registry modules) into
 *   a single record and writes it to the storage adapter.
 * - `restore()` reads the record for the current study/mode/user and applies it.
 * - `clear()` removes the record.
 *
 * The storage key is `${SCHEMA_VERSION}:${scope}:${modeId}:${studyUIDs.join('|')}`
 * (see plan §5). `modeId` is derived from the URL `routeName` because
 * `onModeEnter`/`onModeExit` do not receive the mode id.
 */
export default class StatePersistenceService extends PubSubService {
  public static readonly EVENTS = {
    STATE_CAPTURED: 'event::stateCaptured',
    STATE_RESTORED: 'event::stateRestored',
    STATE_CLEARED: 'event::stateCleared',
  };

  public static REGISTRATION = {
    name: 'statePersistenceService',
    altName: 'StatePersistenceService',
    create: ({ servicesManager, configuration = {} }) => {
      return new StatePersistenceService({ servicesManager, configuration });
    },
  };

  private readonly servicesManager: Record<string, any>;
  private readonly storageAdapter: StateStorageAdapter;
  private readonly registry: CaptureRegistry;
  /**
   * Mode discriminator cached at `onModeEnter` (when the URL is still the mode
   * route). It must not be read from the URL at `onModeExit`, because by then
   * the URL has already changed to the worklist `/`.
   */
  private currentModeId: string | null = null;

  constructor({ servicesManager, configuration = {} }) {
    super(StatePersistenceService.EVENTS);
    this.servicesManager = servicesManager;
    this.storageAdapter = configuration.storageAdapter ?? new IndexedDbAdapter();
    this.registry = new CaptureRegistry();
  }

  getStorageAdapter(): StateStorageAdapter {
    return this.storageAdapter;
  }

  getCaptureRegistry(): CaptureRegistry {
    return this.registry;
  }

  resolveScope(): string {
    const userAuthenticationService = this.servicesManager?.services?.userAuthenticationService;
    return resolveScope(userAuthenticationService?.getUser?.());
  }

  /**
   * Called by the services manager on mode entry (before the extension's own
   * `onModeEnter`). Caches the mode discriminator while the URL is still the
   * mode route. `onModeExit` runs later, after the URL has changed to the
   * worklist `/`, so reading the URL there would yield an empty discriminator
   * and the storage key would not match the one used at capture.
   */
  public onModeEnter(): void {
    this.currentModeId = resolveModeId();
  }

  resolveModeId(): string {
    return this.currentModeId ?? resolveModeId();
  }

  resolveStudyInstanceUIDs(): string[] {
    const displaySetService = this.servicesManager?.services?.displaySetService;
    const displaySets = displaySetService?.getActiveDisplaySets?.() ?? [];
    const uids = new Set<string>();
    for (const displaySet of displaySets) {
      const uid = displaySet?.StudyInstanceUID;
      if (uid) {
        uids.add(uid);
      }
    }
    return Array.from(uids).sort();
  }

  buildKey(): string {
    return `${SCHEMA_VERSION}:${this.resolveScope()}:${this.resolveModeId()}:${this.resolveStudyInstanceUIDs().join('|')}`;
  }

  async capture(): Promise<string | null> {
    const studyInstanceUIDs = this.resolveStudyInstanceUIDs();
    if (!studyInstanceUIDs.length) {
      return null;
    }

    const key = this.buildKey();
    const viewportGridService = this.servicesManager?.services?.viewportGridService;

    const record = {
      version: SCHEMA_VERSION,
      savedAt: Date.now(),
      modeId: this.resolveModeId(),
      studyInstanceUIDs,
      grid: captureGrid(viewportGridService),
      ...(await this.registry.capture({ servicesManager: this.servicesManager })),
    };

    await this.storageAdapter.set(key, record);
    this._broadcastEvent(StatePersistenceService.EVENTS.STATE_CAPTURED, { key });
    return key;
  }

  async restore(): Promise<boolean> {
    const studyInstanceUIDs = this.resolveStudyInstanceUIDs();
    if (!studyInstanceUIDs.length) {
      return false;
    }

    const key = this.buildKey();
    const record = await this.storageAdapter.get<Record<string, any>>(key);
    if (!record) {
      return false;
    }

    const viewportGridService = this.servicesManager?.services?.viewportGridService;
    if (record.grid) {
      await restoreGrid(viewportGridService, record.grid);
    }

    await this.registry.restore(record, { servicesManager: this.servicesManager });
    this._broadcastEvent(StatePersistenceService.EVENTS.STATE_RESTORED, { key });
    return true;
  }

  async clear(): Promise<void> {
    const key = this.buildKey();
    await this.storageAdapter.delete(key);
    this._broadcastEvent(StatePersistenceService.EVENTS.STATE_CLEARED, { key });
  }
}
