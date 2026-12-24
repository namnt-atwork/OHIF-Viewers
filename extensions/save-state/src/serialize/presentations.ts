/**
 * Per-viewport presentation serialization (Phase 2: camera + VOI).
 *
 * Captures `cornerstoneViewportService.getPresentations(viewportId)` for each
 * viewport, keyed by `positionId` (stable across sessions, like the grid).
 *
 * The LUT presentation's `properties` are keyed by `displaySetInstanceUID`,
 * which is NOT stable across sessions. At capture they are re-keyed to
 * `SeriesInstanceUID`, and at restore re-keyed back to the current session's
 * display sets (via `displaySetService.getDisplaySetsForSeries`).
 *
 * Structural types (not `@ohif/extension-cornerstone` types) keep this module
 * decoupled and unit-testable without pulling in the whole cornerstone graph.
 */

import type { DisplaySetServiceLike, ViewportGridServiceLike } from './grid';

export interface PositionPresentationLike {
  viewportType?: string;
  viewReference?: unknown;
  viewPresentation?: unknown;
  initialImageIndex?: number;
  viewportId?: string;
  [key: string]: unknown;
}

export interface LutPresentationLike {
  viewportType?: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ViewportPresentations {
  positionPresentation?: PositionPresentationLike;
  lutPresentation?: LutPresentationLike;
}

/** Per-viewport presentations, keyed by `positionId`. */
export type SerializedPresentations = Record<string, ViewportPresentations>;

export interface CornerstoneViewportServiceLike {
  getPresentations(viewportId: string): ViewportPresentations | undefined;
  setPresentations(viewportId: string, presentations: ViewportPresentations): void;
  getRenderingEngine?(): { render?: () => void } | undefined;
}

export function capturePresentations(
  viewportGridService: ViewportGridServiceLike | undefined,
  cornerstoneViewportService: CornerstoneViewportServiceLike | undefined,
  displaySetService: DisplaySetServiceLike | undefined
): SerializedPresentations | null {
  const state = viewportGridService?.getState?.();
  if (!state?.viewports?.size || !cornerstoneViewportService?.getPresentations) {
    return null;
  }

  const result: SerializedPresentations = {};
  for (const viewport of state.viewports.values()) {
    if (!viewport.positionId) {
      continue;
    }

    const presentations = cornerstoneViewportService.getPresentations(viewport.viewportId);
    if (!presentations) {
      continue;
    }

    const serialized: ViewportPresentations = {};
    if (presentations.positionPresentation) {
      serialized.positionPresentation = presentations.positionPresentation;
    }

    if (presentations.lutPresentation) {
      // Re-key properties from displaySetInstanceUID -> SeriesInstanceUID so the
      // saved record does not depend on session-local display set UIDs.
      const properties: Record<string, unknown> = {};
      for (const [displaySetUID, props] of Object.entries(
        presentations.lutPresentation.properties ?? {}
      )) {
        const seriesUID = displaySetService?.getDisplaySetByUID?.(displaySetUID)?.SeriesInstanceUID;
        if (seriesUID) {
          properties[seriesUID] = props;
        }
      }
      serialized.lutPresentation = { ...presentations.lutPresentation, properties };
    }

    if (Object.keys(serialized).length) {
      result[viewport.positionId] = serialized;
    }
  }

  return Object.keys(result).length ? result : null;
}

export function restorePresentations(
  viewportGridService: ViewportGridServiceLike | undefined,
  cornerstoneViewportService: CornerstoneViewportServiceLike | undefined,
  displaySetService: DisplaySetServiceLike | undefined,
  presentations: SerializedPresentations
): void {
  if (!cornerstoneViewportService?.setPresentations) {
    return;
  }

  const state = viewportGridService?.getState?.();
  const viewportIdByPosition: Record<string, string> = {};
  for (const viewport of state?.viewports?.values() ?? []) {
    if (viewport.positionId) {
      viewportIdByPosition[viewport.positionId] = viewport.viewportId;
    }
  }

  for (const [positionId, saved] of Object.entries(presentations)) {
    const viewportId = viewportIdByPosition[positionId];
    if (!viewportId) {
      continue;
    }

    const lutPresentation = saved.lutPresentation;
    if (lutPresentation?.properties) {
      // Re-key properties from SeriesInstanceUID -> this session's display sets.
      const properties: Record<string, unknown> = {};
      for (const [seriesUID, props] of Object.entries(lutPresentation.properties)) {
        const displaySet = displaySetService?.getDisplaySetsForSeries?.(seriesUID)?.[0];
        if (displaySet) {
          properties[displaySet.displaySetInstanceUID] = props;
        }
      }
      lutPresentation.properties = properties;
    }

    cornerstoneViewportService.setPresentations(viewportId, {
      positionPresentation: saved.positionPresentation,
      lutPresentation,
    });
  }

  // Re-render so the applied camera/VOI is reflected immediately. The backend
  // setters (setViewReference/setProperties/setViewState/setDisplaySetPresentation)
  // update the viewport's internal state but do not always schedule a render, so
  // without this the user sees the stale (default) presentation until the next
  // interaction triggers one.
  cornerstoneViewportService.getRenderingEngine?.()?.render?.();
}
