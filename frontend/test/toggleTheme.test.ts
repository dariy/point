import { test, describe, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert';
import { getTheme, setTheme } from '../src/store.ts';
import { initTheme, resolvedTheme, toggleTheme, THEME_KEY } from '../src/utils/theme.ts';

const realMatchMedia = globalThis.matchMedia;
const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() { return m.size; },
    clear: () => m.clear(),
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    key: (i: number) => [...m.keys()][i] ?? null,
    removeItem: (k: string) => { m.delete(k); },
    setItem: (k: string, v: string) => { m.set(k, String(v)); },
  };
}

beforeEach(() => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: memoryStorage(), configurable: true, writable: true,
  });
  initTheme('auto');
});

afterEach(() => {
  if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage);
  else delete (globalThis as { localStorage?: Storage }).localStorage;
});

function osDark(dark: boolean) {
  globalThis.matchMedia = ((q: string) => ({
    matches: dark && q.includes('prefers-color-scheme: dark'),
    media: q,
  })) as unknown as typeof matchMedia;
}

describe('toggleTheme', () => {
  afterEach(() => {
    globalThis.matchMedia = realMatchMedia;
  });

  test('auto + dark OS -> light', () => {
    osDark(true);
    setTheme('auto');
    toggleTheme();
    assert.equal(getTheme(), 'light');
  });

  test('auto + light OS -> dark', () => {
    osDark(false);
    setTheme('auto');
    toggleTheme();
    assert.equal(getTheme(), 'dark');
  });

  test('dark -> light, light -> dark (OS ignored)', () => {
    osDark(true);
    setTheme('dark');
    toggleTheme();
    assert.equal(resolvedTheme(), 'light');
    toggleTheme();
    assert.equal(resolvedTheme(), 'dark');
  });

  test('no matchMedia: auto resolves to light -> dark', () => {
    // @ts-expect-error remove for the test
    delete globalThis.matchMedia;
    setTheme('auto');
    toggleTheme();
    assert.equal(getTheme(), 'dark');
  });
});

describe('theme persistence', () => {
  afterEach(() => {
    globalThis.matchMedia = realMatchMedia;
  });

  test('a plain visit stores nothing', () => {
    osDark(false);
    assert.equal(initTheme('dark'), 'dark');
    assert.equal(getTheme(), 'dark');
    assert.equal(localStorage.getItem(THEME_KEY), null);
  });

  test('a new default_theme applies on the next visit', () => {
    osDark(false);
    initTheme('dark');
    initTheme('light');
    assert.equal(getTheme(), 'light');
    assert.equal(localStorage.getItem(THEME_KEY), null);
  });

  test('a toggle stores the choice, and the next visit uses it', () => {
    osDark(false);
    initTheme('light');
    toggleTheme();
    assert.equal(getTheme(), 'dark');
    assert.equal(localStorage.getItem(THEME_KEY), 'dark');
    assert.equal(initTheme('light'), 'dark');
  });

  test('a toggle back to the site default clears the choice', () => {
    osDark(false);
    initTheme('light');
    toggleTheme();
    toggleTheme();
    assert.equal(getTheme(), 'light');
    assert.equal(localStorage.getItem(THEME_KEY), null);
  });

  test('default auto: toggle back to the OS theme returns to auto', () => {
    osDark(true);
    initTheme('auto');
    toggleTheme();
    assert.equal(getTheme(), 'light');
    assert.equal(localStorage.getItem(THEME_KEY), 'light');
    toggleTheme();
    assert.equal(getTheme(), 'auto');
    assert.equal(resolvedTheme(), 'dark');
    assert.equal(localStorage.getItem(THEME_KEY), null);
  });

  test('an old stored "auto" is not a choice: the site default wins', () => {
    osDark(false);
    localStorage.setItem(THEME_KEY, 'auto');
    assert.equal(initTheme('dark'), 'dark');
  });
});
