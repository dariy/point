/**
 * SystemPage, mounted on a linkedom document with a fake fetch: the load, the
 * load error, and each button that sends a request (cache, map coords, link
 * audit, checks, rebuild, retry job, clear failed jobs). The markup of the
 * Health section has its own test in systemHealthSection.test.ts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast } from '../src/store.ts';
import type { default as SystemPageClass } from '../src/pages/light/SystemPage.ts';

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

const CHECKS = {
  checked_at: hoursAgo(1), duration_ms: 3, status: 'warn',
  items: [{ key: 'derivatives', status: 'warn', count: 2, ids: [5, 6] }],
};
const FAILED_JOBS = {
  counts: { queued: 0, running: 0, failed: 1, done: 0 },
  jobs: [{ id: 42, kind: 'video_transcode', state: 'failed', attempts: 3, max_attempts: 3, next_run_at: '', last_error: 'ffmpeg exited 1' }],
};

describe('SystemPage (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let SystemPage: typeof SystemPageClass;
  let net: ReturnType<typeof routeFetch>;
  let page: SystemPageClass;

  function routes(over: Record<string, Route> = {}): Record<string, Route> {
    return {
      'GET /api/system/migrations': () => [{ name: '001_init', applied_at: hoursAgo(10) }, { name: '002_next' }],
      'GET /api/system/disk': () => ({ total: 100, free: 5, used: 95 }),
      'GET /api/system/health': () => ({
        degraded: 1, uptime: 600,
        tasks: [
          { name: 'backup', healthy: false, last_error: 'disk full', last_run: hoursAgo(2), last_success: hoursAgo(50), failures: 2, runs: 9 },
          { name: 'sitemap', healthy: true, last_run: new Date(Date.now() - 30_000).toISOString(), last_success: 'not a date' },
        ],
      }),
      'GET /api/system/health/checks': () => CHECKS,
      'GET /api/system/jobs': () => FAILED_JOBS,
      'GET /api/system/photo-library/status': () => ({ configured: true, path: '/srv/photos' }),
      ...over,
    };
  }

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch(routes(over));
    const el = document.createElement('div');
    document.body.appendChild(el);
    page = new SystemPage(el);
    page.mount();
    await settleAll(8);
    return el;
  }

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/system' });
    SystemPage ??= (await import('../src/pages/light/SystemPage.ts')).default;
    setToast(null);
  });

  afterEach(() => {
    page?.unmount?.();
    net?.restore();
    dom.cleanup();
  });

  test('the load renders the migrations, the disk, the jobs, the background tasks and the photo library', async () => {
    const el = await mount();
    assert.match(el.textContent ?? '', /001_init/);
    assert.match(el.textContent ?? '', /Pending/);
    assert.match(must(el.querySelector('.storage-bar-fill')).className, /danger/);
    assert.match(el.textContent ?? '', /1 job failing\./);
    assert.match(el.textContent ?? '', /disk full/);
    assert.match(el.textContent ?? '', /2h ago/);
    assert.match(el.textContent ?? '', /2d ago/);
    assert.match(must(el.querySelector('[data-testid="photo-library-status"]')).textContent ?? '', /\/srv\/photos/);
  });

  test('a load error shows the message in place of the page', async () => {
    const saved = console.error;
    console.error = () => {};
    try {
      const el = await mount({ 'GET /api/system/migrations': () => fail(500, 'database locked') });
      assert.equal(must(el.querySelector('.error-state')).textContent, 'Could not load system information: database locked');
      assert.equal(el.querySelector('#clear-cache-btn'), null);
    } finally { console.error = saved; }
  });

  test('the optional calls fail: the page loads with no task table and no photo library', async () => {
    const el = await mount({
      'GET /api/system/health': () => fail(404, 'no'),
      'GET /api/system/health/checks': () => fail(500, 'no'),
      'GET /api/system/jobs': () => fail(500, 'no'),
      'GET /api/system/photo-library/status': () => fail(404, 'no'),
    });
    assert.match(el.textContent ?? '', /The site checks are not available\./);
    assert.equal(el.querySelector('[data-testid="photo-library-status"]'), null);
  });

  test('Clear Image Cache posts ?pattern=all and shows a toast', async () => {
    const el = await mount({ 'POST /api/system/cache/clear': () => ({ status: 'ok' }) });
    click(must(el.querySelector('#clear-cache-btn')));
    await settleAll();
    const sent = net.sent('POST', '/api/system/cache/clear');
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /pattern=all/);
    assert.equal(getToast()?.message, 'Cache cleared.');
  });

  test('Clear Image Cache: a server error shows its message', async () => {
    const el = await mount({ 'POST /api/system/cache/clear': () => fail(500, 'cache busy') });
    click(must(el.querySelector('#clear-cache-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'cache busy');
  });

  test('Update Map Coords posts and shows the count; a failure shows a toast', async () => {
    let el = await mount({ 'POST /api/system/map/update-coords': () => ({ updated_count: 12 }) });
    click(must(el.querySelector('#update-coords-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/map/update-coords').length, 1);
    assert.match(el.textContent ?? '', /Updated 12 media files\./);
    page.unmount?.(); net.restore();

    el = await mount({ 'POST /api/system/map/update-coords': () => fail(500, 'exif broke') });
    click(must(el.querySelector('#update-coords-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'exif broke');
    assert.equal(must(el.querySelector<HTMLButtonElement>('#update-coords-btn')).hasAttribute('disabled'), false);
  });

  test('Check Internal Links lists the broken links; no issues shows the success line', async () => {
    let el = await mount({
      'GET /api/system/audit/post-links': () => ({
        scanned: 8,
        issues: [{ source_id: 3, source_slug: 'a', source_title: '', target_slug: 'gone', reason: 'missing' }],
      }),
    });
    click(must(el.querySelector('#audit-links-btn')));
    await settleAll();
    assert.match(el.textContent ?? '', /1 broken link found \(checked 8 public posts\)/);
    assert.equal(must(el.querySelector('a[href="/light/posts/3/edit"]')).textContent, 'a');
    page.unmount?.(); net.restore();

    el = await mount({ 'GET /api/system/audit/post-links': () => ({ scanned: 8, issues: [] }) });
    click(must(el.querySelector('#audit-links-btn')));
    await settleAll();
    assert.match(el.textContent ?? '', /No broken internal links — checked 8 public posts\./);
  });

  test('Check Internal Links: a failure shows a toast', async () => {
    const el = await mount({ 'GET /api/system/audit/post-links': () => fail(500, 'scan failed') });
    click(must(el.querySelector('#audit-links-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'scan failed');
  });

  test('Check now posts the checks and shows the new report; a failure shows a toast', async () => {
    let el = await mount({ 'POST /api/system/health/checks': () => ({ ...CHECKS, items: [] }) });
    click(must(el.querySelector('#run-health-checks-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/health/checks').length, 1);
    assert.equal(el.querySelector('#health-rebuild-btn'), null);
    page.unmount?.(); net.restore();

    el = await mount({ 'POST /api/system/health/checks': () => fail(500, 'busy') });
    click(must(el.querySelector('#run-health-checks-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'Could not run the checks: busy');
  });

  test('Rebuild derivatives sends the listed ids, shows the result and runs the checks again', async () => {
    const el = await mount({
      'POST /api/media/derivatives/rebuild': () => ({ rebuilt: 1, video_jobs: 1, failed: [6] }),
      'POST /api/system/health/checks': () => CHECKS,
    });
    click(must(el.querySelector('#health-rebuild-btn')));
    await settleAll();
    const sent = net.sent('POST', '/api/media/derivatives/rebuild');
    assert.deepEqual(sent[0].body, { ids: [5, 6] });
    assert.deepEqual(getToast(), { message: 'Rebuilt 1, queued 1 video job, 1 failed.', type: 'error' });
    assert.equal(net.sent('POST', '/api/system/health/checks').length, 1);
  });

  test('Rebuild derivatives: a failure shows a toast', async () => {
    const el = await mount({ 'POST /api/media/derivatives/rebuild': () => fail(500, 'no disk') });
    click(must(el.querySelector('#health-rebuild-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'Could not rebuild the derivatives: no disk');
  });

  test('Retry job posts the retry and reloads the jobs; a failure shows a toast', async () => {
    let el = await mount({ 'POST /api/system/jobs/42/retry': () => ({ status: 'queued' }) });
    click(must(el.querySelector('[data-retry-job="42"]')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/jobs/42/retry').length, 1);
    assert.equal(getToast()?.message, 'Job queued again.');
    assert.equal(net.sent('GET', '/api/system/jobs').length, 2);
    page.unmount?.(); net.restore();

    el = await mount({ 'POST /api/system/jobs/42/retry': () => fail(409, 'running') });
    click(must(el.querySelector('[data-retry-job="42"]')));
    await settleAll();
    assert.equal(getToast()?.message, 'Could not retry job: running');
  });

  test('Clear failed asks first; cancel sends nothing, confirm posts and reloads the jobs', async () => {
    const el = await mount({ 'POST /api/system/jobs/clear-failed': () => ({ deleted: 1 }) });
    click(must(el.querySelector('#clear-failed-jobs-btn')));
    assert.match(document.body.textContent ?? '', /Remove 1 failed job\?/);
    click(must(document.querySelector('#confirm-cancel-btn')));
    assert.equal(document.querySelector('#confirm-ok-btn'), null);
    assert.equal(net.sent('POST', '/api/system/jobs/clear-failed').length, 0);

    click(must(el.querySelector('#clear-failed-jobs-btn')));
    click(must(document.querySelector('#confirm-ok-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/jobs/clear-failed').length, 1);
    assert.equal(getToast()?.message, 'Removed 1 failed job.');
  });

  test('Clear failed: a failure shows a toast', async () => {
    const el = await mount({ 'POST /api/system/jobs/clear-failed': () => fail(500, 'locked') });
    click(must(el.querySelector('#clear-failed-jobs-btn')));
    click(must(document.querySelector('#confirm-ok-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'Could not clear failed jobs: locked');
  });

  test('the migrations card opens on click and on Enter, and closes again', async () => {
    const el = await mount();
    const header = must(el.querySelector<HTMLElement>('[data-collapsible="migrations"] .card-header'));
    const card = must(el.querySelector('[data-collapsible="migrations"]'));
    assert.ok(card.classList.contains('collapsed'));
    click(header);
    assert.equal(card.classList.contains('collapsed'), false);
    assert.equal(header.getAttribute('aria-expanded'), 'true');
    fire(header, 'keydown', { key: 'Enter' });
    assert.ok(card.classList.contains('collapsed'));
    assert.equal(header.getAttribute('aria-expanded'), 'false');
  });

  test('#health in the URL scrolls to the Health section one time', async () => {
    dom.location.hash = '#health';
    let scrolls = 0;
    const proto = Object.getPrototypeOf(document.createElement('section'));
    const savedScroll = proto.scrollIntoView;
    proto.scrollIntoView = () => { scrolls++; };
    try {
      await mount();
      page.setState({});
      assert.equal(scrolls, 1);
    } finally { proto.scrollIntoView = savedScroll; }
  });

  test('a queued job shows a coarse time to its next run', async () => {
    const inSecs = (s: number) => new Date(Date.now() + s * 1000).toISOString();
    const queued = (id: number, next_run_at: string) =>
      ({ id, kind: 'video_poster', state: 'queued', attempts: 0, max_attempts: 3, next_run_at });
    const el = await mount({
      'GET /api/system/jobs': () => ({
        counts: { queued: 7, running: 0, failed: 0, done: 0 },
        jobs: [queued(1, ''), queued(2, 'nope'), queued(3, inSecs(-5)), queued(4, inSecs(30)),
          queued(5, inSecs(600)), queued(6, inSecs(7200)), queued(7, inSecs(3 * 86400))],
      }),
    });
    const next = [...el.querySelectorAll('tr')]
      .filter(r => /video_poster/.test(r.textContent ?? ''))
      .map(r => r.querySelectorAll('td')[3]?.textContent);
    assert.deepEqual(next, ['—', '—', 'now', 'in 30s', 'in 10m', 'in 2h', 'in 3d']);
  });
});
