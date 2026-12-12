import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

/**
 * Appearance. Read synchronously at startup so every StyleSheet is created with the right
 * colours (screens build their styles once, at load). Light only for now, see below.
 */
export type ThemePreference = 'light' | 'dark';
export type ColorSchemeName = ThemePreference;

const KEY = 'weyro_theme';

/**
 * Weyro is light only (decided 2026-12-10). The dark palette stays in colors.ts, unused, so a Dark
 * option could return later; until then any saved choice (e.g. 'dark' from testing) is ignored.
 */
export function readThemePreference(): ThemePreference {
  return 'light';
}

export function parseThemePreference(_value: string | null | undefined): ThemePreference {
  return 'light';
}

export function resolveColorScheme(preference: ThemePreference): ColorSchemeName {
  return preference;
}

export async function saveThemePreference(preference: ThemePreference): Promise<void> {
  if (Platform.OS === 'web') {
    globalThis.localStorage?.setItem(KEY, preference);
    return;
  }
  await SecureStore.setItemAsync(KEY, preference);
}
