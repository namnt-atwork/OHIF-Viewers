import { resolveScope } from '../utils/resolveScope';
import { resolveModeId } from '../utils/resolveModeId';

describe('resolveScope', () => {
  it('returns profile.sub when authenticated', () => {
    expect(
      resolveScope({ profile: { sub: 'user-123', preferred_username: 'jdoe' } })
    ).toBe('user-123');
  });

  it('falls back to preferred_username when sub is missing', () => {
    expect(resolveScope({ profile: { preferred_username: 'jdoe' } })).toBe('jdoe');
  });

  it('returns empty string when unauthenticated', () => {
    expect(resolveScope(null)).toBe('');
    expect(resolveScope(undefined)).toBe('');
    expect(resolveScope({})).toBe('');
    expect(resolveScope({ profile: {} })).toBe('');
  });
});

describe('resolveModeId', () => {
  it('extracts the first URL path segment (routeName)', () => {
    expect(resolveModeId('/viewer/DICOMWeb')).toBe('viewer');
    expect(resolveModeId('/basic/DICOMWeb/studies/1.2.3')).toBe('basic');
    expect(resolveModeId('/segmentation')).toBe('segmentation');
  });

  it('returns empty string for empty/root paths', () => {
    expect(resolveModeId('/')).toBe('');
    expect(resolveModeId('')).toBe('');
  });
});
