import StatePersistenceService, { SCHEMA_VERSION } from '../services/StatePersistenceService';
import type { StateStorageAdapter } from '../services/storage/StateStorageAdapter';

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
  { StudyInstanceUID: 'study-2', SeriesInstanceUID: 'series-2' },
  { StudyInstanceUID: 'study-1', SeriesInstanceUID: 'series-1' },
];

function createService({
  displaySets = DEFAULT_DISPLAY_SETS,
  user = { profile: { sub: 'user-1', preferred_username: 'jdoe' } },
} = {}) {
  const { adapter, store } = createMemoryAdapter();

  const viewportGridService = {
    getState: () => ({
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: true,
      activeViewportId: 'vp-1',
      viewports: new Map([
        ['vp-1', { viewportId: 'vp-1', positionId: '0-0', x: 0, y: 0, width: 0.5, height: 1 }],
        ['vp-2', { viewportId: 'vp-2', positionId: '1-0', x: 0.5, y: 0, width: 0.5, height: 1 }],
      ]),
    }),
    getLayoutOptionsFromState: state =>
      Array.from(state.viewports.values()).map(v => ({
        x: v.x,
        y: v.y,
        width: v.width,
        height: v.height,
      })),
    setLayout: jest.fn().mockResolvedValue(undefined),
  };

  const servicesManager = {
    services: {
      userAuthenticationService: { getUser: () => user },
      displaySetService: { getActiveDisplaySets: () => displaySets },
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
});
