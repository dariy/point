import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert';
import { getTheme, setTheme } from '../src/store.ts';
import { toggleTheme } from '../src/utils/theme.ts';

const realMatchMedia = globalThis.matchMedia;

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
    assert.equal(getTheme(), 'light');
    toggleTheme();
    assert.equal(getTheme(), 'dark');
  });

  test('no matchMedia: auto resolves to light -> dark', () => {
    // @ts-expect-error remove for the test
    delete globalThis.matchMedia;
    setTheme('auto');
    toggleTheme();
    assert.equal(getTheme(), 'dark');
  });
});
