import { captureUi, restoreUi, type SerializedUi, type UiServices } from '../serialize/ui';

function makeServices(overrides: Partial<UiServices> = {}): UiServices & {
  toolGroupService: ReturnType<typeof makeToolGroupService>;
  cineService: ReturnType<typeof makeCineService>;
  syncGroupService: ReturnType<typeof makeSyncGroupService>;
  hangingProtocolService: ReturnType<typeof makeHangingProtocolService>;
} {
  return {
    viewportGridService: {
      getState: () => ({
        layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
        isHangingProtocolLayout: true,
        activeViewportId: 'vp-1',
        viewports: new Map([
          ['vp-1', { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] }],
          ['vp-2', { viewportId: 'vp-2', positionId: '1-0', displaySetInstanceUIDs: ['ds-2'] }],
        ]),
      }),
    },
    toolGroupService: makeToolGroupService(),
    cineService: makeCineService(),
    syncGroupService: makeSyncGroupService(),
    hangingProtocolService: makeHangingProtocolService(),
    cornerstoneViewportService: { getRenderingEngine: () => ({ id: 'engine-1' }) },
    ...overrides,
  } as any;
}

function makeToolGroupService() {
  const setToolActive = jest.fn();
  const setToolPassive = jest.fn();
  const toolGroup = {
    hasTool: () => true,
    getActivePrimaryMouseButtonTool: () => 'WindowLevel',
    setToolPassive,
    setToolActive,
  };
  return {
    getActiveToolForViewport: (viewportId: string) => (viewportId === 'vp-1' ? 'Zoom' : 'Pan'),
    getToolGroupForViewport: () => toolGroup,
    toolGroup,
  };
}

function makeCineService() {
  return {
    getState: () => ({
      isCineEnabled: true,
      cines: {
        'vp-1': { isPlaying: true, frameRate: 30 },
        'vp-2': { isPlaying: false, frameRate: 24 },
      },
    }),
    setIsCineEnabled: jest.fn(),
    setCine: jest.fn(),
  };
}

function makeSyncGroupService() {
  const synchronizer = {
    id: 'axialSync',
    getSourceViewports: () => [{ viewportId: 'vp-1', renderingEngineId: 'engine-1' }],
    getTargetViewports: () => [
      { viewportId: 'vp-1', renderingEngineId: 'engine-1' },
      { viewportId: 'vp-2', renderingEngineId: 'engine-1' },
    ],
  };
  return {
    getSynchronizersForViewport: () => [synchronizer],
    getSynchronizerType: () => 'cameraPosition',
    addViewportToSyncGroup: jest.fn(),
  };
}

function makeHangingProtocolService() {
  return {
    getState: () => ({ protocolId: 'hp-1', stageIndex: 0, stageId: '1x1' }),
    setProtocol: jest.fn(),
  };
}

describe('ui serialization (Phase 4)', () => {
  it('captures active tool, cine, synchronizers and HP stage keyed by positionId', () => {
    expect(captureUi(makeServices())).toEqual({
      activeToolByPosition: { '0-0': 'Zoom', '1-0': 'Pan' },
      cine: {
        isCineEnabled: true,
        cines: {
          '0-0': { isPlaying: true, frameRate: 30 },
          '1-0': { isPlaying: false, frameRate: 24 },
        },
      },
      synchronizers: [
        {
          id: 'axialSync',
          type: 'cameraPosition',
          sourcePositionIds: ['0-0'],
          targetPositionIds: ['0-0', '1-0'],
        },
      ],
      hpStage: { protocolId: 'hp-1', stageIndex: 0, stageId: '1x1' },
    });
  });

  it('returns null when there is no grid', () => {
    const services = makeServices({
      viewportGridService: { getState: () => ({ viewports: new Map() }) } as any,
    });
    expect(captureUi(services)).toBeNull();
  });

  it('returns null cine when cine is disabled and no cines are set', () => {
    const services = makeServices({
      cineService: {
        getState: () => ({ isCineEnabled: false, cines: {} }),
        setIsCineEnabled: jest.fn(),
        setCine: jest.fn(),
      },
    });
    expect(captureUi(services).cine).toBeNull();
  });

  it('skips synchronizers without a resolvable type', () => {
    const services = makeServices({
      syncGroupService: {
        getSynchronizersForViewport: () => [
          { id: 'x', getSourceViewports: () => [], getTargetViewports: () => [] },
        ],
        getSynchronizerType: () => undefined,
        addViewportToSyncGroup: jest.fn(),
      },
    });
    expect(captureUi(services).synchronizers).toEqual([]);
  });

  it('restores active tool, cine, synchronizers and HP stage', () => {
    const services = makeServices();

    const saved: SerializedUi = {
      activeToolByPosition: { '0-0': 'Zoom' },
      cine: { isCineEnabled: true, cines: { '0-0': { isPlaying: true, frameRate: 30 } } },
      synchronizers: [
        {
          id: 'axialSync',
          type: 'cameraPosition',
          sourcePositionIds: ['0-0', '1-0'],
          targetPositionIds: ['0-0', '1-0'],
        },
      ],
      hpStage: { protocolId: 'hp-1', stageIndex: 2, stageId: '2x2' },
    };

    restoreUi(services, saved);

    // Active tool: deactivate the current primary tool, then activate the saved one.
    expect(services.toolGroupService.toolGroup.setToolPassive).toHaveBeenCalledWith('WindowLevel');
    expect(services.toolGroupService.toolGroup.setToolActive).toHaveBeenCalledWith('Zoom', {
      bindings: [{ mouseButton: 1 }],
    });

    // Cine: re-keyed back to the current session's viewportId.
    expect(services.cineService.setCine).toHaveBeenCalledWith({
      id: 'vp-1',
      frameRate: 30,
      isPlaying: true,
    });
    expect(services.cineService.setIsCineEnabled).toHaveBeenCalledWith(true);

    // Synchronizers: one addViewportToSyncGroup call per involved viewport.
    expect(services.syncGroupService.addViewportToSyncGroup).toHaveBeenCalledTimes(2);
    expect(services.syncGroupService.addViewportToSyncGroup).toHaveBeenCalledWith(
      'vp-1',
      'engine-1',
      { type: 'cameraPosition', id: 'axialSync', source: true, target: true }
    );
    expect(services.syncGroupService.addViewportToSyncGroup).toHaveBeenCalledWith(
      'vp-2',
      'engine-1',
      { type: 'cameraPosition', id: 'axialSync', source: true, target: true }
    );

    // HP stage: differs from the current stage, so setProtocol is called.
    expect(services.hangingProtocolService.setProtocol).toHaveBeenCalledWith('hp-1', {
      stageIndex: 2,
      stageId: '2x2',
    });
  });

  it('skips HP setProtocol when the saved stage matches the current stage', () => {
    const services = makeServices();
    restoreUi(services, {
      activeToolByPosition: {},
      cine: null,
      synchronizers: [],
      hpStage: { protocolId: 'hp-1', stageIndex: 0, stageId: '1x1' },
    });
    expect(services.hangingProtocolService.setProtocol).not.toHaveBeenCalled();
  });
});

