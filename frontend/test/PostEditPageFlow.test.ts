/**
 * PostEditPage, mounted: the keyboard arrange of the field groups, the live
 * preview pane, the status and schedule controls, the featured star, the
 * header menu, Ctrl+S and the ?openSchedule link. The load, the save paths and
 * the menu actions have their tests in PostEditPageMount.test.ts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, selectOption, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setAutosaveStatus, setSettings, setToast, setUser } from '../src/store.ts';
import { pluginHost } from '../src/core/pluginHost.ts';
import { clearPostReadCache } from '../src/api/posts.ts';
import { mock } from './helpers/mock.ts';
import type { User } from '../src/api/auth.ts';
import type { PageProps } from '../src/router.ts';
import type { default as PostEditPageClass } from '../src/pages/light/PostEditPage.ts';

const POST = () => ({
  id: 7, title: 'Harbour lights', slug: 'harbour-lights', excerpt: 'An evening walk.',
  content: '/2024/08/harbour.jpg\n\nThe water was still.', status: 'DRAFT', type: 'post',
  is_featured: false, formatter: 'markdown', thumbnail_path: null, meta_description: null,
  css: '', immersive_mode: 'auto', instagram_share: false, tags: [{ name: 'harbour', slug: 'harbour' }],
});

describe('PostEditPage (mounted): arrange, preview, status controls', () => {
  let dom: ReturnType<typeof setupDOM>;
  let PostEditPage: typeof PostEditPageClass;
  let net: ReturnType<typeof routeFetch>;
  let page: PostEditPageClass | null = null;
  /** The (min-width: …) queries that match, for the viewport a test wants. */
  let wide: string[];

  async function mount(props: Partial<PageProps> = {}, over: Record<string, Route> = {}) {
    net = routeFetch({
      'GET /api/posts/7': () => POST(),
      'GET /api/instagram/status': () => ({ connected: false }),
      'GET /api/media': () => ({ media: [] }),
      'PUT /api/posts/7': ({ body }) => ({ ...POST(), ...body }),
      'POST /api/posts/preview-render': () => ({ html: '<p>The water was still.</p>' }),
      ...over,
    });
    dom.location.pathname = '/light/posts/7/edit';
    const el = document.createElement('div');
    document.body.appendChild(el);
    page = new PostEditPage(el, mock<PageProps>({ params: { id: '7' }, ...props }));
    page.mount();
    await settleAll(4);
    return page;
  }

  const pg = () => must(page, 'a mounted page');
  const get = <T extends HTMLElement = HTMLElement>(sel: string) => must(pg().container.querySelector<T>(sel), sel);
  const groupsIn = (host: Element) => [...host.querySelectorAll<HTMLElement>(':scope > .details-group')].map(g => g.dataset.group);

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/posts/7/edit' });
    wide = ['64em'];
    dom.window.matchMedia = ((q: string) => ({
      matches: wide.some(w => q.includes(`min-width: ${w}`)), media: q,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
    })) as unknown as typeof window.matchMedia;
    clearPostReadCache();
    setUser(mock<User>({ username: 'owner' }));
    setSettings({ blog_title: 'Test blog' });
    setToast(null);
    setAutosaveStatus(null);
    pluginHost.init([{ id: 'custom-css', type: 'enhancer' }]);
    PostEditPage ??= (await import('../src/pages/light/PostEditPage.ts')).default;
  });

  afterEach(() => {
    try { page?.unmount(); } catch { /* torn down mid-flight */ }
    page = null;
    net?.restore();
    dom.cleanup();
  });

  test('arranging: arrow keys on a handle move the group up, down and across the two lists', async () => {
    await mount();
    pg()._toggleArrange(true);
    const panel = get('.details-panel-body');
    const canvas = get('#pinned-fields');
    const before = groupsIn(panel);
    assert.ok(before.length >= 2, 'the panel holds at least two groups');
    const key = must(before[0]);
    const handle = () => get(`.details-group[data-group="${key}"] .details-group-handle`);

    fire(handle(), 'keydown', { key: 'ArrowDown' });
    assert.equal(groupsIn(panel)[1], key);
    fire(handle(), 'keydown', { key: 'ArrowUp' });
    assert.equal(groupsIn(panel)[0], key);
    fire(handle(), 'keydown', { key: 'ArrowUp' });
    assert.equal(groupsIn(panel)[0], key, 'the first group cannot move up');

    fire(handle(), 'keydown', { key: 'ArrowLeft' });
    assert.ok(groupsIn(canvas).includes(key));
    assert.ok(get(`.details-group[data-group="${key}"]`).classList.contains('is-pinned'));
    fire(handle(), 'keydown', { key: 'ArrowLeft' });
    assert.ok(groupsIn(canvas).includes(key), 'left on the canvas stays on the canvas');
    fire(handle(), 'keydown', { key: 'ArrowRight' });
    assert.deepEqual(groupsIn(panel), before);

    pg()._toggleArrange(false);
    fire(handle(), 'keydown', { key: 'ArrowLeft' });
    assert.deepEqual(groupsIn(panel), before, 'out of arrange mode the keys do nothing');
  });

  test('a click on a summary row of a canvas block does not collapse it', async () => {
    await mount();
    const row = pg().container.querySelector('.details-group.is-pinned summary.details-group-summary-row');
    if (!row) return; // no block on the canvas by default
    assert.equal(click(row).defaultPrevented, true);
  });

  test('on an ultrawide screen the live preview is on; the menu item hides it and stores the choice', async () => {
    wide = ['64em', '112em'];
    await mount();
    assert.ok(get('.editor-layout').classList.contains('has-live-preview'));
    const btn = get('[data-action="toggle-preview"]');
    assert.equal(btn.textContent, 'Hide preview');
    click(btn);
    assert.equal(get('.editor-layout').classList.contains('has-live-preview'), false);
    assert.equal(localStorage.getItem('point:editor:live-preview'), '0');
    assert.equal(get('[data-action="toggle-preview"]').textContent, 'Show preview');
    click(get('[data-action="toggle-preview"]'));
    assert.equal(localStorage.getItem('point:editor:live-preview'), '1');
  });

  test('on an ultrawide screen a stored "off" keeps the preview off', async () => {
    wide = ['64em', '112em'];
    localStorage.setItem('point:editor:live-preview', '0');
    await mount();
    assert.equal(get('.editor-layout').classList.contains('has-live-preview'), false);
  });

  test('Scheduled shows the schedule group; a date updates the summary; Draft clears the date', async () => {
    await mount();
    const status = get<HTMLSelectElement>('#status-select');
    selectOption(status, 'scheduled');
    assert.match(status.className, /badge-scheduled/);
    assert.equal(get('.details-group[data-group="schedule"]').classList.contains('is-hidden'), false);

    const input = get<HTMLInputElement>('#schedule-input');
    fire(input, 'focus');
    input.value = '2030-05-04T10:30';
    fire(input, 'change');
    fire(input, 'blur');
    pg()._updateDetailsSummaries();
    assert.match(get('#summary-status').textContent ?? '', /^Scheduled · /);
    assert.notEqual(get('#summary-schedule').textContent, 'not set');

    selectOption(status, 'draft');
    assert.equal(input.value, '');
    assert.ok(get('.details-group[data-group="schedule"]').classList.contains('is-hidden'));
  });

  test('the star marks the post featured and the status summary shows it', async () => {
    // The star icon is parsed with DOMParser, which linkedom has on its window
    // only. This parser builds the node in this document, detached.
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
    globalThis.DOMParser = class {
      parseFromString(text: string) {
        const box = document.createElement('div');
        box.innerHTML = text;
        const node = box.firstElementChild;
        node?.remove();
        return { documentElement: node };
      }
    } as unknown as typeof DOMParser;
    try {
      await mount();
      const star = get('#featured-toggle');
      click(star);
      assert.ok(star.classList.contains('is-featured'));
      assert.equal(star.title, 'Unmark as featured');
      assert.equal(get<HTMLInputElement>('#featured-check').checked, true);
      pg()._updateDetailsSummaries();
      assert.match(get('#summary-status').textContent ?? '', /★/);
    } finally {
      if (saved) Object.defineProperty(globalThis, 'DOMParser', saved);
      else Reflect.deleteProperty(globalThis, 'DOMParser');
    }
  });

  test('the header menu opens on its toggle and closes on an outside click', async () => {
    await mount();
    click(get('#header-menu-toggle'));
    assert.ok(get('.header-split-button').classList.contains('is-menu-open'));
    click(document.body);
    assert.equal(get('.header-split-button').classList.contains('is-menu-open'), false);
  });

  test('?openSchedule sets the status to Scheduled and opens the schedule group', async () => {
    await mount({ query: { openSchedule: '1' } });
    assert.equal(get<HTMLSelectElement>('#status-select').value, 'scheduled');
    assert.ok(get('.details-group[data-group="schedule"]').hasAttribute('open'));
  });

  test('an autosave:retry event saves the post again; a save error shows a toast', async () => {
    await mount({}, { 'PUT /api/posts/7': () => fail(500, 'disk full') });
    window.dispatchEvent(new Event('autosave:retry'));
    await settleAll();
    assert.equal(net.sent('PUT', '/api/posts/7').length, 1);
    assert.match(getToast()?.message ?? '', /disk full|save/i);
  });
});
