import type { ThemePreference } from '../../shared/types.ts';

const KEY = 'abm.theme';

// The browser's own chrome (address bar on a phone) follows the page surface colour.
const CHROME_COLOR = { dark: '#161d28', light: '#ffffff' } as const;

function resolved(theme: ThemePreference): 'dark' | 'light' {
  if (theme === 'system') return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  return theme;
}

export function applyTheme(theme: ThemePreference) {
  document.documentElement.dataset.theme = theme;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.content = CHROME_COLOR[resolved(theme)];
  });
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
