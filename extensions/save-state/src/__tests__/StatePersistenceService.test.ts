import StatePersistenceService, { SCHEMA_VERSION } from '../services/StatePersistenceService';
import type { StateStorageAdapter } from '../services/storage/StateStorageAdapter';

// The restore overlay is mounted imperatively via `createRoot`. Keep it a no-op
// in tests (we assert on the host container, not on the rendered React tree).
jest.mock('react-dom/client', () => ({
  createRoot: jest.fn(() => ({
    render: jest.fn(),
    unmount: jest.fn(),
  })),
}));

beforeEach(() => {
  document.body.innerHTML = '';
});

function createMemoryAdapter() {
  const store = new Map<string, unknown>();
  const adapter: StateStorageAdapter = {
    get: async key => store.get(key),
    set: async (key, value) => {
      store.set(key, value);
    },
    delete: async key => {
      store.delete(key);
    },
    getKeys: async prefix =>
      Array.from(store.keys()).filter(key => !prefix || key.startsWith(prefix)),
    clear: async () => {
      store.clear();
    },
  };
  return { adapter, store };
}

const DEFAULT_DISPLAY_SETS = [
  // Intentionally out of order to prove the key sorts StudyInstanceUIDs.
  { StudyInstanceUID: 'study-2', SeriesInstanceUID: 'series-2', displaySetInstanceUID: 'ds-2' },
  { StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1', displaySetInstanceUID: 'ds-1' },
];

function createService({
  displaySets = DEFAULT_DISPLAY_SETS,
  user = { profile: { sub: 'user-1', preferred_username: 'jdoe' } },
  storageAdapter,
} = {}) {
  const { adapter, store } = storageAdapter
    ? { adapter: storageAdapter, store: null }
    : createMemoryAdapter();

  const viewportGridService = {
    getState: () => ({
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: true,
      activeViewportId: 'vp-1',
      viewports: new Map([
        [
          'vp-1',
          {
            viewportId: 'vp-1',
            positionId: '0-0',
            displaySetInstanceUIDs: ['ds-1'],
            x: 0,
            y: 0,
            width: 0.5,
            height: 1,
          },
        ],
        [
          'vp-2',
          {
            viewportId: 'vp-2',
            positionId: '1-0',
            displaySetInstanceUIDs: ['ds-2'],
            x: 0.5,
            y: 0,
            width: 0.5,
            height: 1,
          },
        ],
      ]),
    }),
    getLayoutOptionsFromState: state =>
      Array.from(state.viewports.values()).map(v => ({
        x: v.x,
        y: v.y,
        width: v.width,
        height: v.height,
      })),
    setLayout: jest.fn().mockImplementation(async options => {
      // Simulate the SET_LAYOUT reducer invoking findOrCreateViewport per pane.
      const { numRows, numCols, findOrCreateViewport } = options;
      for (let row = 0; row < numRows; row++) {
        for (let col = 0; col < numCols; col++) {
          findOrCreateViewport(col + row * numCols, `${col}-${row}`);
        }
      }
    }),
    setDisplaySetsForViewports: jest.fn().mockResolvedValue(undefined),
    setActiveViewportId: jest.fn(),
    subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })),
    EVENTS: {
      GRID_STATE_CHANGED: 'event::gridStateChanged',
      ACTIVE_VIEWPORT_ID_CHANGED: 'event::activeviewportidchanged',
    },
  };

  const servicesManager = {
    services: {
      userAuthenticationService: { getUser: () => user },
      displaySetService: {
        getActiveDisplaySets: () => displaySets,
        getDisplaySetByUID: uid => displaySets.find(ds => ds.displaySetInstanceUID === uid),
        getDisplaySetsForSeries: seriesUID =>
          displaySets.filter(ds => ds.SeriesInstanceUID === seriesUID),
      },
      viewportGridService,
    },
  };

  const service = new StatePersistenceService({
    servicesManager,
    configuration: { storageAdapter: adapter },
  });

  return { service, adapter, store, viewportGridService };
}

describe('StatePersistenceService', () => {
  describe('resolveScope', () => {
    it('returns profile.sub when authenticated', () => {
      const { service } = createService();
      expect(service.resolveScope()).toBe('user-1');
    });
  });

  describe('buildKey', () => {
    it('formats SCHEMA_VERSION:scope:modeId:sortedStudyInstanceUIDs', () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service } = createService();

      expect(service.resolveModeId()).toBe('viewer');
      expect(service.buildKey()).toBe(`${SCHEMA_VERSION}:user-1:viewer:study-1|study-2`);
    });
  });

  describe('modeId caching (stable across onModeExit)', () => {
    it('keeps the discriminator captured at onModeEnter after the URL changes', () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service } = createService();

      service.onModeEnter(); // caches 'viewer' while the URL is the mode route

      // onModeExit runs after navigating back to the worklist `/`.
      window.history.pushState({}, '', '/');

      expect(service.resolveModeId()).toBe('viewer');
      expect(service.buildKey()).toBe(`${SCHEMA_VERSION}:user-1:viewer:study-1|study-2`);
    });
  });

  describe('continuous grid capture', () => {
    it('captures series during onModeEnter so capture() has them at onModeExit', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter } = createService();

      service.onModeEnter(); // snapshot captured while the display set store is intact

      const key = await service.capture();
      const record = (await adapter.get(key)) as Record<string, any>;

      expect(record.grid.viewports).toHaveLength(2);
      expect(record.grid.viewports[0].seriesInstanceUIDs).toEqual(['series-1']);
      expect(record.grid.viewports[1].seriesInstanceUIDs).toEqual(['series-2']);
    });

    it('re-enters the mode without crashing (unsubscribes the previous subscriptions)', () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, viewportGridService } = createService();

      service.onModeEnter();
      expect(() => service.onModeEnter()).not.toThrow();
      // 2 events (grid state + active viewport) per mode entry.
      expect(viewportGridService.subscribe).toHaveBeenCalledTimes(4);
    });

    it('refreshes the active viewport from the live grid state at capture', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { adapter } = createMemoryAdapter();

      let activeViewportId = 'vp-1';
      const viewportGridService = {
        getState: () => ({
          layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
          isHangingProtocolLayout: true,
          activeViewportId,
          viewports: new Map([
            ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'], x: 0, y: 0, width: 0.5, height: 1 }],
            ['vp-2', { viewportId: 'vp-2', positionId: '1-0', displaySetInstanceUIDs: ['ds-2'], x: 0.5, y: 0, width: 0.5, height: 1 }],
          ]),
        }),
        getLayoutOptionsFromState: state =>
          Array.from(state.viewports.values()).map(v => ({ x: v.x, y: v.y, width: v.width, height: v.height })),
        setLayout: jest.fn().mockResolvedValue(undefined),
        setActiveViewportId: jest.fn(),
        subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })),
        EVENTS: { GRID_STATE_CHANGED: 'grid', ACTIVE_VIEWPORT_ID_CHANGED: 'active' },
      };

      const servicesManager = {
        services: {
          userAuthenticationService: { getUser: () => ({ profile: { sub: 'user-1' } }) },
          displaySetService: {
            getActiveDisplaySets: () => [
              { StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1', displaySetInstanceUID: 'ds-1' },
              { StudyInstanceUID: 'study-2', SeriesInstanceUID: 'series-2', displaySetInstanceUID: 'ds-2' },
            ],
            getDisplaySetByUID: uid =>
              uid === 'ds-1' ? { SeriesInstanceUID: 'series-1' } : { SeriesInstanceUID: 'series-2' },
            getDisplaySetsForSeries: seriesUID =>
              [{ displaySetInstanceUID: seriesUID === 'series-1' ? 'ds-1' : 'ds-2' }],
          },
          viewportGridService,
        },
      };

      const service = new StatePersistenceService({
        servicesManager,
        configuration: { storageAdapter: adapter },
      });

      service.onModeEnter(); // snapshot captures activeViewportId 'vp-1'

      // The user focuses vp-2 after the last snapshot refresh.
      activeViewportId = 'vp-2';

      const key = await service.capture();
      const record = (await adapter.get(key)) as Record<string, any>;
      expect(record.grid.activeViewportId).toBe('vp-2');
    });
  });

  describe('no-op when there is no study', () => {
    it('capture() returns null and writes nothing', async () => {
      const { service, adapter } = createService({ displaySets: [] });

      await expect(service.capture()).resolves.toBeNull();
      await expect(adapter.getKeys()).resolves.toEqual([]);
    });

    it('restore() returns false without reading storage', async () => {
      const { service, adapter } = createService({ displaySets: [] });

      await expect(service.restore()).resolves.toBe(false);
      await expect(adapter.getKeys()).resolves.toEqual([]);
    });
  });

  describe('capture / restore round-trip', () => {
    it('writes a record and re-applies grid + registry modules on restore', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter, viewportGridService } = createService();

      const restoreMeasurements = jest.fn();
      service.getCaptureRegistry().register({
        id: 'measurements',
        capture: () => ['m-1'],
        restore: restoreMeasurements,
      });

      const key = await service.capture();
      expect(key).toBe(`${SCHEMA_VERSION}:user-1:viewer:study-1|study-2`);

      const record = (await adapter.get(key)) as Record<string, unknown>;
      expect(record.version).toBe(SCHEMA_VERSION);
      expect(record.studyInstanceUIDs).toEqual(['study-1', 'study-2']);
      expect(record.grid).toBeTruthy();
      expect(record.measurements).toEqual(['m-1']);

      viewportGridService.setLayout.mockClear();
      await expect(service.restore()).resolves.toBe(true);

      expect(viewportGridService.setLayout).toHaveBeenCalledTimes(1);
      expect(viewportGridService.setLayout.mock.calls[0][0].activeViewportId).toBe('vp-1');
      expect(restoreMeasurements).toHaveBeenCalledWith(['m-1'], expect.anything());
    });

    it('clear() removes the record for the current key', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter } = createService();

      await service.capture();
      await expect(adapter.getKeys()).resolves.toHaveLength(1);

      await service.clear();
      await expect(adapter.getKeys()).resolves.toEqual([]);
    });
  });

  describe('continuous persistence', () => {
    it('does not persist during the boot window (suppressed)', async () => {
      jest.useFakeTimers();
      try {
        window.history.pushState({}, '', '/viewer/DICOMWeb');
        const { service, adapter } = createService();

        service.onModeEnter(); // suppressPersist = true (empty snapshots)

        await jest.advanceTimersByTimeAsync(400);

        // No write during the boot window — a write here would clobber the saved record.
        await expect(adapter.getKeys()).resolves.toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    });

    it('flushes on pagehide (tab close)', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter } = createService();
      service.onModeEnter();

      window.dispatchEvent(new Event('pagehide'));
      await new Promise(resolve => setTimeout(resolve, 0));

      await expect(adapter.getKeys()).resolves.toHaveLength(1);
    });
  });

  describe('restore hardening (fail open)', () => {
    it('fails open and discards the record when storage read throws', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const throwingAdapter: StateStorageAdapter = {
        get: jest.fn().mockRejectedValue(new Error('IndexedDB corrupt')),
        set: jest.fn().mockResolvedValue(undefined),
        delete: jest.fn().mockResolvedValue(undefined),
        getKeys: jest.fn().mockResolvedValue([]),
        clear: jest.fn().mockResolvedValue(undefined),
      };
      const { service, viewportGridService } = createService({ storageAdapter: throwingAdapter });

      await expect(service.restore()).resolves.toBe(false);
      expect(throwingAdapter.delete).toHaveBeenCalled();
      expect(viewportGridService.setLayout).not.toHaveBeenCalled();
    });

    it('fails open and discards a record from an incompatible schema version', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter, viewportGridService } = createService();
      const key = service.buildKey();
      await adapter.set(key, {
        version: SCHEMA_VERSION + 1,
        studyInstanceUIDs: ['study-1', 'study-2'],
        grid: {},
      });

      await expect(service.restore()).resolves.toBe(false);
      await expect(adapter.get(key)).resolves.toBeUndefined();
      expect(viewportGridService.setLayout).not.toHaveBeenCalled();
    });

    it('fails open and discards a malformed (non-object) record', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter, viewportGridService } = createService();
      const key = service.buildKey();
      await adapter.set(key, 'corrupt');

      await expect(service.restore()).resolves.toBe(false);
      await expect(adapter.get(key)).resolves.toBeUndefined();
      expect(viewportGridService.setLayout).not.toHaveBeenCalled();
    });

    it('fails open and discards a record with an invalid grid payload', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter, viewportGridService } = createService();
      const key = service.buildKey();
      await adapter.set(key, {
        version: SCHEMA_VERSION,
        studyInstanceUIDs: ['study-1', 'study-2'],
        grid: 'not-an-object',
      });

      await expect(service.restore()).resolves.toBe(false);
      await expect(adapter.get(key)).resolves.toBeUndefined();
      expect(viewportGridService.setLayout).not.toHaveBeenCalled();
    });

    it('returns false without discarding when no record exists', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter } = createService();
      const key = service.buildKey();

      await expect(service.restore()).resolves.toBe(false);
      await expect(adapter.get(key)).resolves.toBeUndefined();
    });
  });

  describe('multi-tab safety (persistRecord)', () => {
    it('does not clobber a strictly newer record already persisted by another tab', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { service, adapter } = createService();
      const key = service.buildKey();
      const newerSavedAt = Date.now() + 60_000;
      await adapter.set(key, {
        version: SCHEMA_VERSION,
        savedAt: newerSavedAt,
        studyInstanceUIDs: ['study-1', 'study-2'],
        grid: { layout: { numRows: 1, numCols: 1 } },
      });

      await expect(service.capture()).resolves.toBe(key);

      const stored = (await adapter.get(key)) as Record<string, any>;
      expect(stored.savedAt).toBe(newerSavedAt); // stale write skipped
      expect(stored.studyInstanceUIDs).toEqual(['study-1', 'study-2']);
    });

    it('serializes the compare-and-swap under an exclusive Web Lock when available', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const request = jest.fn((name, options, callback) => callback());
      Object.defineProperty(navigator, 'locks', {
        value: { request },
        configurable: true,
      });

      try {
        const { service, adapter } = createService();
        const key = await service.capture();

        expect(request).toHaveBeenCalledTimes(1);
        expect(request.mock.calls[0][0]).toBe(key);
        expect(request.mock.calls[0][1]).toEqual({ mode: 'exclusive' });
        await expect(adapter.get(key)).resolves.toBeTruthy();
      } finally {
        delete (navigator as any).locks;
      }
    });
  });

  describe('restore timing (defer saved state until grid is ready)', () => {
    function buildRestoreScenario(hpViewports, hpLayout = { numRows: 1, numCols: 1 }) {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { adapter } = createMemoryAdapter();

      const subscribe = jest.fn(() => ({ unsubscribe: jest.fn() }));
      const viewportGridService = {
        getState: () => ({
          layout: { ...hpLayout, layoutType: 'grid' },
          isHangingProtocolLayout: true,
          activeViewportId: 'vp-1',
          viewports: new Map(hpViewports),
        }),
        getLayoutOptionsFromState: () => [],
        setLayout: jest.fn().mockImplementation(async options => {
          const { numRows, numCols, findOrCreateViewport } = options;
          for (let row = 0; row < numRows; row++) {
            for (let col = 0; col < numCols; col++) {
              findOrCreateViewport(col + row * numCols, `${col}-${row}`);
            }
          }
        }),
        setActiveViewportId: jest.fn(),
        subscribe,
        EVENTS: {
          GRID_STATE_CHANGED: 'grid',
          ACTIVE_VIEWPORT_ID_CHANGED: 'active',
          VIEWPORTS_READY: 'viewportsReady',
        },
      };

      const displaySets = [
        { StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1', displaySetInstanceUID: 'ds-1' },
        { StudyInstanceUID: 'study-2', SeriesInstanceUID: 'series-2', displaySetInstanceUID: 'ds-2' },
      ];

      const servicesManager = {
        services: {
          userAuthenticationService: { getUser: () => ({ profile: { sub: 'user-1' } }) },
          displaySetService: {
            getActiveDisplaySets: () => displaySets,
            getDisplaySetByUID: uid => displaySets.find(ds => ds.displaySetInstanceUID === uid),
            getDisplaySetsForSeries: seriesUID =>
              displaySets.filter(ds => ds.SeriesInstanceUID === seriesUID),
          },
          viewportGridService,
        },
      };

      const service = new StatePersistenceService({
        servicesManager,
        configuration: { storageAdapter: adapter },
      });

      return { service, adapter, viewportGridService, subscribe };
    }

    function seedGrid(adapter, service, grid) {
      return adapter.set(service.buildKey(), {
        version: SCHEMA_VERSION,
        studyInstanceUIDs: ['study-1', 'study-2'],
        grid,
        // Non-null so restore() takes the presentations/measurements/UI branch.
        presentations: {},
      });
    }

    it('defers saved state by subscribing to VIEWPORTS_READY even when dimensions are unchanged', async () => {
      const { service, adapter, viewportGridService, subscribe } = buildRestoreScenario(
        [
          ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] }],
          ['vp-2', { viewportId: 'vp-2', positionId: '1-0', displaySetInstanceUIDs: ['ds-2'] }],
        ],
        { numRows: 1, numCols: 2 }
      );

      await seedGrid(adapter, service, {
        layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
        isHangingProtocolLayout: false,
        activeViewportId: 'vp-1',
        layoutOptions: [
          { x: 0, y: 0, width: 0.5, height: 1 },
          { x: 0.5, y: 0, width: 0.5, height: 1 },
        ],
        viewports: [
          { viewportId: 'vp-1', positionId: '0-0', seriesInstanceUIDs: ['series-1'] },
          { viewportId: 'vp-2', positionId: '1-0', seriesInstanceUIDs: ['series-2'] },
        ],
      });

      await expect(service.restore()).resolves.toBe(true);
      expect(viewportGridService.setLayout).toHaveBeenCalledTimes(1);
      // `restoreGrid`'s setLayout always resets the viewports to not-ready, so
      // saved presentations/measurements/UI must be deferred until the restored
      // grid is ready again — never applied synchronously (the earlier
      // "apply immediately" fast path lost the restored state).
      expect(subscribe).toHaveBeenCalledWith('viewportsReady', expect.any(Function));
    });

    it('defers saved state by subscribing to VIEWPORTS_READY when dimensions change', async () => {
      const { service, adapter, viewportGridService, subscribe } = buildRestoreScenario([
        ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] }],
      ]);

      await seedGrid(adapter, service, {
        layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
        isHangingProtocolLayout: false,
        activeViewportId: 'vp-1',
        layoutOptions: [
          { x: 0, y: 0, width: 0.5, height: 1 },
          { x: 0.5, y: 0, width: 0.5, height: 1 },
        ],
        viewports: [
          { viewportId: 'vp-1', positionId: '0-0', seriesInstanceUIDs: ['series-1'] },
          { viewportId: 'vp-2', positionId: '1-0', seriesInstanceUIDs: ['series-2'] },
        ],
      });

      await expect(service.restore()).resolves.toBe(true);
      expect(viewportGridService.setLayout).toHaveBeenCalledTimes(1);
      // Layout dimensions (1x1 -> 1x2) changed, so the layout hash changes and a
      // second VIEWPORTS_READY will fire once the new viewport is ready.
      expect(subscribe).toHaveBeenCalledWith('viewportsReady', expect.any(Function));
    });

    it('falls back to applying saved state after the timeout when no VIEWPORTS_READY re-fires', async () => {
      jest.useFakeTimers();
      try {
        const { service, adapter, subscribe } = buildRestoreScenario([
          ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] }],
        ]);

        await seedGrid(adapter, service, {
          layout: { numRows: 1, numCols: 1, layoutType: 'grid' },
          isHangingProtocolLayout: false,
          activeViewportId: 'vp-1',
          layoutOptions: [{ x: 0, y: 0, width: 1, height: 1 }],
          viewports: [{ viewportId: 'vp-1', positionId: '0-0', seriesInstanceUIDs: ['series-1'] }],
        });

        await service.restore();

        // Same dimensions (1x1 -> 1x1): the layout hash is unchanged, so no
        // second VIEWPORTS_READY fires. The fallback timer must apply the saved
        // state once the viewport has re-configured in place.
        const subscription = subscribe.mock.results[0].value;
        expect(subscription.unsubscribe).not.toHaveBeenCalled();

        jest.advanceTimersByTime(3000);
        expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('prefetch (parallel with HP boot)', () => {
    it('reads the record during onModeEnter so restore() reuses the in-flight read', async () => {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { adapter } = createMemoryAdapter();
      let getCalls = 0;
      const wrappedAdapter: StateStorageAdapter = {
        ...adapter,
        get: jest.fn(async key => {
          getCalls++;
          return adapter.get(key);
        }),
      };

      const { service } = createService({ storageAdapter: wrappedAdapter });
      await wrappedAdapter.set(service.buildKey(), {
        version: SCHEMA_VERSION,
        studyInstanceUIDs: ['study-1', 'study-2'],
        grid: {
          layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
          isHangingProtocolLayout: false,
          activeViewportId: 'vp-1',
          layoutOptions: [
            { x: 0, y: 0, width: 0.5, height: 1 },
            { x: 0.5, y: 0, width: 0.5, height: 1 },
          ],
          viewports: [
            { viewportId: 'vp-1', positionId: '0-0', seriesInstanceUIDs: ['series-1'] },
            { viewportId: 'vp-2', positionId: '1-0', seriesInstanceUIDs: ['series-2'] },
          ],
        },
      });

      service.onModeEnter(); // starts the prefetch read in parallel with the HP

      expect(getCalls).toBeGreaterThanOrEqual(1);
      const readsAfterEnter = getCalls;

      await expect(service.restore()).resolves.toBe(true);
      // restore() reuses the prefetched read instead of issuing a second one.
      expect(getCalls).toBe(readsAfterEnter);
    });
  });

  describe('restore loading overlay (blocks interaction)', () => {
    function buildLoadingScenario() {
      window.history.pushState({}, '', '/viewer/DICOMWeb');
      const { adapter } = createMemoryAdapter();

      let viewportsReadyCallback: (() => void) | null = null;
      const subscribe = jest.fn((event, callback) => {
        if (event === 'viewportsReady') {
          viewportsReadyCallback = callback;
        }
        return { unsubscribe: jest.fn() };
      });

      const viewportGridService = {
        getState: () => ({
          layout: { numRows: 1, numCols: 1, layoutType: 'grid' },
          isHangingProtocolLayout: true,
          activeViewportId: 'vp-1',
          viewports: new Map([
            ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] }],
          ]),
        }),
        getLayoutOptionsFromState: () => [],
        setLayout: jest.fn().mockImplementation(async options => {
          const { numRows, numCols, findOrCreateViewport } = options;
          for (let row = 0; row < numRows; row++) {
            for (let col = 0; col < numCols; col++) {
              findOrCreateViewport(col + row * numCols, `${col}-${row}`);
            }
          }
        }),
        setActiveViewportId: jest.fn(),
        subscribe,
        EVENTS: {
          GRID_STATE_CHANGED: 'grid',
          ACTIVE_VIEWPORT_ID_CHANGED: 'active',
          VIEWPORTS_READY: 'viewportsReady',
        },
      };

      const displaySets = [
        { StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1', displaySetInstanceUID: 'ds-1' },
      ];

      const servicesManager = {
        services: {
          userAuthenticationService: { getUser: () => ({ profile: { sub: 'user-1' } }) },
          displaySetService: {
            getActiveDisplaySets: () => displaySets,
            getDisplaySetByUID: uid => displaySets.find(ds => ds.displaySetInstanceUID === uid),
            getDisplaySetsForSeries: seriesUID =>
              displaySets.filter(ds => ds.SeriesInstanceUID === seriesUID),
          },
          viewportGridService,
        },
      };

      const service = new StatePersistenceService({
        servicesManager,
        configuration: { storageAdapter: adapter },
      });

      return {
        service,
        adapter,
        triggerViewportsReady: () => viewportsReadyCallback?.(),
      };
    }

    function seedRecord(adapter, service, extra = {}) {
      return adapter.set(service.buildKey(), {
        version: SCHEMA_VERSION,
        studyInstanceUIDs: ['study-1'],
        grid: {
          layout: { numRows: 1, numCols: 1, layoutType: 'grid' },
          isHangingProtocolLayout: false,
          activeViewportId: 'vp-1',
          layoutOptions: [{ x: 0, y: 0, width: 1, height: 1 }],
          viewports: [{ viewportId: 'vp-1', positionId: '0-0', seriesInstanceUIDs: ['series-1'] }],
        },
        ...extra,
      });
    }

    const overlayEl = () => document.body.querySelector('[data-testid="restore-loading-overlay"]');

    it('shows the overlay during restore and removes it once the saved state is applied', async () => {
      const { service, adapter, triggerViewportsReady } = buildLoadingScenario();
      await seedRecord(adapter, service, { presentations: {} });

      await expect(service.restore()).resolves.toBe(true);
      expect(overlayEl()).not.toBeNull();

      // applySavedState runs when the restored grid reports ready again.
      triggerViewportsReady();
      expect(overlayEl()).toBeNull();
    });

    it('shows and removes the overlay synchronously when only the grid is restored', async () => {
      const { service, adapter } = buildLoadingScenario();
      await seedRecord(adapter, service);

      await expect(service.restore()).resolves.toBe(true);
      expect(overlayEl()).toBeNull();
    });

    it('does not show the overlay when there is no saved record', async () => {
      const { service } = buildLoadingScenario();

      await expect(service.restore()).resolves.toBe(false);
      expect(overlayEl()).toBeNull();
    });

    it('shows the overlay optimistically and hides it when restore finds no record', async () => {
      const { service } = buildLoadingScenario();

      // The extension's onModeEnter shows the overlay immediately (bridge from
      // the boot loading) before it knows whether a record exists.
      service.showRestoreLoading();
      expect(overlayEl()).not.toBeNull();

      // No record → restore() must dismiss the optimistic overlay.
      await expect(service.restore()).resolves.toBe(false);
      expect(overlayEl()).toBeNull();
    });
  });
});
