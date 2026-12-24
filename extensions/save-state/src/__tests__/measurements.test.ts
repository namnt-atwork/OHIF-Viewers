import {
  captureMeasurements,
  restoreMeasurements,
} from '../serialize/measurements';

describe('measurement serialization (Phase 3)', () => {
  it('captures measurements, stripping source and functions', () => {
    const measurement = {
      uid: 'm-1',
      toolName: 'Length',
      referenceStudyUID: 'study-1',
      referenceSeriesUID: 'series-1',
      SOPInstanceUID: 'sop-1',
      frameNumber: 1,
      metadata: { toolName: 'Length', referencedImageId: 'wadors:.../sop-1' },
      points: [{ x: 0, y: 0 }],
      textBox: {},
      data: { cached: true },
      label: 'L',
      getReport: () => ({}),
      source: { uid: 's', annotationToMeasurement: () => {} },
    };

    expect(captureMeasurements({ getMeasurements: () => [measurement] })).toEqual([
      {
        uid: 'm-1',
        toolName: 'Length',
        referenceStudyUID: 'study-1',
        referenceSeriesUID: 'series-1',
        SOPInstanceUID: 'sop-1',
        frameNumber: 1,
        metadata: { toolName: 'Length', referencedImageId: 'wadors:.../sop-1' },
        points: [{ x: 0, y: 0 }],
        textBox: {},
        data: { cached: true },
        label: 'L',
      },
    ]);
  });

  it('returns null when there are no measurements', () => {
    expect(captureMeasurements({ getMeasurements: () => [] })).toBeNull();
    expect(captureMeasurements(undefined)).toBeNull();
  });

  it('restores measurements via addRawMeasurement with a re-mapped imageId', () => {
    const addRawMeasurement = jest.fn();
    const toMeasurementSchema = (data: unknown) => data;
    const source = { name: 'Cornerstone3DTools', version: '0.1' };
    const measurementService = {
      getSource: () => source,
      getSourceMappings: () => [{ annotationType: 'Length', toMeasurementSchema }],
      addRawMeasurement,
    };
    const displaySetService = {
      getDisplaySetsForSeries: () => [
        { displaySetInstanceUID: 'ds-1', imageIds: ['wadors:.../sop-1', 'wadors:.../sop-2'] },
      ],
    };

    restoreMeasurements(measurementService, displaySetService, [
      {
        uid: 'm-1',
        toolName: 'Length',
        referenceSeriesUID: 'series-1',
        SOPInstanceUID: 'sop-1',
        frameNumber: 1,
        metadata: { toolName: 'Length', referencedImageId: 'old-id' },
        points: [{ x: 0, y: 0 }],
        textBox: {},
        data: { cached: true },
        label: 'L',
      },
    ]);

    expect(addRawMeasurement).toHaveBeenCalledTimes(1);
    const [src, annotationType, data, schema] = addRawMeasurement.mock.calls[0];
    expect(src).toBe(source);
    expect(annotationType).toBe('Length');
    expect(schema).toBe(toMeasurementSchema);
    expect(data.annotation.annotationUID).toBe('m-1');
    // referencedImageId re-mapped to the new session's imageId.
    expect(data.annotation.metadata.referencedImageId).toBe('wadors:.../sop-1');
    expect(data.annotation.data.handles.points).toEqual([{ x: 0, y: 0 }]);
    // activeHandleIndex must be null so the renderer does not try to draw a
    // non-existent active handle.
    expect(data.annotation.data.handles.activeHandleIndex).toBeNull();
  });
});
