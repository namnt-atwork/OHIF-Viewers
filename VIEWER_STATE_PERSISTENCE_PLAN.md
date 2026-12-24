# Viewer State Persistence — Implementation Plan

> Feature: persist the user's **last viewing state** for a study and restore it **exactly**
> when the same study is reopened. Delivered in phases, from easy (grid layout) to hard
> (segmentation). Each phase ends with a **Definition of Done** checklist to verify the result.

---

## 1. Goal

When a user leaves a study — **by navigating away or by closing the tab** — capture the current
viewing state. When the user reopens the same study (in the same mode), restore that state instead
of re-running the default hanging protocol. The restore must be **exact** for the state that is in
scope, and must **fall back** to the current hanging-protocol behavior when there is no saved state.

---

## 2. Scope & Locked Decisions

| Decision | Choice |
|---|---|
| Persistence backend | **IndexedDB** via `idb@7` (already in the lockfile). Stores large objects and `Uint8Array`/Blob (needed for segmentation labelmaps). |
| Cross-device sync | **Out of scope.** State is local to the browser profile. |
| Segmentation | **In scope** (Phase 5). Stored locally in IndexedDB. |
| Per-user scoping | **Yes.** Stable id = `user?.profile?.sub` (fallback `profile.preferred_username`, then `''` when unauthenticated). |
| Save trigger | **Auto-save only** (no manual button). **Continuous debounced persistence** (capture → write to IndexedDB) on state changes is the **primary** mechanism. `onModeExit` / `pagehide` / `visibilitychange` / `beforeunload` are **best-effort flushes only** — see §4 ordering (some domains are already cleared before `onModeExit`). |
| Mode coverage | **All modes** (mode-agnostic). Implemented at the extension layer against core services. |
| Restore timing | After the hanging-protocol `run` builds the grid (subscribe `viewportGridService.EVENTS.VIEWPORTS_READY`). |

---

## 3. Non-goals / Out of scope

- Cross-device / cross-browser synchronization.
- Server-side storage or a REST persistence API.
- A manual "Save state" / "Clear state" UI button in the MVP.
- Version-agnostic compatibility across different OHIF app versions (best-effort only).

---

## 4. Architecture

New extension **`@ohif/extension-save-state`** — no core changes. It follows the standard
extension contract (`id` + `src/index.tsx` default-export `{ id, onModeEnter, onModeExit, get*Module }`).

```
extensions/save-state/src/
  id.js                          # id = '@ohif/extension-save-state'
  index.tsx                      # preRegistration registers the service; onModeEnter/onModeExit
  services/
    StatePersistenceService.ts   # orchestrator: capture() / restore() / clear()
    storage/
      StateStorageAdapter.ts     # interface { get, set, delete, getKeys }
      IndexedDbAdapter.ts        # implementation on idb@7
  serialize/
    grid.ts                      # viewportGridService state   <-> plain object
    presentations.ts             # getPresentations()           <-> plain object
    measurements.ts              # measurementService           <-> raw measurement array
    segmentation.ts              # segmentationService          <-> id + volume data (Phase 5)
    ui.ts                        # tool/cine/sync/HP stage <-> plain object (panels deferred)
  registry/
    captureRegistry.ts           # list of { capture(), restore() } per domain
  utils/
    resolveScope.ts              # resolve per-user scope key
```

**Lifecycle hooks (verified in code):**

- `ExtensionManager.onModeExit()` runs **all extension hooks first** (iterating
  `registeredExtensionIds` in registration order), **then** the services' `onModeExit`
  (`platform/core/src/extensions/ExtensionManager.ts:187-206`).
- `ExtensionManager.onModeEnter()` runs **after** the services are reset. → register restore.
- `mode.onSetupRouteComplete` / the grid is built by `hangingProtocolService.run()` during
  `defaultRouteInit` (`platform/app/src/routes/Mode/Mode.tsx`). → the actual **grid /
  presentation restore must run after** the grid is ready, via
  `viewportGridService.EVENTS.VIEWPORTS_READY`.

**`onModeExit` ordering — which state is safe to capture there (verified in code):**

`registeredExtensionIds` order = `pluginConfig.json` registration order. cornerstone's
**extension** `onModeExit` (`extensions/cornerstone/src/index.tsx:192-224`) clears several
stores **before** a later-registered save-state extension can read them. Those domains must
therefore be captured **continuously (debounced)** during interaction; `onModeExit` is only a
best-effort flush, never the primary capture point.

| Domain | Reset by | Safe to capture at `onModeExit`? |
|---|---|---|
| Viewport grid | `ViewportGridProvider` `onModeExit: reset` (service, runs **after** extension hooks) | ✅ yes |
| Active tool / tool groups | `ToolGroupService.onModeExit()` → `destroy()` (service) | ✅ yes |
| Panels | `PanelService.onModeExit()` → `reset()` (service) | ✅ yes |
| HP stage | not cleared by any `onModeExit` hook (no `onModeExit` on `HangingProtocolService`) | ✅ yes |
| Measurements | `MeasurementService.onModeExit()` → `clearMeasurements()` (service, runs **after** extension hooks — `MeasurementService.ts:732-733`) | ✅ yes |
| Presentation (position/lut) | cornerstone **extension** `onModeExit` → `clearLutPresentationStore()` / `clearPositionPresentationStore()` (`index.tsx:214-215`) | ❌ no — **capture continuously** |
| Synchronizers | cornerstone **extension** `onModeExit` → `clearSynchronizersStore()` (`index.tsx:216`) | ❌ no — **capture continuously** |
| Cine (playing) | cornerstone **extension** `onModeExit` → `setIsCineEnabled(false)` (`index.tsx:210`), **and** `CineService.onModeExit()` → `stopClip()` (service, `CineService.ts:67-72`) | ❌ no — **capture continuously** |
| Segmentation | cornerstone **extension** `onModeExit` → `removeAllSegmentations()` (`index.tsx:223`) | ❌ no — **capture continuously** |

> **Tab-close flow (product change):** in the future there is **no study-list page** — the user
> opens a study directly into a mode (a new browser tab), interacts, and exits by **closing the
> tab**. Closing a tab does **not** unmount React, so `onModeExit` (and every hook in the table
> above) does **not** fire on exit. The table above therefore only describes the legacy
> "navigate back to the list" flow. For the tab-close flow **every domain** must be captured
> **and persisted continuously** (debounced write to IndexedDB), with a best-effort
> `pagehide` / `visibilitychange` / `beforeunload` flush at the end. This is the primary trigger
> model for all phases.

**Service registration — no `getServicesModule`:** the extension contract has **no**
`getServicesModule` (`ExtensionManager.ts:42-55`). Register `StatePersistenceService` inside
`preRegistration` via `servicesManager.registerService(...)`, exactly like
`extensions/cornerstone/src/index.tsx` registers its services
(`CornerstoneViewportService.REGISTRATION`, `ToolGroupService.REGISTRATION`, …).

**Mode-agnostic principles:**

- Derive `StudyInstanceUID` from `displaySetService.getActiveDisplaySets()` (works in every mode).
- Read/write only core services (`viewportGridService`, `cornerstoneViewportService`,
  `measurementService`, `segmentationService`, `toolGroupService`, `cineService`,
  `syncGroupService`, `panelService`, `hangingProtocolService`).
- No-op gracefully when there is no grid / no study (e.g. worklist or report modes).
- Keep `modeId` in the key so the same study saved in different modes does not collide.
  **Resolution (Phase 0):** `onModeEnter`/`onModeExit` do **not** receive the mode id — they
  only get `{servicesManager, commandsManager, hotkeysManager, extensionManager}` — and
  `CustomizationService._currentModeIds` is private. Derive the discriminator from the URL:
  routes are `/{routeName}/{dataSourceName}` (`buildModeRoutes.tsx`), so the first path segment
  is the mode's `routeName`, which is stable and unique per mode. Use `routeName` as the key
  discriminator (optionally map `routeName → mode.id` via the modes list if the full mode id is
  preferred). Lock the exact form in Phase 0. (Caveat: `routeName` is unique per mode in
  practice — verify before adding a new mode that reuses an existing `routeName`, or the keys
  will collide.)

---

## 5. Storage Schema & Keying

**Key** (one record per study/mode/user):

```
key = `${SCHEMA_VERSION}:${scope}:${modeId}:${sortedStudyInstanceUIDs.join('|')}`
```

- `scope` = `getUser()?.profile?.sub ?? getUser()?.profile?.preferred_username ?? ''`.
- `modeId` = mode discriminator resolved in §4 (URL `routeName` by default).
- `SCHEMA_VERSION` enables migrations when the format changes.

**Record shape:**

```jsonc
{
  "version": 1,
  "savedAt": 1712345678,
  "modeId": "@ohif/mode-basic",
  "studyInstanceUIDs": ["1.2.3..."],
  "grid": {
    "layout": { "numRows": 1, "numCols": 2, "layoutType": "grid" },
    "isHangingProtocolLayout": true,
    "activeViewportId": "vp-1",
    "viewports": [ // getState().viewports is a Map → serialized as an array
      { "viewportId": "vp-1", "displaySetInstanceUIDs": ["..."],
        "seriesInstanceUIDs": ["..."],  // used for stable re-mapping on restore
        "x": 0, "y": 0, "width": 0.5, "height": 1, // → rebuild layoutOptions on restore
        "viewportLabel": "CT", "viewportOptions": {}, "displaySetOptions": {} }
    ]
  },
  "presentations": {
    "vp-1": { "positionPresentation": { /* zoom/pan/scroll/viewReference */ },
              "lutPresentation": { /* window/level/colormap */ } }
  },
  "measurements": [ /* raw measurement objects */ ],
  "ui": {
    "activeTools": {}, "cine": {}, "syncGroups": [],  // panels deferred (out of MVP)
    "hpStage": { "protocolId": "...", "stageIndex": 0, "stageId": "..." }
  },
  "segmentation": {
    "<segId>": { "labelmap": "<Uint8Array stored in IndexedDB>", "meta": {} }
  }
}
```

> `displaySetInstanceUID` is **not** trusted to be stable across sessions. Restore always
> re-maps by `SeriesInstanceUID` (via `displaySetService.getDisplaySetsForSeries`).

---

## 6. Phases & Definition of Done

### Phase 0 — Foundations & Spike

**Objective:** de-risk the two hardest unknowns (restore timing vs. HP `run`, and
IndexedDB storage), and stand up the extension skeleton with the storage abstraction.

**Implementation:**

- Create `@ohif/extension-save-state` skeleton (`id`, `index.tsx` with `preRegistration`
  registering `StatePersistenceService`, plus `onModeEnter`/`onModeExit`).
- Add `idb` as a **direct dependency** of the new extension (currently only transitive in the
  lockfile).
- Implement `StateStorageAdapter` interface + `IndexedDbAdapter` on `idb@7` (open DB,
  `put`/`get`/`delete`/`getKeys`, store `Uint8Array`).
- Implement `resolveScope()` helper.
- Implement `resolveModeId()` (URL `routeName`) so the storage key is stable across sessions.
- Spike: capture `viewportGridService.getState()` in `onModeExit` (grid is safe there — its
  service reset runs *after* extension hooks); on reopen, subscribe
  `viewportGridService.EVENTS.VIEWPORTS_READY` and apply the grid. Confirm restore happens
  **after** the HP grid is built and is not overwritten. (Presentations are NOT part of this
  spike — they require continuous capture, see §4.)

**Definition of Done — Phase 0:**

- [x] Extension registers and its `onModeEnter`/`onModeExit` are invoked in every mode.
      *(wired via `preRegistration` + lifecycle hooks in `src/index.tsx`; the per-mode runtime
      smoke is confirmed in the manual spike below)*
- [x] `IndexedDbAdapter` round-trips a plain object and a `Uint8Array` correctly (unit test).
      *(`storage.test.ts` — full suite 20/20 passes)*
- [x] `resolveScope()` returns `profile.sub` when authenticated, else `''` (unit test).
      *(`resolve.test.ts`)*
- [x] `resolveModeId()` extracts the URL `routeName` (unit test). *(`resolve.test.ts`)*
- [x] `captureRegistry` can register/unregister `{ capture, restore }` modules.
      *(`captureRegistry.test.ts`)*
- [x] `StatePersistenceService` orchestrator unit test (`buildKey()` format, no-study no-op,
      capture/restore/clear round-trip). *(`StatePersistenceService.test.ts`)*
- [ ] Manual spike: open a study, change layout, navigate away, reopen → grid is re-applied
      (geometry only; exact active-viewport restore is deferred to Phase 1 because viewport ids
      are session-local).
- [ ] No saved state → current hanging-protocol behavior unchanged. *(code fails open; pending
      manual verification)*

> **Phase 0 review notes — carry into Phase 1:**
> - Debug browser in `.vscode/launch.json` switched from a hardcoded Coc Coc path to Edge
>   (`"type": "msedge"` — no `runtimeExecutable`); `.vscode/tasks.json` kept for the dev-server
>   prelaunch task.
> - `restoreGrid` passes the stale session-local `activeViewportId` straight to `setLayout`; it
>   must instead re-map the active viewport by `positionId` (as `findOrCreateViewport` already
>   does for the viewport objects) before it is exact.
> - `findOrCreateViewport` returns `{}` for unmatched positions, so a saved layout with more
>   positions than the HP built would create empty viewports (display-set re-mapping by
>   `SeriesInstanceUID` is Phase 1 work).

---

### Phase 1 — Viewport Grid Layout & Active Viewport

**Objective:** persist/restore the grid layout and the active viewport.

**Implementation:**

- `serialize/grid.ts`: serialize `viewportGridService.getState()` (layout type, rows/cols,
  viewport geometry, `displaySetInstanceUIDs` + `seriesInstanceUIDs`, `activeViewportId`).
- Restore: after `VIEWPORTS_READY`, `setLayout(...)` + `setDisplaySetsForViewports(...)`
  (re-map display sets by `SeriesInstanceUID`), then restore `activeViewportId`.

**Definition of Done — Phase 1:**

- [ ] Layout (rows/cols/layoutType) restored exactly.
- [ ] Viewport positions/sizes (x/y/width/height) restored exactly.
- [ ] Each viewport shows the **same series** as when saved.
- [ ] Active (focused) viewport is the same one as when saved.
- [ ] Reopening the same study in a **different mode** does not collide (separate keys).
- [ ] Multi-study (priors) layout keyed by all study UIDs restores correctly.
- [ ] Empty/invalid saved state falls back to the default hanging protocol without errors.

---

### Phase 2 — Per-viewport Presentation (Camera + VOI)

**Objective:** restore camera (zoom/pan/scroll/image index) and VOI (window/level/colormap).

**Implementation:**

- `serialize/presentations.ts`: serialize `getPresentations(viewportId)` →
  `{ positionPresentation, lutPresentation }` per viewport, keyed by `positionId`.
  LUT `properties` are re-keyed from `displaySetInstanceUID` → `SeriesInstanceUID` at capture
  (and back at restore) so the record does not depend on session-local UIDs.
- **Capture continuously:** refresh on grid changes **and** on cornerstone's document-level
  `CORNERSTONE_CAMERA_MODIFIED` / `CORNERSTONE_VOI_MODIFIED` (debounced ~200ms), so pan/zoom/WL
  — which do not fire `GRID_STATE_CHANGED` — are captured. Never capture at `onModeExit`
  (cornerstone's extension hook clears these first — see §4).
- Restore via `cornerstoneViewportService.setPresentations(...)` (which branches native/legacy
  internally), applied once the grid restore has re-created the viewports (the second
  `VIEWPORTS_READY`, with a fallback), followed by `getRenderingEngine().render()`.

**Definition of Done — Phase 2:**

- [x] Zoom and pan restored (visually identical). *(verified; brief flicker — see note)*
- [ ] Scroll position / current image index restored (stack) and slice/position (volume). *(not yet verified)*
- [x] Window/Level restored. *(verified; brief flicker — see note)*
- [ ] Colormap (e.g. inverted, PET, MPR colorbar) restored. *(not yet verified)*
- [ ] Works for stack, volume, and MPR viewports. *(not yet verified)*
- [ ] Native (Next) and legacy backends both verified. *(not yet verified)*

> **Phase 2 known limitations (first pass):**
> - A brief **flicker** remains on restore: the presentation is applied after the viewport's
>   first render, so the default briefly shows. Fully eliminating it needs applying before the
>   first render (loading gate / deeper viewport-lifecycle integration) — deferred to Phase 6.
> - `positionPresentation.viewReference` is passed through as-is; session-local fields
>   (`imageId`/`volumeId`) are not re-mapped (affects some volume/MPR cases).

---

### Phase 3 — Measurements

**Objective:** persist/restore annotations and measurements.

**Implementation:**

- `serialize/measurements.ts`: serialize `measurementService.getMeasurements()`
  (strip non-serializable/functions).
- Restore via `addRawMeasurement(source, annotationType, data, toMeasurementSchema)` with the
  correct `source` (wired from `initMeasurementService`), re-mapping
  `referenceStudyUID`/`referenceSeriesUID`/`SOPInstanceUID`/`frameNumber` to the new display sets.

**Definition of Done — Phase 3:**

- [ ] All measurement types (length, ellipse, rectangle, angle, arrow, text, freehand, etc.)
      restored.
- [ ] Measurements appear on the correct series/slice/frame.
- [ ] Measurements remain editable/selectable after restore.
- [ ] Derived/cornerstone measurement state (jump-to-measurement, hover highlight) works.
- [ ] No duplicate measurements when re-opening repeatedly.

---

### Phase 4 — UI & Ancillary State

**Objective:** restore tool state, cine, synchronizers, panels, and hanging-protocol stage.

**Implementation:**

- `serialize/ui.ts`: capture/restore
  - active tool per tool group (`toolGroupService.getActiveToolForViewport`),
  - cine state (`cineService.getState()`),
  - sync groups (`SynchronizerManager.getAllSynchronizers()` + `useSynchronizersStore`
    per viewport — **`syncGroupService` has no `getState()`**),
  - HP stage (`hangingProtocolService.getState()`: protocolId/stageIndex/stageId).
- **Capture continuously:** cine and synchronizers are cleared by cornerstone's **extension**
  `onModeExit` (`setIsCineEnabled(false)` / `clearSynchronizersStore()`); capture them debounced
  during interaction (cine events + `useSynchronizersStore`), not at `onModeExit`. Active tool
  (via `ToolGroupService`) and HP stage (`hangingProtocolService.getState()`) are safe at
  `onModeExit`.
- **Panel open/close + size: deferred / out of MVP scope.** `panelService` only exposes panel
  registration (`getPanels/addPanel/reset`), not open/close or size. That state lives in
  `extensions/default/src/ViewerLayout/ResizablePanelsHook.tsx` (local width state + closed
  props) and would require a new store / touching the default layout — revisit later.

**Definition of Done — Phase 4:**

- [ ] The active tool in each viewport/tool group is restored.
- [ ] Cine state (playing, fps, range) restored.
- [ ] Synchronizers (zoom/pan/scroll/camera sync groups) recreated correctly.
- [ ] Panels open/closed state (and sizes) restored. *(deferred — see implementation note)*
- [ ] HP stage (which protocol + stage of the study) restored.
- [ ] Auto-save fires on state changes (debounced) without spamming writes.

---

### Phase 5 — Segmentation

**Objective:** persist/restore segmentation labelmaps/contours locally in IndexedDB.

**Implementation:**

- `serialize/segmentation.ts`: serialize `segmentationService` state → `Uint8Array`/Blob in
  IndexedDB, keyed by segmentation id + referenced display set.
- **Capture continuously:** `removeAllSegmentations()` runs in cornerstone's **extension**
  `onModeExit`; capture labelmaps debounced on segmentation add/remove/modify events, not at
  `onModeExit` (see §4).
- Restore: recreate segmentation representations and re-map to display sets via
  `referencedDisplaySetInstanceUID`.
- Dedicated spike first to pick the serialization format (raw labelmap vs DICOM SEG bytes in
  IndexedDB).

**Definition of Done — Phase 5:**

- [ ] Labelmap segmentations restore with correct geometry and referenced series.
- [ ] Segment visibility/opacity/color restored.
- [ ] Contour (RT/SEG contour) segmentations restore where supported.
- [ ] IndexedDB quota is respected (storage estimate checked before write).
- [ ] Large studies do not block the UI during save/restore.

---

### Phase 6 — Hardening

**Objective:** production-readiness and safety.

**Implementation:**

- Schema versioning + migration on load.
- Handle corrupt/partial data (fail open to default HP).
- Storage quota handling + LRU eviction of old study records.
- Multi-tab safety (avoid concurrent writes).
- Best-effort flush on tab close via `pagehide` / `visibilitychange` / `beforeunload` (state is
  already persisted continuously during interaction — see §2).
- Playwright E2E tests (using the repo's `ohif-test-agent` skill).

**Definition of Done — Phase 6:**

- [ ] Old-version records are migrated (or discarded) without errors.
- [ ] Corrupt JSON/blob in storage does not break app startup.
- [ ] Quota exceeded → oldest study records evicted, newest kept.
- [ ] Two tabs on the same study do not corrupt saved state.
- [ ] Closing the tab immediately after an edit still persists state.
- [ ] E2E test: save state → reload → assert grid + camera + measurements restored.
- [ ] Manual regression: default hanging protocol still works with the extension disabled.

---

## 7. Technical Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Restore runs before HP `run` and gets overwritten | Restore on `viewportGridService.EVENTS.VIEWPORTS_READY` (after HP grid build); verified in Phase 0 spike. |
| `VIEWPORTS_READY` re-entrancy (restore `setLayout` triggers another ready cycle) | Apply-once flag / unsubscribe after first apply; do not fight the `PROTOCOL_CHANGED` subscription in `ViewportGrid.tsx`. |
| `displaySetInstanceUID` not stable across sessions | Re-map by `SeriesInstanceUID` via `displaySetService.getDisplaySetsForSeries`. |
| `getState().viewports` is a `Map`; `layout` is `{numRows,numCols,layoutType}`; `x/y/width/height` live **on each viewport object** | Serialize Map→array; on restore rebuild `layoutOptions` (x/y/w/h) for `setLayout` from the captured viewport fields. |
| Presentation / sync / cine / segmentation state is cleared by cornerstone's **extension** `onModeExit` (`index.tsx:192-224`) before a later-registered save-state extension can capture it | Capture those domains **continuously (debounced)** during interaction via their zustand stores/pub-sub events; `onModeExit` is only a best-effort flush, never the capture point. Grid/tool/panel/HP remain safe at `onModeExit` (see §4). |
| Native (Next) vs legacy viewport backends have different presentation APIs | Go through `IViewportBackend`; branch by backend type. |
| Measurements need a registered `source` + mapping | Reuse `addRawMeasurement`; wire the source from `initMeasurementService` like SR hydration. |
| Segmentation too large for localStorage | Use IndexedDB (`idb@7`) with `Uint8Array`/Blob support. |
| Segmentation has no `getState`/serialize (greenfield) | Dedicated spike first; narrow contour (RT/SEG) scope to "where supported". |
| Multi-study (priors) keying | Key includes all `StudyInstanceUID`s currently open. |
| `beforeunload`/`pagehide` are unreliable for async IndexedDB writes on tab close | Persist continuously (debounced) during interaction so the state is already written before the tab closes; `pagehide`/`visibilitychange`/`beforeunload` flush is best-effort only. |

---

## 8. How to Verify Each Phase

1. Run the dev server: `pnpm run dev`.
2. Open a study, change the state covered by the phase, then **navigate away (or close the tab)**
   and reopen the study.
3. Tick the phase checklist; every item must pass before moving to the next phase.
4. For regression, toggle the extension off (remove from `platform/app/pluginConfig.json`) and
   confirm the default hanging protocol still behaves as before.


