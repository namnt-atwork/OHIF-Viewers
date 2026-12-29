import React from 'react';
import { LoadingIndicatorProgress } from '@ohif/ui-next';

/**
 * Blocking loading overlay shown while a saved viewer state is being restored.
 *
 * Mounted imperatively by `StatePersistenceService` (via `createRoot`) as a
 * fixed, full-width layer that fills the area *below* the 52px toolbar — the
 * exact same region the viewer's own boot loading covers — so it is visually
 * identical to the boot loading instead of a small centered modal popup. The
 * toolbar stays visible above it.
 *
 * The visual is OHIF's standard loading indicator (`ui.loadingIndicatorProgress`
 * — the same component the viewer's own boot loading renders), filling the area
 * with the app background. `LoadingIndicator` can be overridden (the service
 * resolves it from the customization service) so deployments with a custom
 * loader keep their brand.
 *
 * `message` is optional: without it the overlay renders the exact same spinner
 * as the boot loading, so the two loadings merge into one continuous indicator
 * with no flash of the default layout between them. Once a saved record is
 * confirmed, the service re-renders with a message to tell the user their
 * state is being restored.
 */
function RestoreLoadingOverlay({ LoadingIndicator = LoadingIndicatorProgress, message = null }) {
  return (
    <div className="bg-background fixed inset-x-0 top-[50px] bottom-0 z-50">
      <LoadingIndicator
        className="bg-background h-full w-full"
        textBlock={message ? <p className="text-muted-foreground text-sm">{message}</p> : null}
      />
    </div>
  );
}

export default RestoreLoadingOverlay;
