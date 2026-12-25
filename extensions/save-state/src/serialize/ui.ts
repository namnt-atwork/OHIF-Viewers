/**
 * UI & ancillary state serialization (Phase 4: active tool, cine, synchronizers,
 * hanging-protocol stage).
 *
 * Unlike the grid, presentations and measurements, UI state is read from several
 * services and must be restored AFTER the grid restore has re-created the
 * viewports (active tools, cine and synchronizers are all keyed by viewport).
 * It is also captured continuously (debounced) because cine and synchronizers
 * are cleared by cornerstone's extension `onModeExit` and are unreliable there.
 *
 * Everything is keyed by `positionId` (stable across sessions) and re-mapped to
 * the current session's `viewportId` at restore, mirroring presentations.ts.
 *
 * Structural types (not `@ohif/core` / `@ohif/extension-cornerstone` types) keep
 * this module decoupled and unit-testable without pulling in the cornerstone
 * extension graph.
 */

import type { ViewportGridServiceLike } from './grid';

/** Cornerstone `Enums.MouseBindings.Primary` (left mouse button). */
const PRIMARY_MOUSE_BUTTON = 1;

// --- structural types ---

export interface ToolGroupLike {
  hasTool?(toolName: string): boolean;
  getActivePrimaryMouseButtonTool?(): string | undefined;
  setToolPassive?(toolName: string): void;
  setToolActive(toolName: string, options?: { bindings?: unknown[] }): void;
}

export interface ToolGroupServiceLike {
  getActiveToolForViewport(viewportId: string): string | undefined;
  getToolGroupForViewport(viewportId: string): ToolGroupLike | undefined;
}

export interface CineEntry {
  isPlaying?: boolean;
  frameRate?: number;
}

export interface CineStateLike {
  isCineEnabled?: boolean;
  cines?: Record<string, CineEntry>;
}

export interface CineServiceLike {
  getState(): CineStateLike | undefined;
  setIsCineEnabled(enabled: boolean): void;
  setCine(payload: { id: string; frameRate?: number; isPlaying?: boolean }): void;
}

export interface ViewportRef {
  viewportId: string;
  renderingEngineId?: string;
}

export interface SynchronizerLike {
  id: string;
  getSourceViewports(): ViewportRef[];
  getTargetViewports(): ViewportRef[];
}

export interface SyncGroup {
  type: string;
  id?: string;
  source?: boolean;
  target?: boolean;
  options?: Record<string, unknown>;
}

export interface SyncGroupServiceLike {
  getSynchronizersForViewport(viewportId: string): SynchronizerLike[];
  getSynchronizerType(synchronizer: SynchronizerLike): string | undefined;
  addViewportToSyncGroup(
    viewportId: string,
    renderingEngineId: string,
    syncGroups: SyncGroup | SyncGroup[] | string | string[]
  ): void;
}

export interface HpStageState {
  protocolId: string;
  stageIndex: number;
  stageId: string;
}

export interface HangingProtocolServiceLike {
  getState(): HpStageState | undefined;
  setProtocol(protocolId: string, options: { stageIndex?: number; stageId?: string }): void;
}

export interface CornerstoneViewportServiceLike {
  getRenderingEngine?(): { id: string } | undefined;
}

// --- serialized shape ---

export interface SerializedCine {
  isCineEnabled: boolean;
  /** Cine entries keyed by `positionId` (stable across sessions). */
  cines: Record<string, CineEntry>;
}

export interface SerializedSynchronizer {
  id: string;
  type: string;
  sourcePositionIds: string[];
  targetPositionIds: string[];
}

export interface SerializedUi {
  /** Active primary tool name per viewport, keyed by `positionId`. */
  activeToolByPosition: Record<string, string>;
  cine: SerializedCine | null;
  synchronizers: SerializedSynchronizer[];
  hpStage: HpStageState | null;
}

export interface UiServices {
  viewportGridService?: ViewportGridServiceLike;
  toolGroupService?: ToolGroupServiceLike;
  cineService?: CineServiceLike;
  syncGroupService?: SyncGroupServiceLike;
  hangingProtocolService?: HangingProtocolServiceLike;
  cornerstoneViewportService?: CornerstoneViewportServiceLike;
}

// --- helpers ---

function buildPositionMaps(viewportGridService: ViewportGridServiceLike | undefined): {
  positionIdByViewportId: Record<string, string>;
  viewportIdByPositionId: Record<string, string>;
} {
  const positionIdByViewportId: Record<string, string> = {};
  const viewportIdByPositionId: Record<string, string> = {};
  for (const viewport of viewportGridService?.getState?.()?.viewports?.values() ?? []) {
    if (viewport.positionId) {
      positionIdByViewportId[viewport.viewportId] = viewport.positionId;
      viewportIdByPositionId[viewport.positionId] = viewport.viewportId;
    }
  }
  return { positionIdByViewportId, viewportIdByPositionId };
}

// --- capture ---

export function captureUi(services: UiServices): SerializedUi | null {
  const {
    viewportGridService,
    toolGroupService,
    cineService,
    syncGroupService,
    hangingProtocolService,
  } = services;

  const { positionIdByViewportId } = buildPositionMaps(viewportGridService);
  const viewportIds = Object.keys(positionIdByViewportId);
  if (!viewportIds.length) {
    return null;
  }

  const activeToolByPosition: Record<string, string> = {};
  for (const viewportId of viewportIds) {
    const toolName = toolGroupService?.getActiveToolForViewport?.(viewportId);
    if (toolName) {
      activeToolByPosition[positionIdByViewportId[viewportId]] = toolName;
    }
  }

  const cine = captureCine(cineService, positionIdByViewportId);
  const synchronizers = captureSynchronizers(syncGroupService, positionIdByViewportId);
  const hpStage = hangingProtocolService?.getState?.() ?? null;

  if (!Object.keys(activeToolByPosition).length && !cine && !synchronizers.length && !hpStage) {
    return null;
  }

  return { activeToolByPosition, cine, synchronizers, hpStage };
}

function captureCine(
  cineService: CineServiceLike | undefined,
  positionIdByViewportId: Record<string, string>
): SerializedCine | null {
  const state = cineService?.getState?.();
  if (!state) {
    return null;
  }

  const cines: Record<string, CineEntry> = {};
  for (const [viewportId, entry] of Object.entries(state.cines ?? {})) {
    const positionId = positionIdByViewportId[viewportId];
    if (!positionId) {
      continue;
    }
    cines[positionId] = { isPlaying: entry.isPlaying, frameRate: entry.frameRate };
  }

  if (!state.isCineEnabled && Object.keys(cines).length === 0) {
    return null;
  }

  return { isCineEnabled: Boolean(state.isCineEnabled), cines };
}

function captureSynchronizers(
  syncGroupService: SyncGroupServiceLike | undefined,
  positionIdByViewportId: Record<string, string>
): SerializedSynchronizer[] {
  if (!syncGroupService?.getSynchronizersForViewport || !syncGroupService?.getSynchronizerType) {
    return [];
  }

  const result: SerializedSynchronizer[] = [];
  const seen = new Set<string>();

  for (const viewportId of Object.keys(positionIdByViewportId)) {
    for (const synchronizer of syncGroupService.getSynchronizersForViewport(viewportId) ?? []) {
      if (!synchronizer?.id || seen.has(synchronizer.id)) {
        continue;
      }

      // A synchronizer cannot be recreated without its type; skip unknown ones
      // (e.g. created outside syncGroupService, so never tracked by type).
      const type = syncGroupService.getSynchronizerType(synchronizer);
      if (!type) {
        continue;
      }

      seen.add(synchronizer.id);
      result.push({
        id: synchronizer.id,
        type,
        sourcePositionIds: (synchronizer.getSourceViewports?.() ?? [])
          .map(viewport => positionIdByViewportId[viewport.viewportId])
          .filter(Boolean),
        targetPositionIds: (synchronizer.getTargetViewports?.() ?? [])
          .map(viewport => positionIdByViewportId[viewport.viewportId])
          .filter(Boolean),
      });
    }
  }

  return result;
}

// --- restore ---

export function restoreUi(services: UiServices, saved: SerializedUi): void {
  if (!saved) {
    return;
  }

  const {
    viewportGridService,
    toolGroupService,
    cineService,
    syncGroupService,
    hangingProtocolService,
    cornerstoneViewportService,
  } = services;

  const { viewportIdByPositionId } = buildPositionMaps(viewportGridService);

  restoreActiveTools(toolGroupService, viewportIdByPositionId, saved.activeToolByPosition);
  restoreCine(cineService, viewportIdByPositionId, saved.cine);
  restoreSynchronizers(
    syncGroupService,
    cornerstoneViewportService,
    viewportIdByPositionId,
    saved.synchronizers
  );
  restoreHpStage(hangingProtocolService, saved.hpStage);
}

function restoreActiveTools(
  toolGroupService: ToolGroupServiceLike | undefined,
  viewportIdByPositionId: Record<string, string>,
  activeToolByPosition: Record<string, string> | undefined
): void {
  if (!toolGroupService?.getToolGroupForViewport || !activeToolByPosition) {
    return;
  }

  for (const [positionId, toolName] of Object.entries(activeToolByPosition)) {
    const viewportId = viewportIdByPositionId[positionId];
    if (!viewportId) {
      continue;
    }

    const toolGroup = toolGroupService.getToolGroupForViewport(viewportId);
    if (!toolGroup?.setToolActive) {
      continue;
    }
    if (toolGroup.hasTool && !toolGroup.hasTool(toolName)) {
      continue;
    }

    // Deactivate the current primary tool so the restored tool is the only one
    // bound to the primary mouse button (mirrors the setToolActive command).
    const current = toolGroup.getActivePrimaryMouseButtonTool?.();
    if (current && current !== toolName) {
      toolGroup.setToolPassive?.(current);
    }

    toolGroup.setToolActive(toolName, { bindings: [{ mouseButton: PRIMARY_MOUSE_BUTTON }] });
  }
}

function restoreCine(
  cineService: CineServiceLike | undefined,
  viewportIdByPositionId: Record<string, string>,
  cine: SerializedCine | null | undefined
): void {
  if (!cineService?.setCine || !cine) {
    return;
  }

  for (const [positionId, entry] of Object.entries(cine.cines ?? {})) {
    const viewportId = viewportIdByPositionId[positionId];
    if (!viewportId) {
      continue;
    }
    cineService.setCine({ id: viewportId, frameRate: entry.frameRate, isPlaying: entry.isPlaying });
  }

  if (cineService.setIsCineEnabled) {
    cineService.setIsCineEnabled(Boolean(cine.isCineEnabled));
  }
}

function restoreSynchronizers(
  syncGroupService: SyncGroupServiceLike | undefined,
  cornerstoneViewportService: CornerstoneViewportServiceLike | undefined,
  viewportIdByPositionId: Record<string, string>,
  synchronizers: SerializedSynchronizer[] | undefined
): void {
  if (!syncGroupService?.addViewportToSyncGroup || !synchronizers?.length) {
    return;
  }

  const renderingEngineId = cornerstoneViewportService?.getRenderingEngine?.()?.id;
  if (!renderingEngineId) {
    return;
  }

  for (const synchronizer of synchronizers) {
    const sourceIds = synchronizer.sourcePositionIds ?? [];
    const targetIds = synchronizer.targetPositionIds ?? [];
    const involved = new Set<string>([...sourceIds, ...targetIds]);

    for (const positionId of involved) {
      const viewportId = viewportIdByPositionId[positionId];
      if (!viewportId) {
        continue;
      }

      syncGroupService.addViewportToSyncGroup(viewportId, renderingEngineId, {
        type: synchronizer.type,
        id: synchronizer.id,
        source: sourceIds.includes(positionId),
        target: targetIds.includes(positionId),
      });
    }
  }
}

function restoreHpStage(
  hangingProtocolService: HangingProtocolServiceLike | undefined,
  hpStage: HpStageState | null | undefined
): void {
  if (!hangingProtocolService?.setProtocol || !hpStage?.protocolId) {
    return;
  }

  const current = hangingProtocolService.getState?.();
  if (!current) {
    return;
  }

  // Only navigate when the stage actually differs — re-running setProtocol
  // re-lays the grid and would otherwise clobber a just-restored custom layout.
  const sameStage =
    current.protocolId === hpStage.protocolId && current.stageIndex === hpStage.stageIndex;
  if (sameStage) {
    return;
  }

  hangingProtocolService.setProtocol(hpStage.protocolId, {
    stageIndex: hpStage.stageIndex,
    stageId: hpStage.stageId,
  });
}
