import { getTheme, setTheme } from '../store.ts';

/** localStorage key. It holds only a theme the visitor chose with a toggle. */
export const THEME_KEY = 'theme';

type Theme = 'auto' | 'dark' | 'light';

let siteDefault: Theme = 'auto';

function normalize(theme: string | null | undefined): Theme {
  return theme === 'dark' || theme === 'light' ? theme : 'auto';
}

function resolve(theme: string | null | undefined): 'dark' | 'light' {
  const t = normalize(theme);
  if (t !== 'auto') return t;
  const dark = typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'dark' : 'light';
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // storage disabled (privacy mode, sandboxed iframe)
  }
}

/**
 * Resolve the theme the visitor sees now: `auto` follows the OS color scheme.
 */
export function resolvedTheme(): 'dark' | 'light' {
  return resolve(getTheme());
}

/**
 * Apply the start theme: the visitor's stored choice, else the site default.
 * Nothing is written to localStorage here — a site default is not a choice,
 * so a later change of `default_theme` reaches returning visitors.
 */
export function initTheme(defaultTheme: string | null | undefined): Theme {
  siteDefault = normalize(defaultTheme);
  const saved = storage()?.getItem(THEME_KEY);
  const theme = saved === 'dark' || saved === 'light' ? saved : siteDefault;
  setTheme(theme);
  return theme;
}

/**
 * Flip the visible theme. `auto` is resolved first, so the first click always
 * changes the page (auto on a dark OS goes to light, not to dark).
 *
 * The flip is the visitor's choice, so it is stored — except when the new
 * theme looks the same as the site default. Then the stored choice is removed
 * and the site default (which can be `auto`) is set again. This is how a
 * visitor gets back to `auto`: flip back to what the site shows by default.
 */
export function toggleTheme(): void {
  const next = resolvedTheme() === 'dark' ? 'light' : 'dark';
  const store = storage();
  if (resolve(siteDefault) === next) {
    store?.removeItem(THEME_KEY);
    setTheme(siteDefault);
  } else {
    store?.setItem(THEME_KEY, next);
    setTheme(next);
  }
}
