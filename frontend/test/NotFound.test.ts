import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM } from './helpers/dom.ts';
import { notFoundBlock } from '../src/components/public/NotFound.ts';

// The not-found block gives a stale link a way forward: home, tags, search.
describe('notFoundBlock', () => {
  let dom: ReturnType<typeof setupDOM>;
  let navs: { path: string }[];

  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/tags/nope' });
    navs = [];
    window.addEventListener('app:navigate', (e) => navs.push((e as CustomEvent).detail));
  });

  afterEach(() => dom.cleanup());

  test('shows the message as an alert, with links to home and tags', () => {
    const el = notFoundBlock('Not found.');
    const alert = el.querySelector('[role="alert"]');
    assert.ok(alert);
    assert.strictEqual(alert.textContent, 'Not found.');
    const hrefs = [...el.querySelectorAll('a')].map(a => a.getAttribute('href'));
    assert.deepStrictEqual(hrefs, ['/', '/tags']);
    assert.ok(el.querySelector('form[role="search"] input[name="q"]'));
    assert.strictEqual(el.querySelector('h1'), null);
  });

  test('shows a heading when one is given', () => {
    const el = notFoundBlock('Page not found.', { heading: '404' });
    assert.strictEqual(el.querySelector('h1')?.textContent, '404');
  });

  test('the message is text, not HTML', () => {
    const el = notFoundBlock('<b>x</b>');
    assert.strictEqual(el.querySelector('b'), null);
  });

  test('search submits through ViewContext and drops the missing tag', () => {
    const el = notFoundBlock('Not found.');
    document.body.appendChild(el);
    const input = el.querySelector('input[name="q"]') as HTMLInputElement;
    const form = el.querySelector('form') as HTMLFormElement;
    input.value = '  harbour  ';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    assert.deepStrictEqual(navs.map(n => n.path), ['/search?q=harbour']);
  });

  test('an empty search does not navigate', () => {
    const el = notFoundBlock('Not found.');
    const form = el.querySelector('form') as HTMLFormElement;
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    assert.strictEqual(navs.length, 0);
  });
});
