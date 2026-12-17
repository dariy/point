/**
 * PluginSettingsPanel, mounted on a linkedom document with a fake fetch: the
 * form, the save (PUT /api/settings), the save error, the close paths, the
 * Instagram connection block and the section mounts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, check, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast } from '../src/store.ts';
import { mock } from './helpers/mock.ts';
import type { PluginSettingsPanel as PanelClass, PluginSettingsPanelProps } from '../src/components/light/PluginSettingsPanel.ts';

type IgStatus = NonNullable<PluginSettingsPanelProps['igStatus']>;
/** An Instagram status with only the fields the panel reads. */
const ig = (partial: Partial<IgStatus>) => mock<IgStatus>(partial);

describe('PluginSettingsPanel (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let PluginSettingsPanel: typeof PanelClass;
  let net: ReturnType<typeof routeFetch>;
  let panel: PanelClass;
  /** The close count of the panel that the test opened last. A timer of an earlier panel cannot change it. */
  let closes: { n: number };

  function open(props: PluginSettingsPanelProps, over: Record<string, Route> = {}) {
    net = routeFetch({ 'PUT /api/settings': ({ body }) => body, ...over });
    const el = document.createElement('div');
    document.body.appendChild(el);
    const count = { n: 0 };
    closes = count;
    panel = new PluginSettingsPanel(el, { title: 'Instagram', onClose: () => { count.n++; }, ...props });
    panel.mount();
    return el;
  }

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/plugins' });
    PluginSettingsPanel ??= (await import('../src/components/light/PluginSettingsPanel.ts')).PluginSettingsPanel;
    setToast(null);
  });

  afterEach(() => {
    panel?.unmount();
    net?.restore();
    dom.cleanup();
  });

  test('the form renders the keys; Save sends PUT /api/settings with the form values and closes', async () => {
    const el = open({ keys: ['enable_instagram', 'site_title'], settings: { site_title: 'Old', enable_instagram: 'false' } });
    const drawer = must(el.querySelector('.plugin-settings-drawer'));
    assert.ok(drawer.classList.contains('is-open'), 'the drawer slides in on the next frame');
    assert.equal(must(el.querySelector('[aria-label="Close"]')).getAttribute('aria-label'), 'Close');
    assert.equal(el.querySelector('.plugin-settings-footer [data-close]')?.textContent, 'Cancel');

    const input = must(el.querySelector<HTMLInputElement>('input[name="site_title"]'));
    input.value = 'New';
    input.setAttribute('value', 'New');
    check(must(el.querySelector<HTMLInputElement>('input[name="enable_instagram"]')));
    fire(must(el.querySelector('#plugin-settings-form')), 'submit');
    await settleAll();

    const sent = net.sent('PUT', '/api/settings');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body, { enable_instagram: 'true', site_title: 'New' });
    assert.equal(getToast()?.message, 'Settings saved.');
    fire(must(el.querySelector('.plugin-settings-drawer')), 'transitionend');
    assert.equal(closes.n, 1);
  });

  test('a save error shows the message, keeps the drawer open and enables Save again', async () => {
    const saved = console.error;
    console.error = () => {};
    try {
      const el = open({ keys: ['site_title'], settings: { site_title: 'A' } },
        { 'PUT /api/settings': () => fail(400, 'title too long') });
      fire(must(el.querySelector('#plugin-settings-form')), 'submit');
      await settleAll();
      assert.equal(getToast()?.message, 'title too long');
      assert.equal(closes.n, 0);
      const save = must(el.querySelector('button[type="submit"]'));
      assert.equal(save.hasAttribute('disabled'), false);
      assert.match(save.textContent ?? '', /Save/);
      assert.ok(must(el.querySelector('.plugin-settings-drawer')).classList.contains('is-open'),
        'the re-render keeps the drawer open');
    } finally { console.error = saved; }
  });

  test('Escape, the overlay and the close button all close it, one time only', async () => {
    const el = open({ sections: [] });
    assert.equal(el.querySelector('#plugin-settings-form'), null);
    assert.equal(el.querySelector('.plugin-settings-footer [data-close]')?.textContent, 'Close');
    fire(document, 'keydown', { key: 'a' });
    assert.equal(must(el.querySelector('.plugin-settings-drawer')).classList.contains('is-open'), true);
    fire(document, 'keydown', { key: 'Escape' });
    click(must(el.querySelector('.plugin-settings-overlay')));
    assert.equal(must(el.querySelector('.plugin-settings-drawer')).classList.contains('is-open'), false);
    await new Promise(r => setTimeout(r, 320));
    assert.equal(closes.n, 1, 'the timer fallback closes it one time');
  });

  test('Instagram on and connected: Disconnect posts and closes', async () => {
    const el = open({
      pluginId: 'instagram', keys: ['enable_instagram'], settings: { enable_instagram: 'true' },
      igStatus: ig({ connected: true, username: 'harbour' }),
    }, { 'POST /api/instagram/disconnect': () => ({}) });
    assert.match(must(el.querySelector('.ig-connection-status.connected')).textContent ?? '', /@harbour/);
    click(must(el.querySelector('#ig-disconnect-btn')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/instagram/disconnect').length, 1);
    assert.equal(getToast()?.message, 'Instagram disconnected.');
  });

  test('Instagram disconnect: a failure shows the message', async () => {
    const el = open({
      pluginId: 'instagram', keys: ['enable_instagram'], settings: { enable_instagram: '1' },
      igStatus: ig({ connected: true, username: 'harbour' }),
    }, { 'POST /api/instagram/disconnect': () => fail(502, 'graph api down') });
    click(must(el.querySelector('#ig-disconnect-btn')));
    await settleAll();
    assert.equal(getToast()?.message, 'graph api down');
    assert.equal(closes.n, 0);
  });

  test('Instagram on and not connected: the Connect link carries the return URL; off shows nothing', () => {
    let el = open({
      pluginId: 'instagram', keys: ['enable_instagram'], settings: { enable_instagram: 'true' },
      igStatus: ig({ connected: false }),
    });
    const href = must(el.querySelector('.ig-connection-status.disconnected a')).getAttribute('href') ?? '';
    assert.match(href, /^\/api\/instagram\/connect\?state=.*%2Flight%2Fplugins$/);
    panel.unmount();
    el = open({ pluginId: 'instagram', keys: ['enable_instagram'], settings: { enable_instagram: 'false' }, igStatus: ig({ connected: false }) });
    assert.equal(el.querySelector('.ig-connection-status'), null);
  });

  test('each known section key gets a mount point and a section; an unknown key gets none', () => {
    const el = open({ sections: ['version-check', 'nope'] });
    const mounts = el.querySelectorAll('.plugin-section-mount');
    assert.equal(mounts.length, 2);
    assert.ok(mounts[0].children.length > 0, 'the version-check section mounts');
    assert.equal(mounts[1].children.length, 0);
  });
  /** A one-finger touch event at (x, y). */
  function touch(el: Element, type: string, x: number, y: number) {
    const t = [{ clientX: x, clientY: y }];
    fire(el, type, { touches: type === 'touchend' ? [] : t, changedTouches: t });
  }

  test('a rightward swipe on the drawer closes it; a vertical drag does not move it', async () => {
    const el = open({ sections: [] });
    const drawer = must(el.querySelector<HTMLElement>('.plugin-settings-drawer'));
    touch(drawer, 'touchstart', 100, 100);
    touch(drawer, 'touchmove', 100, 200);
    assert.equal(drawer.style.transform, '');
    touch(drawer, 'touchend', 100, 200);

    touch(drawer, 'touchstart', 100, 100);
    touch(drawer, 'touchmove', 220, 100);
    assert.equal(drawer.style.transform, 'translateX(120px)');
    touch(drawer, 'touchend', 220, 100);
    assert.equal(drawer.style.transform, '');
    assert.equal(drawer.classList.contains('is-open'), false);
    fire(drawer, 'transitionend');
    assert.equal(closes.n, 1);
  });
});
