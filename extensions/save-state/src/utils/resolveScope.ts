/**
 * Resolve a stable per-user scope key for storage namespacing.
 *
 * Preference order matches the plan (§2 / §5):
 *  1. OIDC `profile.sub` (stable subject identifier)
 *  2. `profile.preferred_username`
 *  3. `''` (unauthenticated)
 */
export interface ScopeUser {
  profile?: {
    sub?: string;
    preferred_username?: string;
  };
}

export function resolveScope(user: ScopeUser | null | undefined): string {
  return user?.profile?.sub ?? user?.profile?.preferred_username ?? '';
}
