import { parseThemePreference, resolveColorScheme } from '../src/theme/preference';

describe('appearance preference', () => {
  it('is light only: every saved value (light, dark, old "system", none) resolves to light', () => {
    for (const saved of ['light', 'dark', 'system', null, undefined]) {
      expect(parseThemePreference(saved)).toBe('light');
    }
    expect(resolveColorScheme('light')).toBe('light');
  });
});
