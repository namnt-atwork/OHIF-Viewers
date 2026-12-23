/**
 * Grid serialization (Phase 0 spike scope).
 *
 * Captures the grid layout (rows/cols/type), hanging-protocol flag, active
 * viewport, and per-viewport geometry so `setLayout` can rebuild `layoutOptions`
 * on restore. Display-set re-mapping by SeriesInstanceUID is Phase 1 — the spike
 * only re-applies geometry and preserves whatever the hanging protocol has
 * already placed in the viewports.
 *
 * Structural types (not `@ohif/core` `Types`) keep this module decoupled and
 * unit-testable without pulling in the whole core type graph.
 */

export interface GridViewport {
  viewportId: string;
  positionId?: string;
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
}

export function captureGrid(
  viewportGridService: ViewportGridServiceLike | undefined
): SerializedGrid | null {
  const state = viewportGridService?.getState?.();
  if (!state?.viewports?.size || !state.layout?.numRows || !state.layout?.numCols) {
    return null;
  }

  return {
    layout: {
      numRows: state.layout.numRows,
      numCols: state.layout.numCols,
      layoutType: state.layout.layoutType,
    },
    isHangingProtocolLayout: Boolean(state.isHangingProtocolLayout),
    activeViewportId: state.activeViewportId,
    layoutOptions: viewportGridService.getLayoutOptionsFromState(state),
  };
}

export async function restoreGrid(
  viewportGridService: ViewportGridServiceLike | undefined,
  grid: SerializedGrid
): Promise<void> {
  if (!viewportGridService || !grid?.layout) {
    return;
  }

  // Reuse the viewports the hanging protocol has already placed, keyed by
  // positionId, so display sets survive while only the geometry changes.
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

  await viewportGridService.setLayout({
    numCols: grid.layout.numCols,
    numRows: grid.layout.numRows,
    layoutType: grid.layout.layoutType,
    layoutOptions: grid.layoutOptions,
    activeViewportId: grid.activeViewportId ?? undefined,
    isHangingProtocolLayout: grid.isHangingProtocolLayout,
    findOrCreateViewport: (_position: number, positionId: string) =>
      viewportsByPosition[positionId] ?? {},
  });
}
