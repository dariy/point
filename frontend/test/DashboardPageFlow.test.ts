/**
 * DashboardPage, mounted on a linkedom document with a fake fetch: the load,
 * the load error, the empty site, the banners and their dismiss buttons, and
 * the health dot.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast } from '../src/store.ts';
import type { default as DashboardPageClass } from '../src/pages/light/DashboardPage.ts';

const STATS = {
  published_posts: 3, total_posts: 5, total_tags: 7, total_media: 40,
  storage_used_mb: 950, storage_quota_mb: 1000,
};

describe('DashboardPage (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let DashboardPage: typeof DashboardPageClass;
  let net: ReturnType<typeof routeFetch>;
  let page: DashboardPageClass;

  function routes(over: Record<string, Route> = {}): Record<string, Route> {
    return {
      'GET /api/system/stats': () => STATS,
      'GET /api/posts/analytics': () => ({ total_views: 120, average_views_per_post: 39.6 }),
      'GET /api/posts': ({ url }) => url.includes('status=draft')
        ? { posts: [{ id: 9, title: '', created_at: '2026-01-02T10:00:00Z' }, { id: 10, title: 'Fog', updated_at: '2026-02-03T10:00:00Z' }] }
        : { posts: [{ id: 4, title: 'Harbour', view_count: 77, status: 'published' }] },
      'GET /api/system/version': () => ({ update_available: false }),
      'GET /api/system/health/checks': () => ({ items: [] }),
      'GET /api/system/jobs': () => ({ counts: { failed: 0 }, jobs: [] }),
      ...over,
    };
  }

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch(routes(over));
    const el = document.createElement('div');
    document.body.appendChild(el);
    page = new DashboardPage(el);
    page.mount();
    await settleAll(8);
    return el;
  }

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light' });
    DashboardPage ??= (await import('../src/pages/light/DashboardPage.ts')).default;
    setToast(null);
  });

  afterEach(() => {
    page?.unmount?.();
    net?.restore();
    dom.cleanup();
  });

  test('the load fills the stats, the analytics, the top posts and the drafts', async () => {
    const el = await mount();
    const values = [...el.querySelectorAll('.stat-value')].map(v => v.textContent);
    assert.deepEqual(values, ['3', '5', '7', '40', '120', '40']);
    assert.match(must(el.querySelector('.storage-bar-fill')).className, /danger/);
    assert.match(must(el.querySelector('.post-title-link')).textContent ?? '', /Harbour/);
    const drafts = [...el.querySelectorAll('.draft-title')].map(d => d.textContent);
    assert.deepEqual(drafts, ['(Untitled)', 'Fog']);
    assert.ok(net.requests.some(r => r.url.includes('status=draft') && r.url.includes('per_page=5')));
    assert.equal(el.querySelector('[data-testid="health-dot"]'), null);
  });

  test('a quota at 75% has the warning class; no quota shows bare usage and no bar', async () => {
    let el = await mount({ 'GET /api/system/stats': () => ({ ...STATS, storage_used_mb: 750 }) });
    assert.match(must(el.querySelector('.storage-bar-fill')).className, /warning/);
    page.unmount?.(); net.restore();
    el = await mount({ 'GET /api/system/stats': () => ({ ...STATS, storage_quota_mb: 0 }) });
    assert.equal(el.querySelector('.storage-bar'), null);
    assert.match(el.textContent ?? '', /used/);
  });

  test('the optional calls fail: the page still shows the stats, with no analytics and no sidebar', async () => {
    const el = await mount({
      'GET /api/posts/analytics': () => fail(500, 'no'),
      'GET /api/posts': () => fail(500, 'no'),
    });
    assert.equal(el.querySelectorAll('.stat-card').length, 4);
    assert.equal(el.querySelector('.dashboard-sidebar'), null);
    assert.equal(el.querySelector('.post-title-link'), null);
  });

  test('a stats load error shows a toast and no stats', async () => {
    const errors: unknown[] = [];
    const saved = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      const el = await mount({ 'GET /api/system/stats': () => fail(500, 'down') });
      assert.equal(getToast()?.message, 'Could not load dashboard stats.');
      assert.equal(el.querySelector('.stat-card'), null);
      assert.equal(el.querySelector('.loading-spinner'), null);
      assert.equal(errors.length, 1);
    } finally { console.error = saved; }
  });

  test('a site with no posts shows the first-post banner; dismiss stores the choice and hides it', async () => {
    const el = await mount({ 'GET /api/system/stats': () => ({ ...STATS, published_posts: 0 }) });
    assert.ok(el.querySelector('.first-post-banner'));
    click(must(el.querySelector('#dashboard-first-post-dismiss')));
    assert.equal(el.querySelector('.first-post-banner'), null);
    assert.equal(localStorage.length, 1);
  });

  test('an update shows the version banner; dismiss stores the version and hides it', async () => {
    const el = await mount({ 'GET /api/system/version': () => ({ update_available: true, latest: '9.9.9' }) });
    assert.match(el.textContent ?? '', /Point 9\.9\.9 is available/);
    click(must(el.querySelector('#dashboard-version-dismiss')));
    assert.equal(localStorage.getItem('version_dismissed_9.9.9'), '1');
    assert.equal(el.querySelector('#dashboard-version-dismiss'), null);
  });

  test('a dismissed version shows no banner', async () => {
    localStorage.setItem('version_dismissed_9.9.9', '1');
    const el = await mount({ 'GET /api/system/version': () => ({ update_available: true, latest: '9.9.9' }) });
    assert.equal(el.querySelector('#dashboard-version-dismiss'), null);
  });

  test('a failed check shows the fail dot; failed jobs alone show the warn dot', async () => {
    let el = await mount({ 'GET /api/system/health/checks': () => ({ items: [{ key: 'backup', status: 'fail' }] }) });
    let dot = must(el.querySelector('[data-testid="health-dot"]'));
    assert.match(dot.className, /health-dot--fail/);
    assert.equal(dot.getAttribute('href'), '/light/system#health');
    page.unmount?.(); net.restore();
    el = await mount({ 'GET /api/system/jobs': () => ({ counts: { failed: 2 }, jobs: [] }) });
    dot = must(el.querySelector('[data-testid="health-dot"]'));
    assert.match(dot.className, /health-dot--warn/);
  });
});
