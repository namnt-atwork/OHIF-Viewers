// Manual mock for the `@ohif/ui-next` barrel used by the save-state service
// tests. `RestoreLoadingOverlay` only needs `LoadingIndicatorProgress` as its
// fallback loader; importing the real barrel would babel-transform the entire
// UI library, whose `Clipboard.tsx` trips a `@babel/plugin-transform-regenerator`
// bug in this repo's Jest setup. Stub the one export the overlay uses.
module.exports = {
  LoadingIndicatorProgress: () => null,
};
