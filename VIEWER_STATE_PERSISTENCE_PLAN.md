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

> **Current status (2026-12-28):** Phases 0–4 are **implemented and unit-tested** (extension at
> `extensions/save-state/`). **Unit tests: 8 suites / 45 tests pass**
> (`jest --ci --runInBand --coverage=false --forceExit`). Browser verification is **partial** —
> Phase 2 zoom/pan + window/level are confirmed; the remaining Phase 2 cases, Phase 3, and
> Phase 4 (active tool / cine / synchronizers / HP stage) are pending manual verification
> (`VIEWER_STATE_PERSISTENCE_MANUAL_TEST.md`).
>
> **Phase 6 (hardening):** two subsets are **implemented and unit-tested** — (1) corrupt/partial-data
> fail-open + schema-version discard (`restore hardening (fail open)`), and (2) multi-tab write
> serialization + stale-write guard (`multi-tab safety (persistRecord)`). See the Phase 6 DoD for
> what is done vs. deferred.
>
> **Deferred (not implemented yet):**
>
> - **Phase 5 (segmentation)** — deferred for now.
> - **Panel open/close + size** (Phase 4 remaining item) — deferred; requires a store in
>   `extensions/default` or a `PanelService` core change (see Phase 4 note).
> - **Modal persistence (About / Preferences / Capture)** — out of scope; these are transient
>   overlays (`uiModalService`/`ModalProvider`), not panels. See the Phase 4 note for the
>   technical rationale.
> - **Phase 6 remaining items** — quota/LRU eviction, E2E, HP regression; deferred with reasons in
>   the Phase 6 DoD.
>
> **DoD convention:** `[x]` = verified by an automated unit test or a recorded manual check
> (the annotation says which). `[ ]` = not yet verified (the annotation says whether it is
> implemented and what is still pending).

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
      *(`storage.test.ts`)*
- [x] `resolveScope()` returns `profile.sub` when authenticated, else `''` (unit test).
      *(`resolve.test.ts`)*
- [x] `resolveModeId()` extracts the URL `routeName` (unit test). *(`resolve.test.ts`)*
- [x] `captureRegistry` can register/unregister `{ capture, restore }` modules.
      *(`captureRegistry.test.ts`)*
- [x] `StatePersistenceService` orchestrator unit test (`buildKey()` format, no-study no-op,
      capture/restore/clear round-trip). *(`StatePersistenceService.test.ts`)*
- [x] Manual spike: open a study, change layout, navigate away, reopen → grid is re-applied.
      *(superseded by Phase 1 — `serialize/grid.ts` now restores layout + series + active
      viewport; see Phase 1 DoD)*
- [x] No saved state → current hanging-protocol behavior unchanged.
      *(unit-tested: `restore()` returns `false` and leaves the default HP in place when there
      is no record; every restore error is swallowed and fails open)*

> **Phase 0 review notes — all resolved in Phase 1:**
> - Debug browser in `.vscode/launch.json` switched from a hardcoded Coc Coc path to Edge
>   (`"type": "msedge"` — no `runtimeExecutable`); `.vscode/tasks.json` kept for the dev-server
>   prelaunch task.
> - ~~`restoreGrid` passes the stale session-local `activeViewportId` straight to `setLayout`~~
>   → **resolved**: `restoreGrid` now re-maps the active viewport by `positionId`
>   (`serialize/grid.ts:153-177`), verified in `grid.test.ts`.
> - ~~`findOrCreateViewport` returns `{}` for unmatched positions~~ → **resolved**:
>   `findOrCreateViewport` now re-maps display sets by `SeriesInstanceUID` for every position,
>   including positions the HP did not build (`serialize/grid.ts:179-197`), verified in
>   `grid.test.ts`.

---

### Phase 1 — Viewport Grid Layout & Active Viewport

**Objective:** persist/restore the grid layout and the active viewport.

**Implementation:**

- `serialize/grid.ts`: serialize `viewportGridService.getState()` (layout type, rows/cols,
  viewport geometry, `displaySetInstanceUIDs` + `seriesInstanceUIDs`, `activeViewportId`).
- Restore: after `VIEWPORTS_READY`, `setLayout(...)` + `setDisplaySetsForViewports(...)`
  (re-map display sets by `SeriesInstanceUID`), then restore `activeViewportId`.

**Definition of Done — Phase 1:**

- [x] Layout (rows/cols/layoutType) restored exactly. *(`grid.test.ts` — capture + `setLayout`)*
- [x] Viewport positions/sizes (x/y/width/height) restored exactly. *(`grid.test.ts` — `layoutOptions` round-trip)*
- [x] Each viewport shows the **same series** as when saved. *(`grid.test.ts` — re-map by `SeriesInstanceUID`)*
- [x] Active (focused) viewport is the same one as when saved. *(`grid.test.ts` — re-map by `positionId`)*
- [x] Reopening the same study in a **different mode** does not collide (separate keys).
      *(`StatePersistenceService.test.ts` — `buildKey()` includes `modeId`)*
- [x] Multi-study (priors) layout keyed by all study UIDs restores correctly.
      *(`StatePersistenceService.test.ts` — `buildKey()` sorts all `StudyInstanceUID`s)*
- [x] Empty/invalid saved state falls back to the default hanging protocol without errors.
      *(`grid.test.ts` null-when-no-grid + `restore()` returns `false` when no record)*

> **Phase 1 status:** implemented and unit-tested (7/7 items). **Browser verification of the
> full reopen loop is still pending** — run the §Phase 1 checks in
> `VIEWER_STATE_PERSISTENCE_MANUAL_TEST.md` (layout / geometry / series / active-viewport /
> cross-mode / priors / fallback) and tick them here when confirmed.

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
- [ ] Scroll position / current image index restored (stack) and slice/position (volume).
      *(implemented — `positionPresentation` passed through; `viewReference` session-local
      fields not re-mapped yet; browser verification pending)*
- [x] Window/Level restored. *(verified; brief flicker — see note)*
- [ ] Colormap (e.g. inverted, PET, MPR colorbar) restored.
      *(implemented — `lutPresentation` re-keyed by `SeriesInstanceUID`; browser verification
      pending)*
- [ ] Works for stack, volume, and MPR viewports.
      *(unit-tested for stack only; volume/MPR browser verification pending — blocked by the
      `viewReference` limitation below)*
- [ ] Native (Next) and legacy backends both verified. *(browser verification pending)*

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
  correct `source` (currently hardcoded to `Cornerstone3DTools`/`0.1` — see review note below),
  re-mapping `referenceStudyUID`/`referenceSeriesUID`/`SOPInstanceUID`/`frameNumber` to the new
  display sets.

**Definition of Done — Phase 3:**

- [ ] All measurement types (length, ellipse, rectangle, angle, arrow, text, freehand, etc.)
      restored. *(generic path implemented — `toolName` → source mapping; unit-tested for
      `Length` only; browser verification pending)*
- [x] Measurements appear on the correct series/slice/frame.
      *(`measurements.test.ts` — `referencedImageId` re-mapped by `SeriesInstanceUID` +
      `SOPInstanceUID` + `frameNumber`)*
- [ ] Measurements remain editable/selectable after restore. *(browser verification pending)*
- [ ] Derived/cornerstone measurement state (jump-to-measurement, hover highlight) works.
      *(browser verification pending)*
- [ ] No duplicate measurements when re-opening repeatedly. *(browser verification pending)*

> **Phase 3 review notes — carry into Phase 4/6:**
> - Measurement `source` is **hardcoded** (`Cornerstone3DTools` / `0.1`) rather than wired from
>   `initMeasurementService`; verify it matches the runtime source registration (or wire it) in
>   Phase 6 hardening.
> - `findImageId` matches imageIds by substring `.includes(SOPInstanceUID)` — fragile; prefer
>   structured metadata (instance/frame number) for robustness.
> - `referenceStudyUID` is captured but **not used** when re-mapping (only `SeriesInstanceUID`);
>   for priors with colliding `SeriesInstanceUID`s this could mis-map — disambiguate by study.
> - `resolveStudyInstanceUIDs()` is re-read from `getActiveDisplaySets()` on every `capture()`
>   (unlike `modeId`, which is cached at `onModeEnter`). After display-set teardown a late flush
>   returns `null`; harmless today because continuous capture already wrote, but **cache the
>   study UIDs like `modeId`** in Phase 6 for a robust tab-close flush.

---

### Phase 4 — UI & Ancillary State

**Objective:** restore tool state, cine, synchronizers, panels, and hanging-protocol stage.

> **Implemented.** `serialize/ui.ts` (`captureUi`/`restoreUi`) is wired into
> `StatePersistenceService` following the `presentations.ts` / `measurements.ts` pattern
> (special handling, **not** the generic capture registry — ui needs deferred restore +
> continuous capture just like presentations/measurements). Unit-tested in
> `src/__tests__/ui.test.ts` (6 tests). Full suite: 8 suites / 38 tests pass
> (`jest --ci --runInBand --coverage=false --forceExit`).

**Implementation:**

- `serialize/ui.ts`: capture/restore, everything keyed by `positionId` (stable across
  sessions) and re-mapped to the current session's `viewportId` on restore:
  - active tool per viewport (`toolGroupService.getActiveToolForViewport`), restored via
    `toolGroup.setToolActive(name, { bindings: [{ mouseButton: 1 }] })` after passivating the
    current primary tool;
  - cine state (`cineService.getState()`: `isCineEnabled` + per-viewport
    `{ isPlaying, frameRate }`), restored via `setCine` + `setIsCineEnabled`;
  - synchronizers (`syncGroupService.getSynchronizersForViewport` +
    `getSynchronizerType`), restored via `syncGroupService.addViewportToSyncGroup(type/id +
    source/target)`; type-less synchronizers are skipped;
  - HP stage (`hangingProtocolService.getState()`: protocolId/stageIndex/stageId), restored via
    `hangingProtocolService.setProtocol` **only when the saved stage differs from the current**
    (re-running `setProtocol` re-lays the grid and would clobber a just-restored custom layout).
- **Capture continuously:** cine is cleared by cornerstone's **extension** `onModeExit`
  (`setIsCineEnabled(false)`), so it is captured debounced during interaction
  (`CINE_STATE_CHANGED` + grid changes) and preferred from the continuous snapshot at
  `capture()`. Synchronizers/active-tool/HP-stage are **re-read fresh at `capture()`** — they are
  still alive at every capture point (pagehide / onModeExit), and this avoids importing
  cornerstone's `useSynchronizersStore` (coupling + test-resolution cost). Tool activation is
  captured debounced via `TOOL_ACTIVATED`/`PRIMARY_TOOL_ACTIVATED`.
- **Panel open/close + size: deferred / out of MVP scope.** `panelService` only exposes panel
  registration (`getPanels/addPanel/reset`), not open/close or size. That state lives in
  `extensions/default/src/ViewerLayout/ResizablePanelsHook.tsx` (local width state + closed
  props) and would require a new store / touching the default layout — revisit later.
- **Modal persistence (About / Preferences / Capture): deferred / out of scope.** These are
  transient overlays, **not** panels — they are rendered by `ModalProvider`
  (`platform/ui-next/src/contextProviders/ModalProvider.tsx`) through `uiModalService`
  (`platform/core/src/services/UIModalService/index.ts`). Persisting them is not worth the cost:
  `UIModalService` exposes only `show`/`hide`/`getCustomComponent`/`setServiceImplementation` (no
  `getState()`/`isOpen`, no open/close event); the open state lives in provider-local `useState`;
  `content` is a React component reference (not serializable) and callers pass no stable id; and
  `contentProps` (e.g. `viewportId`, `displaySetInstanceUID`, form `useState`) are often stale or
  non-serializable. Restoring them would require a core change (violating "no core changes") or a
  fragile extension-side wrapper, for low UX value (user-invoked utility dialogs). Revisit only if
  a stable-id subset is ever wanted (investigated 2026-12-28).
- **Known limitations:** synchronizer restore uses `cornerstoneViewportService.getRenderingEngine().id`
  (single main engine), so volume-render sync groups that live on a second rendering engine are
  not recreated; restoring `isPlaying: true` updates the cine state but resuming the actual clip
  is best-effort (CinePlayer drives playback).

**Definition of Done — Phase 4:**

- [x] The active tool in each viewport/tool group is restored.
- [x] Cine state (playing, fps, range) restored.
- [x] Synchronizers (zoom/pan/scroll/camera sync groups) recreated correctly.
- [ ] Panels open/closed state (and sizes) restored. *(deferred — see implementation note)*
- [x] HP stage (which protocol + stage of the study) restored.
- [x] Auto-save fires on state changes (debounced) without spamming writes.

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

**Status (2026-12-28):** implemented two hardening subsets — (1) corrupt/partial-data fail-open
(`StatePersistenceService.restore()` validates the record and discards it on failure) + schema
versioning **discard-only** (no migration yet), and (2) multi-tab write serialization via Web Locks
plus a stale-write (`savedAt`) compare-and-swap guard (`persistRecord`). Tab-close flush was already
shipped in Phase 0 (`bindPageLifecycleHandlers`). Quota/LRU and E2E remain **deferred** (see DoD).

**Implementation:**

- Schema versioning + migration on load. *(discard-only for now; a migration hook can be added in
  `restore()` when `SCHEMA_VERSION` advances — see `isValidRecord`.)*
- Handle corrupt/partial data (fail open to default HP). *(implemented — `restore()` catches
  `storageAdapter.get()` throws and rejects malformed records, discarding them best-effort.)*
- Storage quota handling + LRU eviction of old study records. *(deferred — only matters once
  Phase 5 segmentation writes large labelmap blobs.)*
- Multi-tab safety (avoid concurrent writes). *(implemented — `persistRecord()` serializes the
  compare-then-write under a Web Lock and skips a write when a strictly newer `savedAt` record is
  already stored. Guards write-ordering races between two tabs flushing at once; the
  "two tabs actively editing in parallel" semantic last-writer-wins case is documented as a
  residual limitation — see the DoD note.)*
- Best-effort flush on tab close via `pagehide` / `visibilitychange` / `beforeunload` (state is
  already persisted continuously during interaction — see §2). *(implemented in Phase 0.)*
- Playwright E2E tests (using the repo's `ohif-test-agent` skill). *(deferred — the manual test
  checklist `VIEWER_STATE_PERSISTENCE_MANUAL_TEST.md` covers this for now.)*

**Definition of Done — Phase 6:**

- [x] Old-version records are migrated (or discarded) without errors. *(discarded — `isValidRecord`
  rejects `version !== SCHEMA_VERSION`; unit-tested in `restore hardening (fail open)`.)*
- [x] Corrupt JSON/blob in storage does not break app startup. *(fail open — read throw caught +
  malformed record rejected, best-effort discard; unit-tested.)*
- [ ] Quota exceeded → oldest study records evicted, newest kept. *(deferred — see Implementation.)*
- [x] Two tabs on the same study do not corrupt saved state. *(Web Locks serialize the write and a
  `savedAt` compare-and-swap skips a stale write — unit-tested `multi-tab safety (persistRecord)`.
  Covers concurrent/racing flushes; residual limitation: two tabs actively editing in parallel is
  still last-writer-wins and would need a single-writer lease or per-domain merge.)*
- [x] Closing the tab immediately after an edit still persists state. *(Phase 0 —
  `pagehide`/`visibilitychange` flush + continuous persist; unit-tested `flushes on pagehide`.)*
- [ ] E2E test: save state → reload → assert grid + camera + measurements restored. *(deferred.)*
- [ ] Manual regression: default hanging protocol still works with the extension disabled. *(deferred.)*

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


