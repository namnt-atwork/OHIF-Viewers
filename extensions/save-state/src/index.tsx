import { id } from './id';
import StatePersistenceService from './services/StatePersistenceService';

let restoreSubscription: { unsubscribe: () => void } | null = null;

/**
 * The `@ohif/extension-save-state` extension object.
 *
 * - `preRegistration` registers {@link StatePersistenceService} (the extension
 *   contract has no `getServicesModule` — see ExtensionManager.ts:42-55).
 * - `onModeEnter` schedules a restore once the hanging protocol has built the
 *   grid (`viewportGridService.EVENTS.VIEWPORTS_READY`).
 * - `onModeExit` performs a best-effort capture flush.
 */
export default {
  id,

  preRegistration({ servicesManager }) {
    servicesManager.registerService(StatePersistenceService.REGISTRATION);
  },

  onModeEnter({ servicesManager }) {
    const { statePersistenceService, viewportGridService } = servicesManager.services;
    if (!statePersistenceService || !viewportGridService?.subscribe) {
      return;
    }

    // Show the restore overlay immediately (as a text-less bridge) so it
    // seamlessly continues the viewer's boot loading instead of flashing the
    // default layout in the gap between the boot loading hiding
    // (PROTOCOL_CHANGED) and restore() applying (VIEWPORTS_READY). restore()
    // dismisses it when there is nothing to restore.
    statePersistenceService.showRestoreLoading();

    // Apply-once: VIEWPORTS_READY fires after the HP builds the grid. Unsubscribe
    // on the first fire so a restore-triggered setLayout cannot re-enter.
    let restored = false;
    restoreSubscription = viewportGridService.subscribe(
      viewportGridService.EVENTS.VIEWPORTS_READY,
      () => {
        if (restored) {
          return;
        }
        restored = true;
        restoreSubscription?.unsubscribe();
        restoreSubscription = null;

        statePersistenceService.restore().catch(() => {
          // Fail open: any restore error leaves the default hanging protocol in place.
        });
      }
    );
  },

  onModeExit({ servicesManager }) {
    restoreSubscription?.unsubscribe();
    restoreSubscription = null;

    const { statePersistenceService } = servicesManager.services;
    // Dismiss any still-visible restore overlay (e.g. the user navigated away
    // mid-restore) so it cannot leak onto the next mode.
    statePersistenceService?.hideRestoreLoading?.();
    // Grid + display sets + measurements + tool groups + panels are still intact
    // here: their resets run as SERVICE hooks, which execute after every
    // extension hook (see plan §4). Presentation/sync/cine/segmentation are NOT
    // safe here (cornerstone's extension onModeExit clears them first) and will
    // be captured continuously in later phases.
    statePersistenceService?.capture().catch(() => {
      // Ignore write failures on exit; continuous capture is the primary path.
    });
  },
};
