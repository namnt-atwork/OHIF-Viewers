import { captureGrid, restoreGrid } from '../serialize/grid';

describe('grid serialization (Phase 1)', () => {
  it('captures layout, geometry, active viewport and per-viewport series', () => {
    const state = {
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'vp-2',
      viewports: new Map([
        [
          'vp-1',
          {
            viewportId: 'vp-1',
            positionId: '0-0',
            viewportLabel: 'CT',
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
            viewportLabel: 'MR',
            displaySetInstanceUIDs: ['ds-2'],
            x: 0.5,
            y: 0,
            width: 0.5,
            height: 1,
          },
        ],
      ]),
    };

    const service = {
      getState: () => state,
      getLayoutOptionsFromState: () => [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ],
    };
    const displaySetService = {
      getDisplaySetByUID: uid =>
        uid === 'ds-1' ? { SeriesInstanceUID: 'series-1' } : { SeriesInstanceUID: 'series-2' },
    };

    expect(captureGrid(service, displaySetService)).toEqual({
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'vp-2',
      layoutOptions: [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ],
      viewports: [
        {
          viewportId: 'vp-1',
          positionId: '0-0',
          viewportLabel: 'CT',
          displaySetInstanceUIDs: ['ds-1'],
          seriesInstanceUIDs: ['series-1'],
        },
        {
          viewportId: 'vp-2',
          positionId: '1-0',
          viewportLabel: 'MR',
          displaySetInstanceUIDs: ['ds-2'],
          seriesInstanceUIDs: ['series-2'],
        },
      ],
    });
  });

  it('returns null when there is no grid', () => {
    const service = {
      getState: () => ({ viewports: new Map(), layout: { numRows: 0, numCols: 0 } }),
    };
    expect(captureGrid(service, undefined)).toBeNull();
  });

  it('restores layout, re-maps series by SeriesInstanceUID, and restores the active viewport', async () => {
    const setLayout = jest.fn().mockImplementation(async options => {
      // Simulate the SET_LAYOUT reducer invoking findOrCreateViewport per pane.
      const { numRows, numCols, findOrCreateViewport } = options;
      for (let row = 0; row < numRows; row++) {
        for (let col = 0; col < numCols; col++) {
          findOrCreateViewport(col + row * numCols, `${col}-${row}`);
        }
      }
    });
    const setActiveViewportId = jest.fn();

    const service = {
      // The HP has already built a 1x1 grid with one viewport (session-local id).
      getState: jest.fn().mockReturnValue({
        viewports: new Map([
          [
            'hp-1',
            {
              viewportId: 'hp-1',
              positionId: '0-0',
              displaySetInstanceUIDs: ['ds-old'],
              viewportOptions: { viewportId: 'hp-1' },
            },
          ],
        ]),
      }),
      setLayout,
      setActiveViewportId,
    };

    const displaySetService = {
      getDisplaySetsForSeries: seriesUID =>
        seriesUID === 'series-1'
          ? [{ displaySetInstanceUID: 'ds-new-1' }]
          : [{ displaySetInstanceUID: 'ds-new-2' }],
    };

    await restoreGrid(service, displaySetService, {
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'saved-vp-2',
      layoutOptions: [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ],
      viewports: [
        {
          viewportId: 'saved-vp-1',
          positionId: '0-0',
          viewportLabel: 'CT',
          displaySetInstanceUIDs: ['ds-old-1'],
          seriesInstanceUIDs: ['series-1'],
        },
        {
          viewportId: 'saved-vp-2',
          positionId: '1-0',
          viewportLabel: 'MR',
          displaySetInstanceUIDs: ['ds-old-2'],
          seriesInstanceUIDs: ['series-2'],
        },
      ],
    });

    expect(setLayout).toHaveBeenCalledTimes(1);
    const layoutArg = setLayout.mock.calls[0][0];

    // Position 0-0 reuses the HP viewport and re-maps its series.
    const vp0 = layoutArg.findOrCreateViewport(0, '0-0');
    expect(vp0.displaySetInstanceUIDs).toEqual(['ds-new-1']);
    expect(vp0.viewportOptions.viewportId).toBe('hp-1');

    // Position 1-0 is brand-new: gets the re-mapped series and a deterministic id.
    const vp1 = layoutArg.findOrCreateViewport(1, '1-0');
    expect(vp1.displaySetInstanceUIDs).toEqual(['ds-new-2']);
    expect(vp1.viewportOptions.viewportId).toBe('restored-1-0');

    // Active viewport passed straight to setLayout (saved-vp-2 -> positionId 1-0 -> restored-1-0).
    expect(layoutArg.activeViewportId).toBe('restored-1-0');
  });
});

