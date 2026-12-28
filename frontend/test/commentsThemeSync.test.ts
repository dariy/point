/**
 * themeCss — the override rule that carries the site theme into the remark42
 * iframe. remark42 reads every variable as `rgb(var(--x))`, so a value must be
 * a bare channel list, not a colour.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM } from './helpers/dom.ts';
import { themeCss } from '../src/plugins/comments/index.ts';

const COLORS: Record<string, string> = {
  '--color-primary': 'rgb(10, 20, 30)',
  '--color-primary-hover': 'rgb(40, 50, 60)',
  '--text-primary': 'rgb(1, 2, 3)',
  '--text-secondary': 'rgb(4, 5, 6)',
  '--text-muted': 'rgba(7, 8, 9, 0.5)',
  '--bg-primary': 'rgb(250, 251, 252)',
  '--border-primary': 'rgba(0, 0, 0, 0.1)',
  '--border-secondary': 'rgb(200, 201, 202)',
};

describe('comments themeCss', () => {
  let dom: ReturnType<typeof setupDOM>;
  let original: typeof globalThis.getComputedStyle;

  beforeEach(() => {
    dom = setupDOM();
    original = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((el: HTMLElement) => ({
      color: COLORS[/var\((--[\w-]+)\)/.exec(el.style.color)?.[1] ?? ''] ?? '',
    })) as typeof globalThis.getComputedStyle;
  });

  afterEach(() => {
    globalThis.getComputedStyle = original;
    dom.cleanup();
  });

  test('maps each site token to a channel list', () => {
    assert.equal(themeCss(), ':root, :root.dark{' + [
      '--primary-color:10,20,30',
      '--link-color:10,20,30',
      '--primary-brighter-color:40,50,60',
      '--link-hover-color:40,50,60',
      '--primary-text-color:1,2,3',
      '--secondary-text-color:4,5,6',
      '--lighter-text-color:7,8,9',
      '--primary-background-color:250,251,252',
      '--line-color:0,0,0,0.1',
      '--line-brighter-color:200,201,202',
    ].join(';') + '}');
  });

  test('leaves the probe element out of the document', () => {
    const before = document.body.children.length;
    themeCss();
    assert.equal(document.body.children.length, before);
  });
});
