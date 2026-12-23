import { captureGrid, restoreGrid } from '../serialize/grid';

describe('grid serialization (Phase 0 spike)', () => {
  it('captures layout + geometry from viewport grid state', () => {
    const state = {
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'vp-2',
      viewports: new Map([
        [
          'vp-1',
          { viewportId: 'vp-1', positionId: '0-0', x: 0, y: 0, width: 0.5, height: 1 },
        ],
        [
          'vp-2',
          { viewportId: 'vp-2', positionId: '1-0', x: 0.5, y: 0, width: 0.5, height: 1 },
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

    expect(captureGrid(service)).toEqual({
      layout: { numRows: 1, numCols: 2, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'vp-2',
      layoutOptions: [
        { x: 0, y: 0, width: 0.5, height: 1 },
        { x: 0.5, y: 0, width: 0.5, height: 1 },
      ],
    });
  });

  it('returns null when there is no grid', () => {
    const service = {
      getState: () => ({ viewports: new Map(), layout: { numRows: 0, numCols: 0 } }),
    };
    expect(captureGrid(service)).toBeNull();
  });

  it('restores layout via setLayout and reuses viewports by positionId', async () => {
    const setLayout = jest.fn().mockResolvedValue(undefined);
    const service = {
      getState: () => ({
        viewports: new Map([
          [
            'vp-1',
            {
              viewportId: 'vp-1',
              positionId: '0-0',
              displaySetInstanceUIDs: ['ds-1'],
              viewportOptions: {},
            },
          ],
        ]),
      }),
      setLayout,
    };

    await restoreGrid(service, {
      layout: { numRows: 1, numCols: 1, layoutType: 'grid' },
      isHangingProtocolLayout: false,
      activeViewportId: 'vp-1',
      layoutOptions: [{ x: 0, y: 0, width: 1, height: 1 }],
    });

    expect(setLayout).toHaveBeenCalledTimes(1);
    const arg = setLayout.mock.calls[0][0];
    expect(arg.numRows).toBe(1);
    expect(arg.numCols).toBe(1);
    expect(arg.activeViewportId).toBe('vp-1');

    // findOrCreateViewport reuses the existing viewport for its positionId,
    // and returns {} for unknown positions (so display sets are not lost).
    expect(arg.findOrCreateViewport(0, '0-0')).toMatchObject({ viewportId: 'vp-1' });
    expect(arg.findOrCreateViewport(0, 'missing')).toEqual({});
  });
});
