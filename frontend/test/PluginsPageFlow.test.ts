/**
 * PluginsPage, mounted on a linkedom document with a fake fetch: the load and
 * its error, the plugin toggle (PATCH /api/plugins/:id), the single-claim
 * radio group, the presets (apply and edit membership), the settings drawer,
 * the ?plugin= deep link, the site map and the group collapse.
 * The render-only rules have their own tests in PluginsPage.test.ts and
 * pluginsPageSlotRules.test.ts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, check, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast } from '../src/store.ts';
import { pluginHost } from '../src/core/pluginHost.ts';
import type { PluginView } from '../src/api/plugins.ts';
import type { default as PluginsPageClass } from '../src/pages/light/PluginsPage.ts';

const CATALOG = (): PluginView[] => ([
  { id: 'tags-atlas', type: 'route', slot: 'map-route', slot_rule: '0-1', enabled: true },
  { id: 'tags-map', type: 'route', slot: 'map-route', slot_rule: '0-1', enabled: false },
  { id: 'immersive', type: 'slot', slot: 'post-viewer', slot_rule: '1', enabled: true },
  { id: 'immersive-sheet', type: 'slot', slot: 'post-viewer', slot_rule: '1', enabled: false },
  { id: 'public-header', type: 'slot', slot: 'header', slot_rule: '0+', enabled: true, routes: ['/', '/tags'] },
  { id: 'search', type: 'slot', slot: 'search', slot_rule: '1', enabled: true, locked: true },
  { id: 'custom-css', type: 'enhancer', enabled: true },
  { id: 'instagram', type: 'service', enabled: true },
  { id: 'backups', type: 'service', enabled: false },
] as Omit<PluginView, 'default_enabled'>[]).map(p => ({ ...p, default_enabled: true }));

const PRESETS = { presets: { minimalistic: ['tags-atlas'], standalone: [], 'fully-featured': [] }, active: 'custom' };

describe('PluginsPage (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let PluginsPage: typeof PluginsPageClass;
  let net: ReturnType<typeof routeFetch>;
  let page: PluginsPageClass;
  let scrolls: number;

  function routes(over: Record<string, Route> = {}): Record<string, Route> {
    return {
      'GET /api/plugins': () => CATALOG(),
      'GET /api/plugins/presets': () => PRESETS,
      'PATCH /api/plugins/': ({ path, body }) => {
        const id = decodeURIComponent(path.split('/').pop() ?? '');
        return { ...CATALOG().find(p => p.id === id), enabled: body.enabled };
      },
      'GET /api/settings': () => ({ enable_instagram: 'true', instagram_client_id: 'cid' }),
      'GET /api/instagram/status': () => ({ connected: true, username: 'harbour' }),
      ...over,
    };
  }

  async function mount(over: Record<string, Route> = {}, search = '') {
    net = routeFetch(routes(over));
    dom.location.search = search;
    const el = document.createElement('div');
    document.body.appendChild(el);
    page = new PluginsPage(el);
    page.mount();
    await settleAll(6);
    return el;
  }

  const card = (el: Element, id: string) => must(el.querySelector<HTMLElement>(`.plugin-card[data-id="${id}"]`));
  const toggle = (el: Element, id: string) => must(el.querySelector<HTMLInputElement>(`.plugin-toggle[data-id="${id}"]`));

  beforeEach(async () => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/plugins' });
    // linkedom has no CSS.escape; _wireMap uses it for each row.
    globalThis.CSS ??= { escape: (s: string) => s } as typeof CSS;
    // linkedom has no scrollIntoView; _revealPlugin scrolls the row into view.
    scrolls = 0;
    Object.getPrototypeOf(document.createElement('div')).scrollIntoView = () => { scrolls++; };
    PluginsPage ??= (await import('../src/pages/light/PluginsPage.ts')).default;
    setToast(null);
  });

  afterEach(() => {
    page?.unmount();
    net?.restore();
    dom.cleanup();
  });

  test('a load error shows the message and no catalog', async () => {
    const saved = console.error;
    console.error = () => {};
    try {
      const el = await mount({ 'GET /api/plugins': () => fail(500, 'down') });
      assert.equal(must(el.querySelector('.error-state')).textContent, 'Could not load plugins.');
      assert.equal(el.querySelector('.plugin-card'), null);
    } finally { console.error = saved; }
  });

  test('an empty catalog renders the presets and no group cards', async () => {
    const el = await mount({ 'GET /api/plugins': () => [], 'GET /api/plugins/presets': () => null });
    assert.ok(el.querySelector('.plugin-presets-card'));
    assert.equal(el.querySelectorAll('.plugins-group:not(.pmap-card)').length, 0);
    assert.match(must(el.querySelector('.preset-status')).textContent ?? '', /Custom/);
  });

  test('a checkbox toggle sends PATCH with enabled=false, updates the row and the plugin host', async () => {
    const el = await mount();
    pluginHost._byId.set('public-header', { id: 'public-header' } as never);
    const input = toggle(el, 'public-header');
    check(input, false);
    assert.ok(must(el.querySelector<HTMLInputElement>('.plugin-toggle[data-id="public-header"]')).hasAttribute('disabled'),
      'the row is pending while the request runs');
    await settleAll();
    const sent = net.sent('PATCH', '/api/plugins/public-header');
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].body, { enabled: false });
    assert.equal(card(el, 'public-header').classList.contains('is-enabled'), false);
    assert.equal(pluginHost._byId.has('public-header'), false);
    assert.equal(getToast()?.message, 'Public Header disabled. Reload the public site to see the change.');
  });

  test('enabling one candidate of a single-claim slot switches its peer off and adds it to the host', async () => {
    const el = await mount();
    check(toggle(el, 'tags-map'));
    await settleAll();
    assert.deepEqual(net.sent('PATCH', '/api/plugins/tags-map')[0].body, { enabled: true });
    assert.ok(card(el, 'tags-map').classList.contains('is-enabled'));
    assert.equal(card(el, 'tags-atlas').classList.contains('is-enabled'), false);
    assert.ok(pluginHost._byId.has('tags-map'));
    assert.match(must(el.querySelector('.preset-status')).textContent ?? '', /Custom/);
  });

  test('a click on the enabled radio of an optional slot turns it off', async () => {
    const el = await mount();
    click(toggle(el, 'tags-atlas'));
    await settleAll();
    assert.deepEqual(net.sent('PATCH', '/api/plugins/tags-atlas')[0].body, { enabled: false });
  });

  test('enabling the other viewer of a required slot locks the new one in place', async () => {
    const el = await mount();
    check(toggle(el, 'immersive-sheet'));
    await settleAll();
    assert.ok(card(el, 'immersive-sheet').classList.contains('is-enabled'));
    assert.equal(card(el, 'immersive').classList.contains('is-enabled'), false);
  });

  test('a toggle error shows the message and clears the pending state', async () => {
    const el = await mount({ 'PATCH /api/plugins/': () => fail(409, 'slot needs a plugin') });
    check(toggle(el, 'public-header'), false);
    await settleAll();
    assert.equal(getToast()?.message, 'slot needs a plugin');
    assert.equal(toggle(el, 'public-header').hasAttribute('disabled'), false);
    assert.ok(card(el, 'public-header').classList.contains('is-enabled'));
  });

  test('a preset pill applies the preset; a failure shows a toast', async () => {
    let el = await mount({ 'POST /api/plugins/presets/': () => CATALOG().map(p => ({ ...p, enabled: p.id !== 'instagram' })) });
    click(must(el.querySelector('.preset-pill[data-preset="standalone"]')));
    await settleAll();
    assert.equal(net.sent('POST', '/api/plugins/presets/standalone/apply').length, 1);
    assert.match(getToast()?.message ?? '', /Applied “Standalone” preset/);
    assert.match(must(el.querySelector('.preset-status')).textContent ?? '', /Active preset: Standalone/);
    page.unmount(); net.restore();

    el = await mount({ 'POST /api/plugins/presets/': () => fail(500, 'preset broke') });
    click(must(el.querySelector('.preset-pill[data-preset="standalone"]')));
    await settleAll();
    assert.equal(getToast()?.message, 'preset broke');
  });

  test('edit mode: a pill selects the preset; ticking a row sends PUT with the new list; Done leaves edit mode', async () => {
    const el = await mount({ 'PUT /api/plugins/presets/': ({ body }) => ({ presets: { ...PRESETS.presets, standalone: body.plugins } }) });
    click(must(el.querySelector('.preset-edit-toggle')));
    assert.match(must(el.querySelector('.preset-status')).textContent ?? '', /Editing Minimalistic/);
    assert.ok(must(el.querySelector<HTMLInputElement>('.plugin-include-toggle[data-id="tags-atlas"]')).hasAttribute('checked'));

    click(must(el.querySelector('.preset-pill[data-preset="standalone"]')));
    assert.match(must(el.querySelector('.preset-status')).textContent ?? '', /Editing Standalone/);
    assert.equal(net.sent('POST', '/api/plugins/presets/').length, 0, 'a pill in edit mode applies nothing');

    check(must(el.querySelector<HTMLInputElement>('.plugin-include-toggle[data-id="backups"]')));
    await settleAll();
    assert.deepEqual(net.sent('PUT', '/api/plugins/presets/standalone')[0].body, { plugins: ['backups'] });
    check(must(el.querySelector<HTMLInputElement>('.plugin-include-toggle[data-id="backups"]')), false);
    await settleAll();
    assert.deepEqual(net.sent('PUT', '/api/plugins/presets/standalone')[1].body, { plugins: [] });

    click(must(el.querySelector('.preset-edit-toggle')));
    assert.equal(el.querySelector('.plugin-include-toggle'), null);
    assert.ok(el.querySelector('.plugin-toggle'));
  });

  test('edit mode: a membership save error shows a toast', async () => {
    const el = await mount({ 'PUT /api/plugins/presets/': () => fail(400, 'bad list') });
    click(must(el.querySelector('.preset-edit-toggle')));
    check(must(el.querySelector<HTMLInputElement>('.plugin-include-toggle[data-id="backups"]')));
    await settleAll();
    assert.equal(getToast()?.message, 'bad list');
  });

  test('Settings opens the drawer with the settings and the Instagram status; close removes it', async () => {
    const el = await mount();
    click(must(el.querySelector('[data-settings-id="instagram"]')));
    await settleAll();
    assert.equal(net.requests.filter(r => r.path === '/api/settings').length, 1);
    // The page reads the status for the connection block; the import section reads it again.
    assert.ok(net.sent('GET', '/api/instagram/status').length >= 1);
    const drawer = must(document.querySelector('.plugin-settings-drawer'));
    assert.equal(drawer.getAttribute('aria-label'), 'Instagram settings');
    assert.match(document.body.textContent ?? '', /@harbour/);
    page._closePanel();
    assert.equal(document.querySelector('.plugin-settings-drawer'), null);
  });

  test('a plugin with its own settings page links to it; a settings load error shows a toast', async () => {
    const saved = console.error;
    console.error = () => {};
    try {
      const el = await mount({ 'GET /api/settings': () => fail(500, 'no') });
      assert.equal(must(el.querySelector('a.plugin-settings-link')).getAttribute('href'), '/light/themes');
      click(must(el.querySelector('[data-settings-id="instagram"]')));
      await settleAll();
      assert.equal(getToast()?.message, 'Could not load plugin settings.');
      assert.equal(document.querySelector('.plugin-settings-drawer'), null);
    } finally { console.error = saved; }
  });

  test('?plugin= flashes the row and opens its drawer', async () => {
    const el = await mount({}, '?plugin=instagram');
    assert.ok(card(el, 'instagram').classList.contains('map-flash'));
    assert.equal(scrolls, 1);
    await settleAll();
    assert.ok(document.querySelector('.plugin-settings-drawer'));
  });

  test('the site map: a region highlights its rows on hover and reveals the row on click', async () => {
    const el = await mount();
    const region = must(el.querySelector<HTMLElement>('.pmap-region[data-plugins="tags-map"]'));
    assert.ok(region.classList.contains('is-off'));
    fire(region, 'mouseenter');
    assert.ok(card(el, 'tags-map').classList.contains('map-hit'));
    fire(region, 'mouseleave');
    assert.equal(card(el, 'tags-map').classList.contains('map-hit'), false);

    click(must(el.querySelector('#collapse-all-groups')));
    const group = must(el.querySelector('.plugins-group[data-group="route"]'));
    assert.ok(group.classList.contains('collapsed'));
    // The map card is collapsed too, but its regions are still in the DOM.
    click(must(el.querySelector<HTMLElement>('.pmap-region[data-plugins="tags-map"]')));
    const route = must(el.querySelector('.plugins-group[data-group="route"]'));
    assert.equal(route.classList.contains('collapsed'), false);
    assert.equal(must(route.querySelector('.plugins-group-header')).getAttribute('aria-expanded'), 'true');
    assert.ok(card(el, 'tags-map').classList.contains('map-flash'));

    const row = card(el, 'tags-atlas');
    fire(row, 'mouseenter');
    assert.ok(must(el.querySelector('.pmap-region[data-plugins="tags-atlas"]')).classList.contains('map-hit'));
    fire(row, 'mouseleave');
    assert.equal(must(el.querySelector('.pmap-region[data-plugins="tags-atlas"]')).classList.contains('map-hit'), false);
  });

  test('a group header collapses on click and on Space; Expand all opens every group', async () => {
    const el = await mount();
    const header = must(el.querySelector<HTMLElement>('.plugins-group[data-group="service"] .plugins-group-header'));
    click(header);
    assert.ok(must(el.querySelector('.plugins-group[data-group="service"]')).classList.contains('collapsed'));
    fire(header, 'keydown', { key: ' ' });
    assert.equal(must(el.querySelector('.plugins-group[data-group="service"]')).classList.contains('collapsed'), false);
    click(must(el.querySelector('#collapse-all-groups')));
    click(must(el.querySelector('#expand-all-groups')));
    assert.equal(el.querySelectorAll('.plugins-group.collapsed').length, 0);
  });
});
