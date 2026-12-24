import {
  capturePresentations,
  restorePresentations,
} from '../serialize/presentations';

function makeViewportGridService() {
  return {
    getState: () => ({
      viewports: new Map([
        [
          'vp-1',
          { viewportId: 'vp-1', positionId: '0-0', displaySetInstanceUIDs: ['ds-1'] },
        ],
        [
          'vp-2',
          { viewportId: 'vp-2', positionId: '1-0', displaySetInstanceUIDs: ['ds-2'] },
        ],
      ]),
    }),
  };
}

describe('presentations serialization (Phase 2)', () => {
  it('captures presentations keyed by positionId and re-keys LUT by SeriesInstanceUID', () => {
    const viewportGridService = makeViewportGridService();
    const cornerstoneViewportService = {
      getPresentations: viewportId =>
        viewportId === 'vp-1'
          ? {
              positionPresentation: { viewportType: 'stack', viewReference: { SeriesInstanceUID: 'series-1' } },
              lutPresentation: {
                viewportType: 'stack',
                properties: { 'ds-1': { windowWidth: 400, windowCenter: 40 } },
              },
            }
          : {
              lutPresentation: {
                viewportType: 'stack',
                properties: { 'ds-2': { windowWidth: 2000, windowCenter: 500 } },
              },
            },
    };
    const displaySetService = {
      getDisplaySetByUID: uid =>
        uid === 'ds-1' ? { SeriesInstanceUID: 'series-1' } : { SeriesInstanceUID: 'series-2' },
    };

    expect(capturePresentations(viewportGridService, cornerstoneViewportService, displaySetService)).toEqual({
      '0-0': {
        positionPresentation: { viewportType: 'stack', viewReference: { SeriesInstanceUID: 'series-1' } },
        lutPresentation: {
          viewportType: 'stack',
          properties: { 'series-1': { windowWidth: 400, windowCenter: 40 } },
        },
      },
      '1-0': {
        lutPresentation: {
          viewportType: 'stack',
          properties: { 'series-2': { windowWidth: 2000, windowCenter: 500 } },
        },
      },
    });
  });

  it('returns null when there is no grid or no presentations', () => {
    expect(
      capturePresentations(
        { getState: () => ({ viewports: new Map() }) },
        { getPresentations: () => ({}) },
        undefined
      )
    ).toBeNull();

    expect(
      capturePresentations(makeViewportGridService(), undefined, undefined)
    ).toBeNull();
  });

  it('restores presentations re-keyed to the current session display sets', () => {
    const viewportGridService = makeViewportGridService();
    const setPresentations = jest.fn();
    const render = jest.fn();
    const cornerstoneViewportService = {
      setPresentations,
      getRenderingEngine: () => ({ render }),
    };
    const displaySetService = {
      getDisplaySetsForSeries: seriesUID =>
        seriesUID === 'series-1'
          ? [{ displaySetInstanceUID: 'ds-new-1' }]
          : [{ displaySetInstanceUID: 'ds-new-2' }],
    };

    restorePresentations(viewportGridService, cornerstoneViewportService, displaySetService, {
      '0-0': {
        positionPresentation: { viewportType: 'stack' },
        lutPresentation: {
          viewportType: 'stack',
          properties: { 'series-1': { windowWidth: 400, windowCenter: 40 } },
        },
      },
    });

    expect(setPresentations).toHaveBeenCalledWith('vp-1', {
      positionPresentation: { viewportType: 'stack' },
      lutPresentation: {
        viewportType: 'stack',
        properties: { 'ds-new-1': { windowWidth: 400, windowCenter: 40 } },
      },
    });
    expect(render).toHaveBeenCalled();
  });
});
