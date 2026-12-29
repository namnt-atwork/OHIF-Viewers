import { PubSubService } from '@ohif/core';
import type { StateStorageAdapter } from './storage/StateStorageAdapter';
import { IndexedDbAdapter } from './storage/IndexedDbAdapter';
import { CaptureRegistry } from '../registry/captureRegistry';
import { resolveScope } from '../utils/resolveScope';
import { resolveModeId } from '../utils/resolveModeId';
import { captureGrid, restoreGrid, type SerializedGrid } from '../serialize/grid';
import {
  capturePresentations,
  restorePresentations,
  type SerializedPresentations,
} from '../serialize/presentations';
import {
  captureMeasurements,
  restoreMeasurements,
  type SerializedMeasurements,
} from '../serialize/measurements';
import { captureUi, restoreUi, type SerializedUi } from '../serialize/ui';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import RestoreLoadingOverlay from '../components/RestoreLoadingOverlay';

export const SCHEMA_VERSION = 1;

/**
 * Structural guard for a restored record. Returns `false` for anything that is
 * not a well-formed record for the current schema, so `restore()` can fail open
 * (fall back to the default hanging protocol) instead of crashing while applying
 * corrupt or stale data.
 */
function isValidRecord(record: Record<string, any>): boolean {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return false;
  }
  if (record.version !== SCHEMA_VERSION) {
    return false;
  }
  if (!Array.isArray(record.studyInstanceUIDs)) {
    return false;
  }
  const grid = record.grid;
  if (grid !== undefined && grid !== null) {
    if (typeof grid !== 'object' || Array.isArray(grid)) {
      return false;
    }
    if (!grid.layout || typeof grid.layout !== 'object' || Array.isArray(grid.layout)) {
      return false;
    }
    if (
      grid.viewports !== undefined &&
      grid.viewports !== null &&
      !Array.isArray(grid.viewports)
    ) {
      return false;
    }
  }
  return true;
}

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
  /** While true, debounced persists are skipped (initial load / restore window). */
  private suppressPersist = false;
  /** Live per-viewport presentation snapshot (camera + VOI). */
  private latestPresentations: SerializedPresentations | null = null;
  private presentationRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly presentationRestoreDelayMs: number;
  /** Live measurement snapshot. */
  private latestMeasurements: SerializedMeasurements | null = null;
  private measurementUnsubscriptions: Array<{ unsubscribe: () => void }> = [];
  /** Live UI snapshot (active tool + cine + synchronizers + HP stage). */
  private latestUi: SerializedUi | null = null;
  private uiRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private uiUnsubscriptions: Array<{ unsubscribe: () => void }> = [];
  /** Key + in-flight promise for the record prefetched during boot. */
  private prefetchKey: string | null = null;
  private prefetchPromise: Promise<Record<string, any> | undefined> | null = null;
  /** True while the blocking restore overlay is shown. */
  private restoreLoadingVisible = false;
  /** React root + host node for the imperative restore overlay (createRoot). */
  private restoreLoadingRoot: Root | null = null;
  private restoreLoadingContainer: HTMLDivElement | null = null;

  constructor({ servicesManager, configuration = {} }) {
    super(StatePersistenceService.EVENTS);
    this.servicesManager = servicesManager;
    this.storageAdapter = configuration.storageAdapter ?? new IndexedDbAdapter();
    this.registry = new CaptureRegistry();
    this.persistDelayMs = configuration.persistDelayMs ?? 300;
    this.presentationRestoreDelayMs = configuration.presentationRestoreDelayMs ?? 3000;
    this.bindPageLifecycleHandlers();
    this.bindPresentationListeners();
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
    // Suppress the debounced persist while the mode boots: the snapshots are
    // still empty and a write here would clobber the saved record (especially
    // for slow studies, where it fires before restore() reads the record).
    this.suppressPersist = true;
    // Invalidate any record prefetched for a previous session so a mode re-entry
    // re-reads the (possibly updated) record instead of reusing a stale one.
    this.prefetchKey = null;
    this.prefetchPromise = null;
    this.refreshGridSnapshot();
    this.startGridSnapshotSubscription();
    this.refreshMeasurementsSnapshot();
    this.startMeasurementSubscription();
    this.startUiSubscription();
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
    this.refreshPresentationsSnapshot();
    this.refreshUiSnapshot();
    this.maybePrefetchRecord();
  }

  /**
   * Starts the IndexedDB read for the current key as early as possible (in
   * parallel with the hanging protocol's image loading) and caches the in-flight
   * promise. `restore()` reuses it when the key matches, so the read no longer
   * sits on the critical path after `VIEWPORTS_READY`.
   */
  private maybePrefetchRecord(): void {
    const studyInstanceUIDs = this.resolveStudyInstanceUIDs();
    if (!studyInstanceUIDs.length) {
      return;
    }
    const key = this.buildKey();
    if (this.prefetchKey === key && this.prefetchPromise) {
      return;
    }
    this.prefetchKey = key;
    // Keep the raw promise so restore() can await it and surface a rejection for
    // the fail-open discard path. The no-op catch only prevents an unhandled
    // rejection if restore() never awaits it.
    this.prefetchPromise = this.storageAdapter.get<Record<string, any>>(key);
    this.prefetchPromise.catch(() => undefined);
  }

  /**
   * Serializes the current per-viewport presentations (camera + VOI) while the
   * cornerstone viewports are alive. Presentations are not part of the grid and
   * are cleared by cornerstone's extension onModeExit, so they must be captured
   * continuously (grid changes + camera/VOI events), never at onModeExit.
   */
  private refreshPresentationsSnapshot(): void {
    const { viewportGridService, cornerstoneViewportService, displaySetService } =
      this.servicesManager?.services ?? {};
    this.latestPresentations = capturePresentations(
      viewportGridService,
      cornerstoneViewportService,
      displaySetService
    );
    this.schedulePersist();
  }

  /**
   * Debounced presentation refresh: CAMERA_MODIFIED / VOI_MODIFIED fire on every
   * frame during pan/zoom/window, so throttle the snapshot read.
   */
  private schedulePresentationRefresh(): void {
    if (this.presentationRefreshTimer) {
      clearTimeout(this.presentationRefreshTimer);
    }
    this.presentationRefreshTimer = setTimeout(() => {
      this.presentationRefreshTimer = null;
      this.refreshPresentationsSnapshot();
    }, 200);
  }

  /**
   * Listens to cornerstone's document-level camera/VOI events so the
   * presentation snapshot refreshes when the user pans/zooms/windows (these do
   * not fire GRID_STATE_CHANGED). The save-state extension is decoupled from
   * cornerstone, so these use the stable event-name strings.
   */
  private bindPresentationListeners(): void {
    if (typeof document === 'undefined') {
      return;
    }
    document.addEventListener(
      'CORNERSTONE_CAMERA_MODIFIED',
      () => this.schedulePresentationRefresh(),
      true
    );
    document.addEventListener(
      'CORNERSTONE_VOI_MODIFIED',
      () => this.schedulePresentationRefresh(),
      true
    );
  }

  /**
   * Applies saved presentations + measurements + UI state, then re-captures so
   * the debounced write does not clobber the saved record with empty snapshots.
   */
  private applySavedState(record: Record<string, any>): void {
    try {
      const viewportGridService = this.servicesManager?.services?.viewportGridService;
      const { cornerstoneViewportService, measurementService, displaySetService } =
        this.servicesManager?.services ?? {};

      if (record.presentations) {
        restorePresentations(
          viewportGridService,
          cornerstoneViewportService,
          displaySetService,
          record.presentations
        );
      }
      if (record.measurements) {
        restoreMeasurements(measurementService, displaySetService, record.measurements);
      }
      if (record.ui) {
        restoreUi(this.servicesManager?.services, record.ui);
      }

      // Re-capture the restored state so a later persist writes the restored (not
      // empty) snapshots instead of clobbering the saved record with null
      // measurements/presentations. addRawMeasurement broadcasts
      // RAW_MEASUREMENT_ADDED (not MEASUREMENT_ADDED), so it would not otherwise
      // refresh the measurement snapshot. Suppress the debounced persist during
      // this re-capture: restore() must only update the in-memory snapshots, and
      // an immediate write here would race the still-settling grid (in production
      // `suppressPersist` is already true from onModeEnter; this keeps the path
      // correct when restore() runs without it).
      const previousSuppress = this.suppressPersist;
      this.suppressPersist = true;
      try {
        this.refreshGridSnapshot();
        this.refreshMeasurementsSnapshot();
      } finally {
        this.suppressPersist = previousSuppress;
      }
    } finally {
      // Always clear the blocking restore overlay, even if applying one of the
      // saved domains throws, so a restore error cannot leave the viewer frozen.
      this.hideRestoreLoading();
    }
  }

  /**
   * Shows the blocking restore overlay as a standalone, fixed layer mounted
   * imperatively with `createRoot` (not through `uiModalService`, whose full
   * screen backdrop would dim/cover the toolbar). It fills only the area below
   * the 52px toolbar — matching the viewer's own boot loading — so the toolbar
   * stays visible above it. A no-op in environments without a DOM.
   *
   * `message` is optional: without it (the optimistic "bridge" call made from
   * `onModeEnter`) the overlay renders the exact same spinner as the boot
   * loading, so the two loadings merge into one continuous indicator with no
   * flash of the default layout. Once a saved record is confirmed, `restore()`
   * re-renders the overlay with a message to tell the user state is restoring.
   */
  public showRestoreLoading(message?: string): void {
    if (typeof document === 'undefined') {
      return;
    }

    // Lazily create the host node + React root on the first call, then reuse
    // them so a later message update re-renders in place (no remount flicker).
    let root = this.restoreLoadingRoot;
    if (!this.restoreLoadingContainer || !root) {
      const container = document.createElement('div');
      container.setAttribute('data-testid', 'restore-loading-overlay');
      document.body.appendChild(container);
      this.restoreLoadingContainer = container;
      root = createRoot(container);
      this.restoreLoadingRoot = root;
    }

    this.restoreLoadingVisible = true;

    // Reuse the app's standard loading indicator (respecting any customization)
    // so the restore overlay is visually consistent with the viewer's own boot
    // loading. Falls back to the default inside RestoreLoadingOverlay when no
    // customization service / loader is available.
    const customizationService = this.servicesManager?.services?.customizationService;
    const LoadingIndicator =
      customizationService?.getCustomization?.('ui.loadingIndicatorProgress') || undefined;

    root.render(createElement(RestoreLoadingOverlay, { LoadingIndicator, message }));
  }

  /**
   * Hides the restore overlay. Idempotent and safe to call when no overlay was
   * shown, so it never dismisses an unrelated modal.
   */
  public hideRestoreLoading(): void {
    if (!this.restoreLoadingVisible) {
      return;
    }
    this.restoreLoadingVisible = false;

    const root = this.restoreLoadingRoot;
    this.restoreLoadingRoot = null;
    const container = this.restoreLoadingContainer;
    this.restoreLoadingContainer = null;

    root?.unmount();
    container?.remove();
  }

  /**
   * Applies saved presentations + measurements + UI state once the restored
   * layout's viewports are ready again. The restore's `setLayout` always resets
   * each viewport to `isReady: false`, so the saved state must not be applied
   * until the viewports have re-mounted/enabled.
   *
   * A second `VIEWPORTS_READY` fires only when the restored layout changes the
   * grid's `${numCols}-${numRows}` hash. When the dimensions are unchanged the
   * hash is identical and that event never re-fires, so a fixed-timeout fallback
   * covers the unchanged case (where the viewport re-configures in place).
   */
  private restoreAfterGridReady(record: Record<string, any>): void {
    const viewportGridService = this.servicesManager?.services?.viewportGridService;
    if (!viewportGridService?.subscribe || !viewportGridService.EVENTS?.VIEWPORTS_READY) {
      // Cannot wait for readiness; apply best-effort now (setPresentations
      // no-ops safely for viewports that are not mounted yet).
      this.applySavedState(record);
      return;
    }

    let subscription = viewportGridService.subscribe(
      viewportGridService.EVENTS.VIEWPORTS_READY,
      () => {
        subscription?.unsubscribe();
        subscription = null;
        this.applySavedState(record);
      }
    );

    // Fallback for when the restored layout's dimensions are identical to the
    // HP's, so no second VIEWPORTS_READY fires (same layout hash). Generous
    // delay so the normal path above wins first.
    setTimeout(() => {
      if (subscription) {
        subscription.unsubscribe();
        subscription = null;
        this.applySavedState(record);
      }
    }, this.presentationRestoreDelayMs);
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
   * Serializes the current measurements while they are still intact. Measurements
   * are cleared by MeasurementService.onModeExit (a SERVICE hook, after extension
   * hooks), but on tab-close that never fires — so capture them continuously on
   * measurement events instead.
   */
  private refreshMeasurementsSnapshot(): void {
    const { measurementService } = this.servicesManager?.services ?? {};
    this.latestMeasurements = captureMeasurements(measurementService);
    this.schedulePersist();
  }

  private startMeasurementSubscription(): void {
    this.measurementUnsubscriptions.forEach(subscription => subscription.unsubscribe());
    this.measurementUnsubscriptions = [];

    const measurementService = this.servicesManager?.services?.measurementService;
    if (!measurementService?.subscribe || !measurementService.EVENTS) {
      return;
    }

    const events = [
      measurementService.EVENTS.MEASUREMENT_ADDED,
      measurementService.EVENTS.MEASUREMENT_UPDATED,
      measurementService.EVENTS.MEASUREMENT_REMOVED,
    ].filter(Boolean);

    for (const event of events) {
      this.measurementUnsubscriptions.push(
        measurementService.subscribe(event, () => this.refreshMeasurementsSnapshot())
      );
    }
  }

  /**
   * Serializes the current UI/ancillary state (active tool, cine, synchronizers,
   * HP stage) while the services are alive. Cine and synchronizers are cleared
   * by cornerstone's extension onModeExit and are unreliable there, so this
   * snapshot is captured continuously (grid changes + cine/tool/synchronizer
   * events) and never read at onModeExit.
   */
  private refreshUiSnapshot(): void {
    this.latestUi = captureUi(this.servicesManager?.services);
    this.schedulePersist();
  }

  /**
   * Debounced UI refresh: cine toggles and tool activations can fire in bursts,
   * so throttle the snapshot read.
   */
  private scheduleUiRefresh(): void {
    if (this.uiRefreshTimer) {
      clearTimeout(this.uiRefreshTimer);
    }
    this.uiRefreshTimer = setTimeout(() => {
      this.uiRefreshTimer = null;
      this.refreshUiSnapshot();
    }, 200);
  }

  /**
   * Listens for UI-state changes that do not fire GRID_STATE_CHANGED: cine
   * (CINE_STATE_CHANGED) and tool activation (TOOL_ACTIVATED /
   * PRIMARY_TOOL_ACTIVATED). Synchronizers have no service event, so they are
   * re-read fresh at `capture()` instead of being subscribed here.
   */
  private startUiSubscription(): void {
    this.uiUnsubscriptions.forEach(subscription => subscription.unsubscribe());
    this.uiUnsubscriptions = [];

    const { cineService, toolGroupService } = this.servicesManager?.services ?? {};

    if (cineService?.subscribe && cineService.EVENTS?.CINE_STATE_CHANGED) {
      this.uiUnsubscriptions.push(
        cineService.subscribe(cineService.EVENTS.CINE_STATE_CHANGED, () =>
          this.scheduleUiRefresh()
        )
      );
    }

    if (toolGroupService?.subscribe) {
      const toolEvents = [
        toolGroupService.EVENTS?.TOOL_ACTIVATED,
        toolGroupService.EVENTS?.PRIMARY_TOOL_ACTIVATED,
      ].filter(Boolean);
      for (const event of toolEvents) {
        this.uiUnsubscriptions.push(
          toolGroupService.subscribe(event, () => this.scheduleUiRefresh())
        );
      }
    }

    // Synchronizer toggles (toolbar) do not emit a service event. Rather than
    // importing the cornerstone extension's synchronizers store (which would
    // couple this service to cornerstone), synchronizers are re-read fresh at
    // `capture()` time from `syncGroupService` — they are still alive at every
    // capture point (pagehide / onModeExit) unlike cine.
  }

  /**
   * Schedules a debounced write of the current snapshot. This is the PRIMARY
   * save trigger: state is persisted continuously during interaction, so it
   * survives a tab close (where `onModeExit` never fires).
   */
  private schedulePersist(): void {
    if (this.suppressPersist) {
      return;
    }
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

    // Synchronizers, active tool and HP stage are still intact at every capture
    // point, so read them fresh (catching a toolbar synchronizer toggle that no
    // grid/cine/tool event observed). Cine is cleared by cornerstone's extension
    // onModeExit before this service's own onModeExit, so prefer the continuous
    // snapshot for cine.
    const freshUi = captureUi(this.servicesManager?.services);
    const ui =
      freshUi && this.latestUi
        ? { ...freshUi, cine: this.latestUi.cine ?? freshUi.cine }
        : (freshUi ?? this.latestUi);

    const record = {
      version: SCHEMA_VERSION,
      savedAt: Date.now(),
      modeId: this.resolveModeId(),
      studyInstanceUIDs,
      grid,
      presentations: this.latestPresentations,
      measurements: this.latestMeasurements,
      ui,
      ...(await this.registry.capture({ servicesManager: this.servicesManager })),
    };

    await this.persistRecord(key, record);
    this._broadcastEvent(StatePersistenceService.EVENTS.STATE_CAPTURED, { key });
    return key;
  }

  async restore(): Promise<boolean> {
    const studyInstanceUIDs = this.resolveStudyInstanceUIDs();
    if (!studyInstanceUIDs.length) {
      this.hideRestoreLoading();
      return false;
    }

    const key = this.buildKey();

    // Phase 6 hardening: a corrupt/unreadable record (failed structured clone,
    // IndexedDB corruption, etc.) must not crash app startup. Fail open to the
    // default hanging protocol and best-effort discard the bad record.
    let record: Record<string, any> | undefined;
    try {
      // Reuse the prefetch started during boot when the key matches; otherwise
      // fall back to a direct read.
      record =
        this.prefetchKey === key && this.prefetchPromise
          ? await this.prefetchPromise
          : await this.storageAdapter.get<Record<string, any>>(key);
    } catch (error) {
      this.suppressPersist = false;
      await this.discardRecord(key);
      this.hideRestoreLoading();
      return false;
    }

    if (!record) {
      this.suppressPersist = false;
      this.hideRestoreLoading();
      return false;
    }

    // Reject records that are malformed or from an incompatible schema version
    // (fail open + discard). A real migration hook can be added here when
    // SCHEMA_VERSION advances; for now discarding is the safe behavior.
    if (!isValidRecord(record)) {
      this.suppressPersist = false;
      await this.discardRecord(key);
      this.hideRestoreLoading();
      return false;
    }

    const { viewportGridService, displaySetService } = this.servicesManager?.services ?? {};

    // Block interaction from here until the saved state is fully applied, so the
    // user cannot interact with (or see) the default layout before restore lands.
    this.showRestoreLoading('Restoring saved state…');

    try {
      if (record.grid) {
        await restoreGrid(viewportGridService, displaySetService, record.grid);
      }
      const hasDeferredState = Boolean(record.presentations || record.measurements || record.ui);
      if (hasDeferredState) {
        // `restoreGrid`'s `setLayout` dispatches a React state update, so its
        // reducer (and the per-viewport re-configuration) run after this async
        // function has already continued. Apply the saved presentations +
        // measurements + UI only once those viewports are ready again
        // (applySavedState clears the loading overlay when done).
        this.restoreAfterGridReady(record);
      }

      // Re-enable the debounced persist now that the saved state has been read and
      // the (empty) boot-time snapshots can no longer clobber it.
      this.suppressPersist = false;

      await this.registry.restore(record, { servicesManager: this.servicesManager });
      this._broadcastEvent(StatePersistenceService.EVENTS.STATE_RESTORED, { key });

      if (!hasDeferredState) {
        // Grid + registry only (no deferred presentations/measurements/UI):
        // everything was applied synchronously above, so clear the overlay now.
        this.hideRestoreLoading();
      }
      return true;
    } catch (error) {
      // Fail open, but never leave the blocking overlay up.
      this.hideRestoreLoading();
      throw error;
    }
  }

  /**
   * Best-effort removal of an unusable record (corrupt / wrong schema version).
   * Deletion can itself fail on a broken database, so errors are swallowed —
   * fail-open must never throw out of `restore()`.
   */
  private async discardRecord(key: string): Promise<void> {
    try {
      await this.storageAdapter.delete(key);
    } catch (error) {
      // Ignore: a corrupt record may also fail to delete.
    }
  }

  /**
   * Writes a record for `key`, serializing concurrent writers across tabs and
   * refusing to clobber a strictly newer record (Phase 6 multi-tab safety).
   *
   * `savedAt` (capture time) acts as the optimistic-concurrency revision: the
   * stored record is read first and the write is skipped when it is strictly
   * newer, so two tabs flushing at once can no longer race to overwrite each
   * other out of order. Web Locks provide the cross-tab mutual exclusion for
   * that compare-then-write; when unavailable (older browsers, test envs) the
   * guard still runs best-effort without the lock.
   *
   * Limitation: this guards write-ordering races (e.g. two tabs flushing at the
   * same time), not the "two tabs actively editing the same study in parallel"
   * semantic last-writer-wins case — that would need a single-writer lease or
   * per-domain content merge and is deferred as out of scope for now.
   */
  private async persistRecord(key: string, record: Record<string, any>): Promise<void> {
    const write = async () => {
      const existing = await this.storageAdapter.get<Record<string, any>>(key);
      if (existing && typeof existing.savedAt === 'number' && existing.savedAt > record.savedAt) {
        // Another tab already persisted a newer snapshot; don't overwrite it
        // with this (older) one.
        return;
      }
      await this.storageAdapter.set(key, record);
    };

    if (
      typeof navigator !== 'undefined' &&
      navigator.locks &&
      typeof navigator.locks.request === 'function'
    ) {
      await navigator.locks.request(key, { mode: 'exclusive' }, write);
      return;
    }
    await write();
  }

  async clear(): Promise<void> {
    const key = this.buildKey();
    await this.storageAdapter.delete(key);
    this._broadcastEvent(StatePersistenceService.EVENTS.STATE_CLEARED, { key });
  }
}
