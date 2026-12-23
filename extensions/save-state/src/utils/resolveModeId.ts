/**
 * Resolve the current mode discriminator from the URL.
 *
 * OHIF routes are `/{routeName}/{dataSourceName}` (buildModeRoutes.tsx), so the
 * first path segment is the mode's `routeName` — stable and unique per mode. It
 * is used as the storage-key discriminator instead of the mode `id`, because
 * `onModeEnter`/`onModeExit` do not receive the mode id.
 *
 * @param pathname - Defaults to `window.location.pathname`; injectable for tests.
 */
export function resolveModeId(pathname: string = getPathname()): string {
  const segments = pathname.split('/').filter(Boolean);
  return segments[0] ?? '';
}

function getPathname(): string {
  if (typeof window !== 'undefined' && window.location) {
    return window.location.pathname;
  }
  return '';
}
