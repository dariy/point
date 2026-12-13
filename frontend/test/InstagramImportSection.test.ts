/**
 * InstagramImportSection, mounted on a linkedom document with a fake fetch:
 * the not-connected hint, the last-run summary, start and poll of an import,
 * the toast at its end, and the server message when the start is refused.
 */
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, click, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast } from '../src/store.ts';
import { InstagramImportSection } from '../src/components/light/sections/InstagramImportSection.ts';

const toast = () => getToast() as { message?: string; type?: string } | null;
const LAST = { running: false, imported: 3, skipped: 1, errors: 0, finished_at: '2026-11-20T10:00:00Z', error: 'token expired', messages: ['post 12: no media'] };

describe('InstagramImportSection (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch>;
  let root: HTMLElement;
  let section: InstagramImportSection;

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch({
      'GET /api/instagram/status': () => ({ connected: true }),
      'GET /api/instagram/import/status': () => LAST,
      ...over,
    });
    section = new InstagramImportSection(root);
    section.mount();
    assert.ok(root.querySelector('.loading-spinner'), 'a spinner shows while it loads');
    await settleAll();
  }

  beforeEach(() => {
    dom = setupDOM();
    setToast(null);
    mock.timers.enable({ apis: ['setInterval'] });
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    section?.unmount();
    mock.timers.reset();
    net?.restore();
    setToast(null);
    dom.cleanup();
  });

  test('not connected: a hint and no import button', async () => {
    await mount({ 'GET /api/instagram/status': () => ({ connected: false }) });
    assert.match(root.textContent ?? '', /Connect Instagram above/);
    assert.ok(root.querySelector('#ig-import-btn') === null);
    assert.equal(net.sent('GET', '/api/instagram/import/status').length, 0);
  });

  test('a failed status check counts as not connected', async () => {
    await mount({ 'GET /api/instagram/status': () => fail(500, 'down') });
    assert.match(root.textContent ?? '', /Connect Instagram above/);
  });

  test('connected: the last run, its error and its messages', async () => {
    await mount();
    const text = root.textContent ?? '';
    assert.match(text, /Imported: 3 · Skipped: 1 · Errors: 0 · Last run:/);
    assert.match(must(root.querySelector('.system-msg.error')).textContent ?? '', /token expired/);
    assert.match(must(root.querySelector('.ig-import-details summary')).textContent ?? '', /^1 message$/);
    assert.equal(must(root.querySelector<HTMLButtonElement>('#ig-import-btn')).disabled, false);
  });

  test('no import yet: the button and no summary', async () => {
    await mount({ 'GET /api/instagram/import/status': () => fail(404, 'none') });
    assert.ok(root.querySelector('#ig-import-btn'));
    assert.ok(root.querySelector('.system-msg') === null);
  });

  test('Import starts the run, polls the progress, and says when it is done', async () => {
    let status: Record<string, unknown> = { running: true, progress: { done: 1, total: 4, imported: 1, skipped: 0, errors: 0 } };
    await mount({
      'GET /api/instagram/import/status': () => status,
      'POST /api/instagram/import': () => ({ status: 'started' }),
    });
    // The load saw a running import: the poll started at once, and the button waits.
    assert.equal(must(root.querySelector<HTMLButtonElement>('#ig-import-btn')).disabled, true);
    assert.match(root.textContent ?? '', /Importing…/);
    mock.timers.tick(2500);
    await settleAll();
    assert.equal(must(root.querySelector<HTMLElement>('.progress-fill')).style.width, '25%');
    assert.match(root.textContent ?? '', /1\/4 — imported: 1, skipped: 0, errors: 0/);

    status = { running: false, imported: 4, skipped: 0, errors: 0, messages: ['a', 'b'] };
    mock.timers.tick(2500);
    await settleAll();
    assert.deepEqual(toast(), { message: 'Import done: 4 imported, 0 skipped.', type: 'success' });
    assert.equal(section._pollTimer, null, 'the poll stops');
    assert.match(must(root.querySelector('.ig-import-details summary')).textContent ?? '', /^2 messages$/);

    click(must(root.querySelector<HTMLElement>('#ig-import-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/instagram/import').length, 1);
    assert.ok(section._pollTimer, 'a started import polls');
  });

  test('a poll error is ignored, and a run with nothing imported ends with no toast', async () => {
    let reply: () => unknown = () => fail(500, 'flaky');
    await mount({
      'GET /api/instagram/import/status': () => ({ running: false }),
      'POST /api/instagram/import': () => ({}),
    });
    net.restore();
    net = routeFetch({ 'GET /api/instagram/import/status': () => reply(), 'POST /api/instagram/import': () => ({}) });
    click(must(root.querySelector<HTMLElement>('#ig-import-btn')));
    await settleAll();
    mock.timers.tick(2500);
    await settleAll();
    assert.ok(section._pollTimer, 'a failed poll keeps the poll');
    reply = () => ({ running: true, progress: { done: 0, total: 0, imported: 0, skipped: 0, errors: 0 } });
    mock.timers.tick(2500);
    await settleAll();
    assert.equal(must(root.querySelector<HTMLElement>('.progress-fill')).style.width, '0%');
    reply = () => ({ running: false, imported: 0, skipped: 2 });
    mock.timers.tick(2500);
    await settleAll();
    assert.equal(toast(), null);
    assert.match(root.textContent ?? '', /Imported: 0 · Skipped: 2/);
  });

  test('a refused start shows the server message and gives the button back', async () => {
    await mount({ 'POST /api/instagram/import': () => fail(409, 'an import already runs') });
    click(must(root.querySelector<HTMLElement>('#ig-import-btn')));
    await settleAll();
    assert.deepEqual(toast(), { message: 'an import already runs', type: 'error' });
    assert.equal(must(root.querySelector<HTMLButtonElement>('#ig-import-btn')).disabled, false);
    assert.equal(section._pollTimer, null);
  });
});
