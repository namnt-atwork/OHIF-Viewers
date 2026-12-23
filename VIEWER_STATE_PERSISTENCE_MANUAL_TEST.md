# Viewer State Persistence — Manual Testing Guide

> How to manually verify each phase of `VIEWER_STATE_PERSISTENCE_PLAN.md`.
> After each phase is implemented, run its checks; every item in the phase's
> **Definition of Done** must pass before moving to the next phase.

---

## 0. Setup & common steps

### Prerequisites

- Node ≥ 24, pnpm (`pnpm install` once).
- Dev server: `pnpm run dev` → **http://localhost:3000** (uses `config/dev.js`, data source
  `ohif` = AWS S3 public DICOMweb — no Docker/backend; internet required).

### Common operations

| Action | How |
|---|---|
| Open a study | From the worklist pick any study; or `http://localhost:3000/viewer/ohif/studies/<StudyInstanceUID>` |
| Inspect saved state | DevTools → **Application → IndexedDB → `ohif-viewer-state` → store `state`** |
| Storage key | `1:<scope>:<modeId>:<studyUIDs sorted joined by \|>`; `<scope>` empty when unauthenticated; `<modeId>` = URL routeName (e.g. `viewer`) |
| Clear state | Right-click DB → **Delete database**, or console: `indexedDB.deleteDatabase('ohif-viewer-state')` |
| Cross-mode | Open the same study via a different mode route (e.g. `/basic/...`); keys must not collide |
| Regression (off) | Remove `{ "packageName": "@ohif/extension-save-state" }` from `platform/app/pluginConfig.json`, restart, confirm default HP unchanged |

### Generic loop (every phase)

1. Open a study, change the state in scope, navigate away (worklist), reopen the **same study in the same mode**.
2. Assert the in-scope state is restored.
3. **Clear IndexedDB**, reopen → assert default hanging protocol is used, no errors.

---

## Phase 0 — Foundations & Spike

**In scope:** grid geometry (rows/cols/layoutType + viewport positions). Not series mapping / active viewport.

1. Open a study, change layout (e.g. 1×1 → 2×2).
2. Navigate away, reopen the same study.
3. ✅ Layout (number/arrangement of panes) restored. ⚠️ Panes beyond HP default may be empty (series mapping is Phase 1).
4. Clear IndexedDB, reopen → default HP, no errors.

---

## Phase 1 — Viewport Grid Layout & Active Viewport

**In scope:** layout + viewport geometry + series-per-viewport + active viewport.

1. **Layout exact:** change layout (1×2, 2×2, 1×3…), leave, reopen → rows/cols/layoutType restored exactly.
2. **Geometry exact:** resize/split panes, leave, reopen → x/y/width/height restored exactly.
3. **Same series per viewport:** put different series into different panes, leave, reopen → each pane shows the **same series** as saved.
4. **Active viewport:** focus a non-default viewport, leave, reopen → same viewport focused.
5. **Cross-mode no-collision:** save layout in `viewer`, open same study in `/basic`, set another layout, leave; reopen each mode → each keeps its own layout.
6. **Multi-study (priors):** open two studies in one layout, change layout, leave, reopen → multi-study layout restored.
7. **Fallback:** clear/corrupt the record, reopen → default HP, no errors.

---

## Phase 2 — Per-viewport Presentation (Camera + VOI)

**In scope:** zoom/pan, scroll/index, window/level, colormap; stack + volume + MPR; native (Next) + legacy.

1. **Zoom/pan:** zoom+pan a viewport, leave, reopen → visually identical.
2. **Scroll/index:** change slice (stack) / position (volume), leave, reopen → same index restored.
3. **Window/Level:** adjust W/L, leave, reopen → same W/L.
4. **Colormap:** apply colormap (invert / PET / MPR colorbar), leave, reopen → restored.
5. **Viewport types:** repeat for stack, volume, MPR.
6. **Backends:** repeat with native (Next) and legacy (`genericViewports.enabled` / `?useNextViewports=true`).

---

## Phase 3 — Measurements

**In scope:** annotations/measurements (all types).

1. **All types:** create length, ellipse, rectangle, angle, arrow, text, freehand…, leave, reopen → all restored.
2. **Correct location:** each measurement appears on the correct series/slice/frame.
3. **Editable:** measurements remain selectable/editable after restore.
4. **Derived state:** jump-to-measurement, hover highlight still work.
5. **No duplicates:** reopen repeatedly → no duplicate measurements.

---

## Phase 4 — UI & Ancillary State

**In scope:** active tool, cine, synchronizers, HP stage. (Panels open/close + size deferred.)

1. **Active tool:** select a tool per viewport/tool group, leave, reopen → active tool restored.
2. **Cine:** start cine (playing, fps, range), leave, reopen → cine state restored.
3. **Synchronizers:** create zoom/pan/scroll/camera sync groups, leave, reopen → recreated.
4. **HP stage:** change HP stage, leave, reopen → same protocol + stage restored.
5. **Auto-save:** make a state change, watch DevTools → a debounced write fires (not spammy).

---

## Phase 5 — Segmentation

**In scope:** segmentation labelmaps/contours in IndexedDB.

1. **Labelmap:** create a segmentation, leave, reopen → geometry + referenced series restored.
2. **Properties:** visibility/opacity/color restored.
3. **Contour (RT/SEG):** restore where supported.
4. **Quota:** near-quota → storage estimate checked before write, no crash.
5. **Non-blocking:** large study save/restore does not freeze the UI.

---

## Phase 6 — Hardening

**In scope:** production-readiness & safety.

1. **Migration:** older schema record migrates (or is discarded) without errors.
2. **Corrupt data:** corrupt JSON/blob → app still starts, falls back to default HP.
3. **Quota eviction:** quota exceeded → oldest records evicted, newest kept.
4. **Multi-tab:** two tabs on the same study do not corrupt saved state.
5. **beforeunload:** close tab right after an edit → state still persisted.
6. **E2E:** Playwright: save → reload → assert grid + camera + measurements restored.
7. **Regression:** default HP still works with the extension disabled.

---

## Checklist summary

| Phase | Manual verification |
|---|---|
| 0 | Grid geometry restored; no-saved-state → HP default |
| 1 | Layout + geometry + series + active viewport; cross-mode + priors; fallback |
| 2 | Camera + VOI (stack/volume/MPR, native/legacy) |
| 3 | Measurements (all types, correct location, editable, no dupes) |
| 4 | Tool + cine + sync + HP stage (+ auto-save) |
| 5 | Segmentation (labelmap/contour, props, quota, non-blocking) |
| 6 | Hardening (migration, corrupt, eviction, multi-tab, beforeunload, E2E) |

