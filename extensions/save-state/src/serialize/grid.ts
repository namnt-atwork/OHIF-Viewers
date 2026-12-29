/**
 * Grid serialization (Phase 1: layout + active viewport + series mapping).
 *
 * Captures the grid layout (rows/cols/type), the hanging-protocol flag, the
 * active viewport, per-viewport geometry (via `getLayoutOptionsFromState`), and
 * per-viewport display-set identity. `displaySetInstanceUID` is not stable
 * across sessions, so each viewport also records its display sets'
 * `SeriesInstanceUID`s; restore re-maps those to the current session's display
 * sets via `displaySetService.getDisplaySetsForSeries`.
 *
 * Structural types (not `@ohif/core` `Types`) keep this module decoupled and
 * unit-testable without pulling in the whole core type graph.
 */

export interface GridViewport {
  viewportId: string;
  positionId?: string;
  viewportLabel?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  displaySetInstanceUIDs?: string[];
  viewportOptions?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface GridStateLike {
  layout: { numRows: number; numCols: number; layoutType: string };
  isHangingProtocolLayout: boolean;
  activeViewportId: string | null;
  viewports: Map<string, GridViewport>;
}

export interface GridLayoutOption {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportGridServiceLike {
  getState(): GridStateLike;
  getLayoutOptionsFromState(state: GridStateLike): GridLayoutOption[];
  setLayout(options: Record<string, unknown>): Promise<void>;
  setDisplaySetsForViewports(
    viewports: Array<{ viewportId: string; displaySetInstanceUIDs: string[] }>
  ): Promise<void> | void;
  setActiveViewportId(viewportId: string): void;
}

export interface DisplaySetServiceLike {
  getDisplaySetByUID(
    displaySetInstanceUID: string
  ): { SeriesInstanceUID?: string; displaySetInstanceUID?: string } | undefined;
  getDisplaySetsForSeries(
    seriesInstanceUID: string
  ): Array<{ displaySetInstanceUID: string }>;
}

export interface SerializedViewport {
  viewportId: string;
  positionId: string | null;
  viewportLabel: string | null;
  displaySetInstanceUIDs: string[];
  seriesInstanceUIDs: string[];
}

export interface SerializedGrid {
  layout: {
    numRows: number;
    numCols: number;
    layoutType: string;
  };
  isHangingProtocolLayout: boolean;
  activeViewportId: string | null;
  layoutOptions: GridLayoutOption[];
  viewports: SerializedViewport[];
}

export function captureGrid(
  viewportGridService: ViewportGridServiceLike | undefined,
  displaySetService: DisplaySetServiceLike | undefined
): SerializedGrid | null {
  const state = viewportGridService?.getState?.();
  if (!state?.viewports?.size || !state.layout?.numRows || !state.layout?.numCols) {
    return null;
  }

  const viewports = Array.from(state.viewports.values()).map(viewport => {
    const displaySetInstanceUIDs = viewport.displaySetInstanceUIDs || [];
    const seriesInstanceUIDs = displaySetInstanceUIDs
      .map(uid => displaySetService?.getDisplaySetByUID?.(uid)?.SeriesInstanceUID)
      .filter((uid): uid is string => Boolean(uid));

    return {
      viewportId: viewport.viewportId,
      positionId: viewport.positionId ?? null,
      viewportLabel: viewport.viewportLabel ?? null,
      displaySetInstanceUIDs,
      seriesInstanceUIDs,
    };
  });

  return {
    layout: {
      numRows: state.layout.numRows,
      numCols: state.layout.numCols,
      layoutType: state.layout.layoutType,
    },
    isHangingProtocolLayout: Boolean(state.isHangingProtocolLayout),
    activeViewportId: state.activeViewportId,
    layoutOptions: viewportGridService.getLayoutOptionsFromState(state),
    viewports,
  };
}

/**
 * Restores the saved grid layout onto the viewports the hanging protocol has
 * already placed, re-mapping each viewport's series by `SeriesInstanceUID`.
 *
 * Note: this calls `viewportGridService.setLayout`, whose reducer (and thus the
 * `findOrCreateViewport` callback) runs on a later React render, not
 * synchronously within this function. Callers must not use this return value to
 * detect whether new viewports were created — decide whether to wait for the
 * next `VIEWPORTS_READY` from the layout *dimensions* instead (see
 * `StatePersistenceService.restore()`).
 */
export async function restoreGrid(
  viewportGridService: ViewportGridServiceLike | undefined,
  displaySetService: DisplaySetServiceLike | undefined,
  grid: SerializedGrid
): Promise<void> {
  if (!viewportGridService || !grid?.layout) {
    return;
  }

  // Reuse the viewports the hanging protocol has already placed, keyed by
  // positionId, so their viewportOptions survive while only the geometry changes.
  const currentState = viewportGridService.getState();
  const viewportsByPosition: Record<string, GridViewport> = {};
  for (const viewport of currentState.viewports.values()) {
    if (viewport.positionId) {
      viewportsByPosition[viewport.positionId] = {
        ...viewport,
        viewportOptions: { ...viewport.viewportOptions },
      };
    }
  }

  const savedByPosition: Record<string, SerializedViewport> = {};
  for (const savedViewport of grid.viewports ?? []) {
    if (savedViewport.positionId) {
      savedByPosition[savedViewport.positionId] = savedViewport;
    }
  }

  const reMapDisplaySets = (savedViewport?: SerializedViewport): string[] =>
    (savedViewport?.seriesInstanceUIDs ?? [])
      .map(seriesUID => displaySetService?.getDisplaySetsForSeries?.(seriesUID)?.[0])
      .filter(Boolean)
      .map(displaySet => displaySet!.displaySetInstanceUID);

  const savedActiveViewport = (grid.viewports ?? []).find(
    viewport => viewport.viewportId === grid.activeViewportId
  );
  const activePositionId = savedActiveViewport?.positionId;

  // Pre-compute the restored active viewportId. It cannot be read from
  // getState() after setLayout (React state only updates on the next render),
  // and setActiveViewportId() afterwards would also read stale state in its
  // guard — so compute it up front and pass it straight to setLayout.
  const activeExisting = activePositionId ? viewportsByPosition[activePositionId] : undefined;
  const restoredActiveViewportId = activePositionId
    ? activeExisting?.viewportId ?? `restored-${activePositionId}`
    : undefined;

  // Build the layout, the re-mapped display sets, and the active viewport in a
  // single setLayout call. Reading getState() right after setLayout is
  // unreliable: the provider's reducer state only updates on the next React
  // render. Resolve each viewport's series inside findOrCreateViewport, which
  // runs synchronously during setLayout.
  await viewportGridService.setLayout({
    numCols: grid.layout.numCols,
    numRows: grid.layout.numRows,
    layoutType: grid.layout.layoutType,
    layoutOptions: grid.layoutOptions,
    activeViewportId: restoredActiveViewportId,
    isHangingProtocolLayout: grid.isHangingProtocolLayout,
    findOrCreateViewport: (_position: number, positionId: string) => {
      const existing = viewportsByPosition[positionId];
      const viewportId = existing?.viewportId ?? `restored-${positionId}`;
      const displaySetInstanceUIDs = reMapDisplaySets(savedByPosition[positionId]);

      if (existing) {
        return {
          ...existing,
          displaySetInstanceUIDs,
          viewportOptions: { ...existing.viewportOptions, viewportId },
        };
      }
      return {
        displaySetInstanceUIDs,
        displaySetOptions: [],
        displaySetSelectors: [],
        viewportOptions: { viewportId },
      };
    },
  });
}
