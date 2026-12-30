# POC: Save & Restore Viewer State (extension-save-state)

> End goal: restore the **full last user state** — layout, tools, measurements, presentations, side panels, floating windows, segmentations, etc.

## 1. Overview

| Item | Status |
|---|---|
| Extension | `@ohif/extension-save-state` (registers `StatePersistenceService` via `preRegistration`) |
| Storage | IndexedDB — key `1:{scope}:{modeId}:{studyUIDs}` |
| Save mechanism | Continuous (300ms debounce) on grid / measurement / tool / cine / camera-VOI events + flush on `pagehide` / `onModeExit` |
| Restore mechanism | `onModeEnter` → `VIEWPORTS_READY` → `restoreGrid` → wait for viewports ready → apply deferred state |
| Interaction blocking | Overlay (imperative `createRoot`, full-width below the 52px toolbar, visually continuous with boot loading) |
| Schema | `SCHEMA_VERSION = 1` — fail-open, discard on corrupt/wrong version |

## 2. Saved & restored

| Domain | Details |
|---|---|
| **Grid / Layout** | numRows, numCols, layoutType, isHangingProtocolLayout, activeViewportId, geometry (x/y/w/h), series mapping per viewport |
| **Presentation** | Camera (zoom/pan/rotate/slice, initialImageIndex) + VOI (window/level, invert, colormap) per viewport |
| **Measurement** | uid, toolName, points, cachedStats, label, isLocked, isVisible, … (restore via `addRawMeasurement`) |
| **UI** | Active tool per viewport, Cine (play/frameRate), Sync groups, HP stage |

## 3. Not yet saved & restored

| Domain | Status | State source |
|---|---|---|
| **Viewport rendering options** (orientation, viewportType, flip/rotate, fusion/slab/colormap) | ❌ | `GridViewport.viewportOptions` + `displaySetOptions` (currently dropped by `restoreGrid`) |
| **Segmentation display** (visibility, opacity, color, active segment) | ❌ | `useSegmentationPresentationStore`, `SegmentationService` |
| **Side panel** (open/close, active panel, width) | ❌ | React-local (`SidePanel`, `ResizablePanelsHook`) |
| **Floating window / dialog** | ❌ | `UIDialogService`, `UIViewportDialogService`, `UIModalService` |
| **Toolbar state** (toggle button, pinned tool) | ⚠️ partial (active tool only) | `ToolbarService` (transient) |
| **Tool config** (brush size, threshold, annotation style, crosshair) | ❌ | cornerstone tool state |
| **Others** (Colorbar, ViewedData, WorkflowSteps) | ❌ | corresponding services |

## 4. Key blockers

- `CaptureRegistry` exists as an extension point but is **not yet used** (no modules registered).
- The extension stays decoupled from cornerstone → segmentation stores (Zustand) are hard to access directly.
- Panel open/active state has no service — it lives in React components.
- Scope key is study-scoped → panels/toolbar (per-mode) need a separate key.

## 5. Proposed roadmap

| Phase | Scope | Value |
|---|---|---|
| A | Serialize `viewportOptions` + `displaySetOptions` (orientation, viewportType, flip, fusion, slab) | High, quick |
| B | Segmentation display state (check `cornerstoneViewportService.getPresentations`) | High |
| C | Side panel & floating window (add store/service) | Medium |
| D | Toolbar & tool config | Use-case dependent |
