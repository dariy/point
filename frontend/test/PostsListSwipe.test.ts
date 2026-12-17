/**
 * PostsListPage on a narrow screen: the post cards and their swipe-to-reveal
 * drawer (Publish, Link, Delete), the swipe-right selection, and the Undo of
 * the delete toast. The wide-screen list has its tests in PostsListPage.test.ts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setSettings, setToast, setUser } from '../src/store.ts';
import { clearPostReadCache } from '../src/api/posts.ts';
import { mock } from './helpers/mock.ts';
import type { User } from '../src/api/auth.ts';
import type { default as PostsListPageClass } from '../src/pages/light/PostsListPage.ts';

const POSTS = () => ([
  { id: 1, title: 'Harbour lights', slug: 'harbour-lights', status: 'DRAFT', type: 'post', tags: [], created_at: '2024-08-01T10:00:00Z' },
  { id: 2, title: 'Fog', slug: 'fog', status: 'DRAFT', type: 'post', tags: [], created_at: '2024-08-02T10:00:00Z' },
]);

describe('PostsListPage on a narrow screen', () => {
  let dom: ReturnType<typeof setupDOM>;
  let PostsListPage: typeof PostsListPageClass;
  let net: ReturnType<typeof routeFetch>;
  let page: PostsListPageClass | null = null;

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch({
      'GET /api/posts': () => ({ posts: POSTS(), page: 1, pages: 1, total: 2, per_page: 20 }),
      'GET /api/tags': () => ({ tags: [] }),
      'PATCH /api/posts/': ({ body }) => ({ status: String(body.status).toUpperCase(), type: 'post' }),
      'POST /api/posts/': () => ({ preview_url: 'https://example.test/p/abc', token: 'abc', expires_at: '' }),
      'DELETE /api/posts/': () => ({}),
      ...over,
    });
    const el = document.createElement('div');
    document.body.appendChild(el);
    page = new PostsListPage(el, {});
    page.mount();
    await settleAll(4);
    return el;
  }

  const cardOf = (el: Element, id: number) => must(el.querySelector<HTMLElement>(`.post-card[data-post-id="${id}"]`));

  /** A one-finger touch event at (x, y). */
  function touch(target: Element, type: string, x: number, y: number) {
    const t = [{ clientX: x, clientY: y }];
    fire(target, type, { touches: type === 'touchend' ? [] : t, changedTouches: t });
  }

  /** Give the swipe drawer of `card` a width of 120 px (the harness geometry is writable). */
  function setActionsWidth(card: HTMLElement) {
    Object.assign(must(card.querySelector<HTMLElement>('.post-card-swipe-actions')), { offsetWidth: 120 });
  }

  /** Drag `card` from x=200 to x=200+dx, then lift. */
  function swipe(card: HTMLElement, dx: number) {
    setActionsWidth(card);
    touch(card, 'touchstart', 200, 100);
    touch(card, 'touchmove', 200 + dx, 102);
    touch(card, 'touchend', 200 + dx, 102);
  }

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/posts' });
    // Only the narrow-screen query matches: the cards and their swipe drawer are live.
    const narrow = (q: string) => ({ matches: q.includes('max-width: 48em'), media: q,
      addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    dom.window.matchMedia = narrow as unknown as typeof window.matchMedia;
    clearPostReadCache();
    setUser(mock<User>({ username: 'owner' }));
    setSettings({ blog_title: 'Test blog' });
    setToast(null);
    PostsListPage ??= (await import('../src/pages/light/PostsListPage.ts')).default;
  });

  afterEach(() => {
    try { page?.unmount(); } catch { /* torn down mid-flight */ }
    page = null;
    net?.restore();
    dom.cleanup();
  });

  test('a left swipe opens the drawer; a right swipe on the open card closes it', async () => {
    const el = await mount();
    const card = cardOf(el, 1);
    swipe(card, -80);
    assert.ok(card.classList.contains('post-card--revealed'));
    assert.equal(card.style.transform, 'translateX(-120px)');

    swipe(card, 80);
    assert.equal(card.classList.contains('post-card--revealed'), false);
    assert.equal(card.style.transform, '');
  });

  test('a short swipe on the open card snaps it back open; a tap elsewhere closes it', async () => {
    const el = await mount();
    const card = cardOf(el, 1);
    swipe(card, -80);
    swipe(card, 10);
    assert.equal(card.style.transform, 'translateX(-120px)');
    click(cardOf(el, 2).querySelector('.post-card-title') ?? cardOf(el, 2));
    assert.equal(card.classList.contains('post-card--revealed'), false);
  });

  test('a drag past the left edge is damped, and touchcancel puts the card back', async () => {
    const el = await mount();
    const card = cardOf(el, 1);
    setActionsWidth(card);
    touch(card, 'touchstart', 300, 100);
    touch(card, 'touchmove', 100, 100);
    // -200 is 80 past the drawer width; 45% of the overshoot is kept.
    assert.equal(card.style.transform, 'translateX(-156px)');
    fire(card, 'touchcancel');
    assert.equal(card.style.transform, '');
  });

  test('a vertical drag does not move the card; opening a second card closes the first', async () => {
    const el = await mount();
    const first = cardOf(el, 1);
    const second = cardOf(el, 2);
    setActionsWidth(first);
    touch(first, 'touchstart', 200, 100);
    touch(first, 'touchmove', 202, 200);
    touch(first, 'touchend', 202, 200);
    assert.equal(first.style.transform, '');

    swipe(first, -80);
    swipe(second, -80);
    assert.equal(first.classList.contains('post-card--revealed'), false);
    assert.ok(second.classList.contains('post-card--revealed'));
  });

  test('a right swipe on a closed card selects it', async () => {
    const el = await mount();
    swipe(cardOf(el, 2), 80);
    assert.ok(page?.state.selectedIds.has(2));
  });

  test('Publish in the drawer sends PATCH /status and re-renders the card', async () => {
    const el = await mount();
    click(must(el.querySelector('.swipe-publish-btn[data-id="1"]')));
    await settleAll();
    const sent = net.sent('PATCH', '/api/posts/1/status');
    assert.deepEqual(sent[0].body, { status: 'published' });
    assert.equal(getToast()?.message, 'Status updated.');
    assert.equal(cardOf(el, 1).getAttribute('data-status'), 'published');
  });

  test('Link in the drawer copies the preview link; with no clipboard it shows the link', async () => {
    const el = await mount();
    const copied: string[] = [];
    Object.assign(navigator, { clipboard: { writeText: async (s: string) => { copied.push(s); } } });
    click(must(el.querySelector('.swipe-preview-btn[data-id="1"]')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/posts/1/preview').length, 1);
    assert.deepEqual(copied, ['https://example.test/p/abc']);
    assert.equal(getToast()?.message, 'Preview link copied to clipboard.');

    Object.assign(navigator, { clipboard: undefined });
    click(must(el.querySelector('.swipe-preview-btn[data-id="2"]')));
    await settleAll();
    assert.deepEqual(getToast(), { message: 'https://example.test/p/abc', type: 'info' });
  });

  test('Link: a server error shows the message', async () => {
    const el = await mount({ 'POST /api/posts/': () => fail(403, 'previews are off') });
    click(must(el.querySelector('.swipe-preview-btn[data-id="1"]')));
    await settleAll();
    assert.equal(getToast()?.message, 'previews are off');
  });

  test('Delete asks first, then moves the post to the trash; Undo restores it', async () => {
    const el = await mount();
    click(must(el.querySelector('.swipe-delete-btn[data-id="2"]')));
    assert.match(document.body.textContent ?? '', /Move "Fog" to Trash\?/);
    click(must(document.querySelector('#confirm-ok-btn')));
    await settleAll();
    assert.equal(net.sent('DELETE', '/api/posts/2').length, 1);
    const toast = must(getToast());
    assert.equal(toast.message, 'Post moved to Trash.');
    must(toast.action).onClick();
    await settleAll();
    assert.equal(net.sent('POST', '/api/posts/2/restore').length, 1);
    assert.equal(getToast()?.message, 'Post restored.');
  });

  test('Undo: a restore that fails says how many failed', async () => {
    const saved = console.error;
    console.error = () => {};
    try {
      const el = await mount({ 'POST /api/posts/': () => fail(500, 'gone') });
      click(must(el.querySelector('.swipe-delete-btn[data-id="2"]')));
      click(must(document.querySelector('#confirm-ok-btn')));
      await settleAll();
      must(must(getToast()).action).onClick();
      await settleAll();
      assert.deepEqual(getToast(), { message: '0 of 1 posts restored. 1 failed.', type: 'error' });
    } finally { console.error = saved; }
  });
});
