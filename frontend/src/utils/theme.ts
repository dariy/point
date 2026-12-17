import { getTheme, setTheme } from '../store.ts';

/**
 * Resolve the theme the visitor sees now: `auto` follows the OS color scheme.
 */
export function resolvedTheme(): 'dark' | 'light' {
  const current = getTheme() || 'auto';
  if (current === 'dark' || current === 'light') return current;
  const dark = typeof globalThis.matchMedia === 'function'
    && globalThis.matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? 'dark' : 'light';
}

/**
 * Flip the visible theme. `auto` is resolved first, so the first click always
 * changes the page (auto on a dark OS goes to light, not to dark).
 */
export function toggleTheme(): void {
  setTheme(resolvedTheme() === 'dark' ? 'light' : 'dark');
}
