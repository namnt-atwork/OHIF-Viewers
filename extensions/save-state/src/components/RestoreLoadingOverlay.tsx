/**
 * Blocking loading overlay shown while a saved viewer state is being restored.
 *
 * Rendered through `uiModalService` (with `shouldCloseOnEsc: false` and
 * `shouldCloseOnOverlayClick: false`) so the modal's backdrop + focus trap stop
 * the user from interacting with the still-default viewer while the grid
 * re-lays and the saved presentations/measurements/UI are re-applied.
 */
function RestoreLoadingOverlay() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-col items-center justify-center gap-3 py-6"
    >
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
      <p className="text-sm text-muted-foreground">Restoring saved state…</p>
    </div>
  );
}

export default RestoreLoadingOverlay;
