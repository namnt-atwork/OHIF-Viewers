/**
 * Measurement serialization (Phase 3: annotations/measurements).
 *
 * Captures `measurementService.getMeasurements()` (stripping the non-serializable
 * `source` object and functions), and restores each measurement via
 * `measurementService.addRawMeasurement(...)` — the same path DICOM-SR hydration
 * uses. The raw cornerstone annotation `data` is reconstructed from the
 * measurement's `points`/`textBox`/`cachedStats`/`label`, and the session-local
 * `referencedImageId` is re-mapped to the current session's imageId by
 * `SeriesInstanceUID` + `SOPInstanceUID`.
 *
 * Structural types keep this module decoupled and unit-testable.
 */

import type { DisplaySetServiceLike } from './grid';

const SOURCE_NAME = 'Cornerstone3DTools';
const SOURCE_VERSION = '0.1';

export interface MeasurementLike {
  uid: string;
  toolName?: string;
  referenceStudyUID?: string;
  referenceSeriesUID?: string;
  SOPInstanceUID?: string;
  frameNumber?: number;
  FrameOfReferenceUID?: string;
  metadata?: Record<string, unknown> & { referencedImageId?: string };
  points?: unknown;
  textBox?: unknown;
  data?: unknown;
  label?: unknown;
  predecessorImageId?: string;
  displayText?: unknown;
  isLocked?: boolean;
  isVisible?: boolean;
  [key: string]: unknown;
}

export type SerializedMeasurements = Array<Record<string, unknown>>;

export interface MeasurementServiceLike {
  getMeasurements(filter?: (m: MeasurementLike) => boolean): MeasurementLike[];
  getSource(name: string, version: string): unknown;
  getSourceMappings(
    name: string,
    version: string
  ): Array<{ annotationType: string; toMeasurementSchema: (data: unknown) => unknown }>;
  addRawMeasurement(
    source: unknown,
    annotationType: string,
    data: unknown,
    toMeasurementSchema: (data: unknown) => unknown,
    dataSource?: unknown
  ): string | undefined;
}

const SERIALIZED_KEYS = [
  'uid',
  'toolName',
  'referenceStudyUID',
  'referenceSeriesUID',
  'SOPInstanceUID',
  'frameNumber',
  'FrameOfReferenceUID',
  'metadata',
  'points',
  'textBox',
  'data',
  'label',
  'predecessorImageId',
  'displayText',
  'isLocked',
  'isVisible',
] as const;

function serializeMeasurement(measurement: MeasurementLike): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of SERIALIZED_KEYS) {
    if (measurement[key] !== undefined) {
      result[key] = measurement[key];
    }
  }
  return result;
}

export function captureMeasurements(
  measurementService: MeasurementServiceLike | undefined
): SerializedMeasurements | null {
  const measurements = measurementService?.getMeasurements?.() ?? [];
  if (!measurements.length) {
    return null;
  }
  return measurements.map(serializeMeasurement);
}

/** Find the current session's imageId for a given SOPInstanceUID + frame. */
function findImageId(
  displaySetService: DisplaySetServiceLike | undefined,
  referenceSeriesUID: string | undefined,
  sopInstanceUID: string | undefined,
  frameNumber: number | undefined
): string | undefined {
  if (!referenceSeriesUID || !sopInstanceUID) {
    return undefined;
  }
  const displaySet = displaySetService?.getDisplaySetsForSeries?.(referenceSeriesUID)?.[0] as
    | { imageIds?: string[] }
    | undefined;
  const imageIds = displaySet?.imageIds ?? [];
  if (!imageIds.length) {
    return undefined;
  }
  if (frameNumber && frameNumber > 1) {
    const framed = imageIds.find(
      id => id.includes(sopInstanceUID) && id.includes(`/frames/${frameNumber}`)
    );
    if (framed) {
      return framed;
    }
  }
  return imageIds.find(id => id.includes(sopInstanceUID)) ?? imageIds[(frameNumber ?? 1) - 1];
}

export function restoreMeasurements(
  measurementService: MeasurementServiceLike | undefined,
  displaySetService: DisplaySetServiceLike | undefined,
  measurements: SerializedMeasurements
): void {
  if (!measurementService?.getSource || !measurementService?.getSourceMappings) {
    return;
  }

  const source = measurementService.getSource(SOURCE_NAME, SOURCE_VERSION);
  const mappings = measurementService.getSourceMappings(SOURCE_NAME, SOURCE_VERSION) ?? [];

  for (const saved of measurements) {
    const annotationType = (saved.toolName as string) ?? '';
    const mapping = mappings.find(m => m.annotationType === annotationType);
    if (!source || !mapping) {
      continue;
    }

    const referencedImageId = findImageId(
      displaySetService,
      saved.referenceSeriesUID as string | undefined,
      saved.SOPInstanceUID as string | undefined,
      saved.frameNumber as number | undefined
    );

    const metadata = { ...(saved.metadata as Record<string, unknown>), referencedImageId };

    const data = {
      annotation: {
        annotationUID: saved.uid,
        data: {
          // `activeHandleIndex: null` is required — the cornerstone renderers
          // read it and treat `undefined` as "there is an active handle at index
          // undefined", which crashes drawHandle with `handle[0]` on undefined.
          handles: {
            points: saved.points,
            textBox: saved.textBox,
            activeHandleIndex: null,
          },
          cachedStats: saved.data,
          label: saved.label,
        },
        predecessorImageId: saved.predecessorImageId,
        metadata,
      },
      uid: saved.uid,
    };

    measurementService.addRawMeasurement(source, annotationType, data, mapping.toMeasurementSchema, {});
  }
}
