# @ohif/extension-save-state

Persists and restores the user's viewer state (grid layout, presentation,
measurements, and segmentation) locally in IndexedDB.

## Status

Phase 0 (foundations & spike): the extension skeleton, an IndexedDB storage
adapter (`idb@7`), the `StatePersistenceService` orchestrator, a per-domain
`captureRegistry`, and a grid-layout capture/restore spike.

Phase 1 (viewport grid layout & active viewport): grid layout + per-viewport
geometry + series re-mapping (by `SeriesInstanceUID`) + active viewport restore.

Phase 2 (per-viewport presentation — camera + VOI): capture/restore zoom, pan,
scroll/index and window/level/colormap per viewport (keyed by `positionId`, LUT
re-keyed by `SeriesInstanceUID`), captured continuously on camera/VOI events.

Phase 3 (measurements): capture `measurementService.getMeasurements()` (stripping
functions/source) and restore via `addRawMeasurement`, re-mapping the session-local
`referencedImageId` by `SeriesInstanceUID` + `SOPInstanceUID`; captured continuously
on measurement events.

## Storage key

```
{SCHEMA_VERSION}:{scope}:{modeId}:{sortedStudyInstanceUIDs.join('|')}
```

- `scope` = `user.profile.sub` → `user.profile.preferred_username` → `''`
- `modeId` = URL `routeName` (first path segment)

See `VIEWER_STATE_PERSISTENCE_PLAN.md` at the repo root for the full plan.
