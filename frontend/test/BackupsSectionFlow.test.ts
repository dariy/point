/**
 * BackupsSection, mounted on a linkedom document with a fake fetch: the load
 * of the list and the schedule, the schedule controls, Create, Delete,
 * Download, Restore and Restart, the archive upload, and the swipe row. The
 * export and import flows have their own file (BackupsSectionExportImport).
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, click, fire, must, selectOption, check } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { spy } from './helpers/mock.ts';
import { getToast, setToast } from '../src/store.ts';
import { BackupsSection } from '../src/components/light/sections/BackupsSection.ts';

/** The last entry of a list; fails the test when the list is empty. */
const last = <T>(list: T[]): T => must(list[list.length - 1], 'a last entry');

const DONE = { filename: 'point_2026-12-01.tar.gz', size: 2048, created_at: '2026-12-01T10:00:00Z', sha256: 'abcdef0123456789' };
const PARTIAL = { filename: 'point_2026-12-02.tar.gz', size: 512, created_at: '2026-12-02T10:00:00Z', in_progress: true };

/**
 * Wait until `cond` is true. The password paths hash with crypto.subtle, which
 * takes longer than a few promise turns on a busy machine.
 */
async function until(cond: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise(r => setTimeout(r, 5));
  }
}

const toast = () => getToast() as { message?: string; type?: string } | null;

/** Confirm the open ConfirmDialog. */
function confirm() { click(must(document.querySelector<HTMLElement>('#confirm-ok-btn'), 'confirm button')); }
/** Type into the open PromptDialog and confirm it. */
function answer(value: string) {
  const input = must(document.querySelector<HTMLInputElement>('#prompt-input'), 'prompt input');
  input.value = value;
  click(must(document.querySelector<HTMLElement>('#prompt-ok-btn'), 'prompt ok'));
}

describe('BackupsSection (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch>;
  let section: BackupsSection | undefined;
  let root: HTMLElement;

  function routes(over: Record<string, Route> = {}): Record<string, Route> {
    return {
      'GET /api/system/backups': () => [DONE],
      'GET /api/settings': () => ({ enable_backup: 'true', backup_interval_days: '7', backup_keep: '3' }),
      'GET /api/system/health': () => ({ backup: { managed: false } }),
      'GET /api/system/export': () => ({ running: false, last: null }),
      'GET /api/system/import': () => ({ running: false, progress: null, last: null, empty: true }),
      ...over,
    };
  }

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch(routes(over));
    section = new BackupsSection(root);
    section.mount();
    await settleAll(6);
    return section;
  }

  beforeEach(() => {
    dom = setupDOM();
    setToast(null);
    root = document.createElement('div');
    document.body.appendChild(root);
  });

  afterEach(() => {
    section?.unmount();
    section = undefined;
    net?.restore();
    setToast(null);
    dom.cleanup();
  });

  test('the load renders the list row and the saved schedule', async () => {
    await mount();
    assert.match(root.textContent ?? '', /point_2026-12-01\.tar\.gz/);
    assert.match(root.textContent ?? '', /sha256 abcdef0123/);
    assert.equal(must(root.querySelector<HTMLSelectElement>('#bk-freq')).value, '7');
    assert.equal(must(root.querySelector<HTMLInputElement>('#bk-keep')).value, '3');
    assert.ok(must(root.querySelector<HTMLInputElement>('#bk-enable')).checked);
  });

  test('a managed host replaces the toggle with a hint, and a custom interval shows the day count', async () => {
    await mount({
      'GET /api/system/health': () => ({ backup: { managed: true } }),
      'GET /api/settings': () => ({ enable_backup: 'false', backup_interval_days: '5' }),
    });
    assert.ok(root.querySelector('#bk-enable') === null);
    assert.match(root.textContent ?? '', /managed by your host/);
    assert.match(root.textContent ?? '', /at least 7 when managed/);
    assert.equal(must(root.querySelector<HTMLSelectElement>('#bk-freq')).value, 'custom');
    const days = must(root.querySelector<HTMLInputElement>('#bk-freq-days'));
    assert.equal(days.value, '5');
    assert.notEqual(days.style.display, 'none');
    assert.equal(must(section).state.keep, 7, 'no saved keep: the default is 7');
  });

  test('an empty list says so', async () => {
    await mount({ 'GET /api/system/backups': () => [] });
    assert.match(root.textContent ?? '', /No backups found\./);
  });

  test('each schedule control saves the three settings', async () => {
    await mount();
    const enable = must(root.querySelector<HTMLInputElement>('#bk-enable'));
    check(enable, false);
    await settleAll();
    assert.ok(must(root.querySelector<HTMLSelectElement>('#bk-freq')).disabled, 'off: the frequency is disabled');
    let put = net.sent('PUT', '/api/settings');
    assert.deepEqual(last(put).body, { enable_backup: 'false', backup_interval_days: '7', backup_keep: '3' });
    assert.equal(toast()?.message, 'Backup settings saved.');

    check(enable, true);
    selectOption(must(root.querySelector<HTMLSelectElement>('#bk-freq')), 'custom');
    const days = must(root.querySelector<HTMLInputElement>('#bk-freq-days'));
    assert.equal(days.style.display, '', 'custom: the day count shows');
    days.value = '0';
    fire(days, 'change');
    const keep = must(root.querySelector<HTMLInputElement>('#bk-keep'));
    keep.value = 'x';
    fire(keep, 'change');
    await settleAll();
    put = net.sent('PUT', '/api/settings');
    assert.equal(put.length, 5);
    assert.deepEqual(last(put).body, { enable_backup: 'true', backup_interval_days: '1', backup_keep: '0' });
  });

  test('a refused save shows the server message', async () => {
    await mount({ 'PUT /api/settings': () => fail(400, 'keep must be a number') });
    fire(must(root.querySelector<HTMLInputElement>('#bk-keep')), 'change');
    await settleAll();
    assert.deepEqual(toast(), { message: 'keep must be a number', type: 'error' });
  });

  test('Create starts a backup and polls while the row is in progress', async () => {
    let list: unknown[] = [DONE];
    await mount({ 'GET /api/system/backups': () => list, 'POST /api/system/backup': () => { list = [PARTIAL, DONE]; return { status: 'started' }; } });
    click(must(root.querySelector<HTMLElement>('#create-backup-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/backup').length, 1);
    assert.equal(toast()?.message, 'Backup started…');
    assert.ok(root.querySelector('.backup-in-progress'), 'the in-progress row shows');
    assert.match(root.textContent ?? '', /Creating… 512 B so far/);
    assert.match(must(root.querySelector('#create-backup-btn')).textContent ?? '', /Creating…/);
    const s = must(section);
    assert.ok(s._pollTimer, 'a poll runs while a backup is in progress');

    list = [DONE];
    await s._refreshBackups();
    assert.equal(s._pollTimer, null, 'the poll stops when the backup is done');
    assert.ok(root.querySelector('.backup-in-progress') === null);
  });

  test('a list that fails during the poll keeps the last list', async () => {
    await mount();
    net.restore();
    net = routeFetch(routes({ 'GET /api/system/backups': () => fail(500, 'down') }));
    await must(section)._refreshBackups();
    assert.match(root.textContent ?? '', /point_2026-12-01/);
  });

  for (const [status, message, shown] of [[409, 'busy', 'A backup is already in progress.'], [500, 'disk full', 'disk full']] as const) {
    test(`a refused Create (${status}) shows "${shown}"`, async () => {
      await mount({ 'POST /api/system/backup': () => fail(status, message) });
      click(must(root.querySelector<HTMLElement>('#create-backup-btn')));
      await settleAll();
      assert.deepEqual(toast(), { message: shown, type: 'error' });
      assert.equal(must(section).state.creatingBackup, false);
    });
  }

  test('Delete asks, sends the delete and reloads the list', async () => {
    await mount();
    click(must(root.querySelector<HTMLElement>('.delete-backup-btn')));
    assert.match(document.body.textContent ?? '', /Delete backup "point_2026-12-01\.tar\.gz"\?/);
    confirm();
    await settleAll();
    assert.equal(net.sent('DELETE', '/api/system/backups/point_2026-12-01.tar.gz').length, 1);
    assert.equal(toast()?.message, 'Backup deleted.');
    assert.equal(net.sent('GET', '/api/system/backups').length, 2, 'the list loads again');
  });

  test('a refused Delete shows the server message', async () => {
    await mount({ 'DELETE /api/system/backups/': () => fail(404, 'no such backup') });
    click(must(root.querySelector<HTMLElement>('.delete-backup-btn')));
    confirm();
    await settleAll();
    assert.deepEqual(toast(), { message: 'no such backup', type: 'error' });
  });

  test('Download asks for the password, then clicks a link with the one-time token', async () => {
    await mount({ 'POST /api/system/backups/': () => ({ token: 'tok-1' }) });
    const clicks: string[] = [];
    const proto = Object.getPrototypeOf(document.createElement('a'));
    const savedClick = proto.click;
    proto.click = function (this: HTMLAnchorElement) { clicks.push(this.getAttribute('href') ?? ''); };
    try {
      click(must(root.querySelector<HTMLElement>('.download-backup-btn')));
      answer('secret');
      await until(() => clicks.length > 0, 'the download link click');
    } finally {
      proto.click = savedClick;
    }
    const auth = net.sent('POST', '/api/system/backups/point_2026-12-01.tar.gz/authorize-download');
    assert.equal(auth.length, 1);
    assert.match(String(Object.values(auth[0].body)[0]), /^[0-9a-f]{64}$/, 'the password goes as a sha256 hash');
    assert.deepEqual(clicks, ['/api/system/backups/point_2026-12-01.tar.gz/download?token=tok-1']);
    assert.ok(document.querySelector('a[download]') === null, 'the link is removed');
  });

  test('Download with a wrong password shows the server message; an empty password sends nothing', async () => {
    await mount({ 'POST /api/system/backups/': () => fail(403, 'wrong password') });
    click(must(root.querySelector<HTMLElement>('.download-backup-btn')));
    answer('');
    await settleAll();
    assert.equal(net.sent('POST', '/api/system/backups/').length, 0);
    click(must(root.querySelector<HTMLElement>('.download-backup-btn')));
    answer('bad');
    await until(() => toast() !== null, 'the error toast');
    assert.deepEqual(toast(), { message: 'wrong password', type: 'error' });
  });

  for (const [status, message, shown] of [[403, 'forbidden', 'Incorrect password.'], [400, 'bad archive', 'bad archive']] as const) {
    test(`a refused Restore (${status}) removes the overlay and shows "${shown}"`, async () => {
      await mount({ 'POST /api/system/backups/': () => fail(status, message) });
      click(must(root.querySelector<HTMLElement>('.restore-backup-btn')));
      answer('pw');
      assert.ok(document.querySelector('.restart-overlay'), 'the overlay goes up at once');
      await until(() => toast() !== null, 'the error toast');
      assert.ok(document.querySelector('.restart-overlay') === null);
      assert.deepEqual(toast(), { message: shown, type: 'error' });
      assert.equal(net.sent('POST', '/api/system/restart').length, 0);
    });
  }

  test('Restore schedules the restore, restarts, waits for the server and reloads', async () => {
    let up = false;
    await mount({
      'POST /api/system/backups/': () => ({ message: 'scheduled' }),
      'POST /api/system/restart': () => ({ message: 'restarting' }),
      'GET /api/system/version': () => (up ? {} : new Error('down')),
    });
    const reload = spy();
    Object.assign(location, { reload });
    click(must(root.querySelector<HTMLElement>('.restore-backup-btn')));
    answer('pw');
    await until(() => net.sent('GET', '/api/system/version').length > 0, 'the first ping');
    assert.equal(net.sent('POST', '/api/system/backups/point_2026-12-01.tar.gz/restore').length, 1);
    assert.equal(net.sent('POST', '/api/system/restart').length, 1);
    assert.equal(must(document.querySelector('.restart-overlay-text')).textContent, 'Restarting server…');
    up = true;
    await until(() => reload.calls.length > 0, 'the reload');
    assert.equal(reload.calls.length, 1, 'down then up: the page reloads');
  });

  test('Restart asks; a refused restart removes the overlay and shows the message', async () => {
    await mount({ 'POST /api/system/restart': () => fail(500, 'not allowed') });
    click(must(root.querySelector<HTMLElement>('#restart-server-btn')));
    assert.match(document.body.textContent ?? '', /Restart the server now\?/);
    confirm();
    assert.ok(document.querySelector('.restart-overlay'));
    await settleAll();
    assert.ok(document.querySelector('.restart-overlay') === null);
    assert.deepEqual(toast(), { message: 'not allowed', type: 'error' });
  });

  test('Upload archive asks, uploads with progress and reloads the list', async () => {
    await mount();
    const s = must(section);
    const saved = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    const progress: number[] = [];
    class FakeXHR {
      status = 0; responseText = ''; withCredentials = false;
      upload = { addEventListener: (_t: string, fn: (e: ProgressEvent) => void) => { this.onProgress = fn; } };
      onProgress: ((e: ProgressEvent) => void) | null = null;
      listeners: Record<string, () => void> = {};
      open() {} setRequestHeader() {}
      addEventListener(t: string, fn: () => void) { this.listeners[t] = fn; }
      send() {
        queueMicrotask(() => {
          this.onProgress?.({ lengthComputable: true, loaded: 1, total: 2 } as ProgressEvent);
          progress.push(s.state.uploadPct);
          this.status = 200; this.responseText = JSON.stringify({ message: 'Stored as point_up.tar.gz' });
          this.listeners.load?.();
        });
      }
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR;
    try {
      const input = must(root.querySelector<HTMLInputElement>('#upload-backup-input'));
      Object.defineProperty(input, 'files', { value: [new File(['x'], 'mine.tar.gz')], configurable: true });
      fire(input, 'change');
      assert.match(document.body.textContent ?? '', /Add "mine\.tar\.gz" to your backups\?/);
      confirm();
      await settleAll(8);
    } finally {
      (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = saved;
    }
    assert.deepEqual(progress, [50]);
    assert.deepEqual(toast(), { message: 'Stored as point_up.tar.gz', type: 'success' });
    assert.equal(s.state.uploading, false);
    assert.equal(net.sent('GET', '/api/system/backups').length, 2);
  });

  test('a refused upload shows the server message', async () => {
    await mount();
    const saved = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest;
    class FakeXHR {
      status = 0; responseText = ''; withCredentials = false;
      upload = { addEventListener() {} };
      listeners: Record<string, () => void> = {};
      open() {} setRequestHeader() {}
      addEventListener(t: string, fn: () => void) { this.listeners[t] = fn; }
      send() { queueMicrotask(() => { this.status = 400; this.responseText = JSON.stringify({ detail: 'not a backup archive' }); this.listeners.load?.(); }); }
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXHR;
    try {
      must(section)._handleUpload(new File(['x'], 'bad.tar.gz'));
      confirm();
      await settleAll(8);
    } finally {
      (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = saved;
    }
    assert.deepEqual(toast(), { message: 'not a backup archive', type: 'error' });
    assert.equal(must(section).state.uploading, false);
  });

  test('the swipe row opens left, closes right, snaps back, and a tap closes it', async () => {
    await mount({ 'GET /api/system/backups': () => [DONE, { ...DONE, filename: 'second.tar.gz', sha256: '' }] });
    const s = must(section);
    const [first, second] = [...root.querySelectorAll<HTMLElement>('.backup-swipe-item')];
    const content = must(first.querySelector<HTMLElement>('.backup-swipe-content'));
    const opts = (i: number) => s._itemGestures[i]._opts;

    opts(0).onSwipeMove?.(-10, 50);
    assert.equal(content.style.transform, '', 'a vertical drag is left to the drawer');
    opts(0).onSwipeMove?.(-10, 2);
    assert.equal(content.style.transform, 'translateX(0px)', 'the actions have no width here: the move clamps to 0');

    opts(0).onSwipeCommit?.('left');
    assert.ok(first.classList.contains('is-open'));
    opts(1).onSwipeCommit?.('left');
    assert.ok(second.classList.contains('is-open'));
    assert.ok(!first.classList.contains('is-open'), 'one row stays open at a time');

    opts(1).onSwipeCancel?.();
    assert.ok(second.classList.contains('is-open'), 'a cancel snaps an open row back open');
    opts(1).onTap?.(0, 0);
    assert.ok(!second.classList.contains('is-open'), 'a tap closes an open row');
    opts(1).onSwipeCommit?.('left');
    opts(1).onSwipeCommit?.('right');
    assert.ok(!second.classList.contains('is-open'));
    opts(1).onSwipeCommit?.('up');
    assert.ok(!second.classList.contains('is-open'), 'another direction snaps to the current state');
  });
});
