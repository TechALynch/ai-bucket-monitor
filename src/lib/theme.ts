import type { ThemePreference } from '../../shared/types.ts';

const KEY = 'abm.theme';

export function applyTheme(theme: ThemePreference) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    /* storage unavailable */
  }
}

export function initialTheme(): ThemePreference {
  try {
    const t = localStorage.getItem(KEY);
    if (t === 'dark' || t === 'light' || t === 'system') return t;
  } catch {
    /* storage unavailable */
  }
  return 'dark';
}
