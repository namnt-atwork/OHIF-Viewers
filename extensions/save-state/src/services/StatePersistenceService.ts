import { PubSubService } from '@ohif/core';
import type { StateStorageAdapter } from './storage/StateStorageAdapter';
import { IndexedDbAdapter } from './storage/IndexedDbAdapter';
import { CaptureRegistry } from '../registry/captureRegistry';
import { resolveScope } from '../utils/resolveScope';
import { resolveModeId } from '../utils/resolveModeId';
import { captureGrid, restoreGrid, type SerializedGrid } from '../serialize/grid';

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
  /** Live grid snapshot captured while the display set store is still intact. */
  private latestGrid: SerializedGrid | null = null;
  private gridUnsubscriptions: Array<{ unsubscribe: () => void }> = [];
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly persistDelayMs: number;

  constructor({ servicesManager, configuration = {} }) {
    super(StatePersistenceService.EVENTS);
    this.servicesManager = servicesManager;
    this.storageAdapter = configuration.storageAdapter ?? new IndexedDbAdapter();
    this.registry = new CaptureRegistry();
    this.persistDelayMs = configuration.persistDelayMs ?? 300;
    this.bindPageLifecycleHandlers();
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
   * mode route, and starts capturing a live grid snapshot. Both are needed at
   * `onModeExit`, which runs after the URL has changed to the worklist `/` and
   * after the cornerstone extension has cleared the display set store — so
   * neither the modeId nor the SeriesInstanceUIDs can be read reliably there.
   */
  public onModeEnter(): void {
    this.currentModeId = resolveModeId();
    this.refreshGridSnapshot();
    this.startGridSnapshotSubscription();
  }

  /**
   * Serializes the current grid while the display set store is still intact.
   * At `onModeExit` the cornerstone extension's `clearCacheData()` has already
   * wiped the display set store, so SeriesInstanceUIDs can no longer be
   * resolved from `displaySetInstanceUIDs` — keep a fresh in-memory snapshot
   * instead and refresh it on every grid change.
   */
  private refreshGridSnapshot(): void {
    const { viewportGridService, displaySetService } = this.servicesManager?.services ?? {};
    this.latestGrid = captureGrid(viewportGridService, displaySetService);
    this.schedulePersist();
  }

  private startGridSnapshotSubscription(): void {
    this.gridUnsubscriptions.forEach(subscription => subscription.unsubscribe());
    this.gridUnsubscriptions = [];

    const viewportGridService = this.servicesManager?.services?.viewportGridService;
    if (!viewportGridService?.subscribe || !viewportGridService.EVENTS) {
      return;
    }

    // Refresh the snapshot on any grid change. The active viewport only
    // broadcasts ACTIVE_VIEWPORT_ID_CHANGED (not GRID_STATE_CHANGED), so it
    // must be subscribed separately — otherwise the captured active viewport
    // stays stale from the last layout/series change.
    const events = [
      viewportGridService.EVENTS.GRID_STATE_CHANGED,
      viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
    ].filter(Boolean);

    for (const event of events) {
      this.gridUnsubscriptions.push(
        viewportGridService.subscribe(event, () => this.refreshGridSnapshot())
      );
    }
  }

  /**
   * Schedules a debounced write of the current snapshot. This is the PRIMARY
   * save trigger: state is persisted continuously during interaction, so it
   * survives a tab close (where `onModeExit` never fires).
   */
  private schedulePersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.capture().catch(() => {
        // Ignore write failures; continuous persistence is best-effort.
      });
    }, this.persistDelayMs);
  }

  /**
   * Best-effort flush when the tab is hidden or closed (`onModeExit` does not
   * fire on tab close). `pagehide`/`visibilitychange` are more reliable than
   * `beforeunload`. The state is already persisted continuously, so this only
   * catches the trailing debounce window.
   */
  private bindPageLifecycleHandlers(): void {
    if (typeof window === 'undefined') {
      return;
    }
    const flush = () => {
      if (this.persistTimer) {
        clearTimeout(this.persistTimer);
        this.persistTimer = null;
      }
      this.capture().catch(() => {
        // Ignore write failures on flush.
      });
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    });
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
    const { viewportGridService, displaySetService } = this.servicesManager?.services ?? {};

    const grid = this.latestGrid ?? captureGrid(viewportGridService, displaySetService);

    // The grid state is still intact at onModeExit (its service reset runs after
    // extension hooks), but the continuous snapshot may hold a stale
    // activeViewportId: ACTIVE_VIEWPORT_ID_CHANGED is broadcast on a macrotask
    // that can race the React re-render, so the snapshot read could see the old
    // focus. Refresh just the activeViewportId from the live grid state.
    if (grid) {
      const liveActiveViewportId = viewportGridService?.getState?.()?.activeViewportId;
      if (liveActiveViewportId) {
        grid.activeViewportId = liveActiveViewportId;
      }
    }

    const record = {
      version: SCHEMA_VERSION,
      savedAt: Date.now(),
      modeId: this.resolveModeId(),
      studyInstanceUIDs,
      grid,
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

    const { viewportGridService, displaySetService } = this.servicesManager?.services ?? {};
    if (record.grid) {
      await restoreGrid(viewportGridService, displaySetService, record.grid);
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
