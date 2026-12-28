/**
 * MapPage (tags-map plugin) mounted on a fake Leaflet and a fake fetch: the
 * loading state, a load error and its retry, one page of tags drawn as
 * markers and country fills, the year filter from the timeline, the theme
 * swap and the teardown.
 *
 * The header and footer plugins are put in pluginHost's import cache.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM, click, fire } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { pluginHost } from '../src/core/pluginHost.ts';
import { setSettings, setRoute } from '../src/store.ts';
import MapPage from '../src/plugins/tags-map/index.ts';
import { TILE_DARK, TILE_LIGHT, COUNTRIES_GEOJSON } from '../src/utils/leaflet.ts';

const settle = async () => { for (let i = 0; i < 15; i++) await new Promise((r) => setImmediate(r)); };
const last = <T>(a: T[]): T | undefined => a[a.length - 1];

type Call = [string, ...unknown[]];
type Feature = { properties: Record<string, string> | null };
type GeoOpts = { style(f: Feature): Record<string, unknown>; onEachFeature(f: Feature, layer: FakeLayer): void };

/** A Leaflet layer that records what the page does with it. */
class FakeLayer {
  calls: Call[] = [];
  popup = '';
  handlers: Record<string, (e: { latlng: unknown }) => void> = {};
  latlng: [number, number] | null;
  constructor(latlng: [number, number] | null = null) { this.latlng = latlng; }
  addTo() { return this; }
  bindPopup(h: string) { this.popup = h; return this; }
  on(ev: string, fn: (e: { latlng: unknown }) => void) { this.handlers[ev] = fn; return this; }
  openPopup(at?: unknown) { this.calls.push(['openPopup', at]); return this; }
}

const COUNTRIES: { type: string; features: Feature[] } = {
  type: 'FeatureCollection',
  features: [
    { properties: { name: 'France', admin: 'France' } },
    { properties: { name: 'Narnia' } },
    { properties: { name_long: 'Republic of Chile', brk_name: 'Chile' } },
    { properties: null },
  ],
};

const TAGS = [
  { name: 'Paris', slug: 'paris', type: 'city', post_count: 4, lat: 48.8, lng: 2.3, years: [{ name: '2024', slug: '2024' }, { name: '2025', slug: '2025' }] },
  { name: 'Hut <x>', slug: 'hut', type: 'place', post_count: 1, lat: 46, lng: 7, is_hidden: true },
  { name: 'France', slug: 'france', type: 'country', post_count: 9, lat: 46, lng: 2, years: [{ name: '2024', slug: '2024' }] },
  { name: 'Chile', slug: 'chile', type: 'country', post_count: 1, lat: -33, lng: -70, is_hidden: true },
];

describe('MapPage mounted', () => {
  let dom: ReturnType<typeof setupDOM>;
  let fetched: string[];
  let mapReply: () => { ok: boolean; status: number; body: unknown };
  let geoReply: () => { ok: boolean; status: number; body: unknown };
  let page: MapPage | null;
  let host: HTMLElement;
  let headers: { props: Record<string, unknown>; setProps: Record<string, unknown>[]; unmounted: boolean }[];
  let scopes: unknown[];
  let L: ReturnType<typeof fakeLeaflet>;
  let navs: { path: string; replace?: boolean }[];
  const savedFetch = globalThis.fetch;

  function fakeLeaflet() {
    const log: Call[] = [];
    const markers: FakeLayer[] = [];
    const features: { feature: Feature; layer: FakeLayer; style: Record<string, unknown> }[] = [];
    const map = {
      el: null as HTMLElement | null,
      setView(...a: unknown[]) { log.push(['setView', ...a]); return map; },
      fitBounds(...a: unknown[]) { log.push(['fitBounds', ...a]); return map; },
      remove() { log.push(['remove']); },
      getContainer() { return map.el; },
    };
    const tiles = { url: '', addTo() { return tiles; }, setUrl(u: string) { tiles.url = u; log.push(['setUrl', u]); } };
    const group = { addTo() { return group; }, clearLayers() { log.push(['clearLayers']); } };
    return {
      log, markers, features, map, tiles,
      map_(el: HTMLElement, opts: unknown) { map.el = el; log.push(['map', opts]); return map; },
      tileLayer(url: string, opts: unknown) { tiles.url = url; log.push(['tileLayer', url, opts]); return tiles; },
      layerGroup() { return group; },
      divIcon(o: { html: string }) { return o; },
      marker(ll: [number, number], o: { icon: { html: string } }) {
        const m = Object.assign(new FakeLayer(ll), { icon: o.icon, getLatLng: () => ll });
        markers.push(m);
        return m;
      },
      geoJSON(data: typeof COUNTRIES, opts: GeoOpts) {
        for (const f of data.features) {
          const layer = Object.assign(new FakeLayer(), {
            getBounds: () => ({ center: 'C', getCenter: () => 'C' }),
          });
          features.push({ feature: f, layer, style: opts.style(f) });
          opts.onEachFeature(f, layer);
        }
        return { addTo() { return this; } };
      },
    };
  }

  const fakeModule = (fn: (el: HTMLElement | null, ctx: Record<string, unknown>) => unknown) => fn;
  const register = (id: string, slot: string, mount: (el: HTMLElement | null, ctx: Record<string, unknown>) => unknown) => {
    const entry = `/test/${id}.js`;
    pluginHost._loaded.set(entry, Promise.resolve({ mount }));
    return { id, type: 'slot' as const, slot, entry };
  };

  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/map' });
    fetched = [];
    headers = [];
    scopes = [];
    navs = [];
    page = null;
    dom.window.addEventListener('app:navigate', (e) => {
      if (e instanceof CustomEvent) navs.push({ path: e.detail.path, replace: e.detail.replace });
    });
    setSettings({ site_title: 'Site' });
    setRoute({ pathname: '/map', query: {} });
    L = fakeLeaflet();
    Object.assign(dom.window, { L: { ...L, map: L.map_ } });
    dom.document.documentElement.dataset.theme = 'light';
    pluginHost.init([
      register('header', 'header', fakeModule((el, ctx) => {
        const h = { props: ctx, setProps: [] as Record<string, unknown>[], unmounted: false };
        headers.push(h);
        (ctx.onTimeline as (t: unknown) => void)?.({ setScope: (s: unknown) => scopes.push(s), setCount() {} });
        return { setProps: (p: Record<string, unknown>) => h.setProps.push(p), unmount() { h.unmounted = true; }, el };
      })),
      register('footer', 'footer', fakeModule(() => ({ unmount() {} }))),
      { id: 'timeline', type: 'slot', slot: 'timeline', entry: '/test/timeline.js' },
    ]);
    mapReply = () => ({ ok: true, status: 200, body: { tags: TAGS } });
    geoReply = () => ({ ok: true, status: 200, body: COUNTRIES });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      return jsonResponse(url.startsWith(COUNTRIES_GEOJSON) ? geoReply() : mapReply());
    }) as typeof fetch;
  });

  afterEach(() => {
    if (page && !page._unmounted) page.unmount();
    pluginHost.init([]);
    globalThis.fetch = savedFetch;
    setRoute(null);
    dom.cleanup();
  });

  const start = async () => {
    host = dom.document.createElement('div');
    dom.body.appendChild(host);
    page = new MapPage(host, { params: {}, query: {} });
    page.mount();
    return page;
  };
  const mapCalls = () => fetched.filter((u) => u.includes('/api/pages/map'));

  test('it shows the spinner, then draws one page of tags as markers and country fills', async () => {
    dom.body.classList.add('immersive-layout', 'ui-hidden');
    await start();
    assert.ok(host.querySelector('.loading-spinner'), 'the first render is the loading state');
    assert.ok(!dom.body.classList.contains('immersive-layout'));
    await settle();
    assert.ok(host.querySelector('#map'));
    assert.strictEqual(mapCalls().length, 1);
    assert.ok(L.log.some((c) => c[0] === 'tileLayer' && c[1] === TILE_LIGHT));

    // Cities and places are markers; countries are not.
    assert.deepStrictEqual(L.markers.map((m) => m.latlng), [[48.8, 2.3], [46, 7]]);
    const [paris, hut] = L.markers;
    assert.match(paris.popup, /href="\/tags\/paris"/);
    assert.match(paris.popup, /4 posts/);
    assert.match(paris.popup, /map-year-link">2024<\/a> <a href="\/tags\/2025"/);
    assert.match(hut.popup, /1 post</);
    assert.match(hut.popup, /is-hidden/);
    assert.match(hut.popup, /Hut &lt;x&gt;/, 'the tag name is escaped');
    assert.match((hut as unknown as { icon: { html: string } }).icon.html, /dashed/);
    paris.handlers.click({ latlng: null });
    assert.strictEqual(paris.calls.length, 1);

    // The fit covers the markers when no year filter is set.
    const fit = L.log.find((c) => c[0] === 'fitBounds');
    assert.deepStrictEqual(fit?.[1], [[48.8, 2.3], [46, 7]]);

    // Country fills: a matching tag is highlighted and gets a popup.
    const byName = (n: string) => L.features.find((f) => (f.feature.properties?.name || f.feature.properties?.brk_name) === n);
    assert.strictEqual(byName('France')?.style.color, '#e05c00');
    assert.strictEqual(byName('France')?.style.fillOpacity, 0.35);
    assert.match(byName('France')?.layer.popup || '', /9 posts.*map-popup-years/);
    assert.strictEqual(byName('Narnia')?.style.color, '#888');
    assert.strictEqual(byName('Narnia')?.layer.popup, '');
    assert.strictEqual(byName('Chile')?.style.dashArray, '5 4');
    assert.strictEqual(byName('Chile')?.style.fillOpacity, 0.2);
    byName('France')?.layer.handlers.click({ latlng: [1, 2] });
    assert.deepStrictEqual(byName('France')?.layer.calls, [['openPopup', [1, 2]]]);

    // The header gets the breadcrumb and the timeline props.
    assert.strictEqual(headers.length, 2, 'one header per render: loading, then the map');
    assert.deepStrictEqual(last(headers)!.props.breadcrumb, [{ name: 'map' }]);
    assert.strictEqual((last(headers)!.props.timeline as { mode: string }).mode, 'filter');
  });

  test('the stats line counts the shown places against all of them', async () => {
    await start();
    await settle();
    const stats = dom.document.createElement('div');
    stats.id = 'map-stats';
    host.appendChild(stats);
    page?._updateStats();
    assert.strictEqual(stats.textContent, 'Showing 4 of 4 locations');
  });

  test('a load error shows the message; Try again loads again', async () => {
    mapReply = () => ({ ok: false, status: 500, body: { message: 'database is down' } });
    await start();
    await settle();
    const alert = host.querySelector('.map-fetch-error');
    assert.ok(alert);
    assert.match(host.querySelector('.map-fetch-error__message')?.textContent || '', /database is down/);
    assert.strictEqual(L.log.length, 0, 'no map is made');
    mapReply = () => ({ ok: true, status: 200, body: { tags: [] } });
    click(host.querySelector('#map-retry-btn') as HTMLElement);
    assert.ok(host.querySelector('.loading-spinner'));
    await settle();
    assert.ok(host.querySelector('#map'));
    assert.strictEqual(mapCalls().length, 2);
    assert.strictEqual(L.markers.length, 0);
    assert.ok(!L.log.some((c) => c[0] === 'fitBounds'), 'no fit with no markers');
  });

  test('empty data draws a map with no markers; a GeoJSON error is not fatal', async () => {
    mapReply = () => ({ ok: true, status: 200, body: { tags: [] } });
    geoReply = () => ({ ok: false, status: 404, body: 'not json' });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      if (url.startsWith(COUNTRIES_GEOJSON)) throw new Error('offline');
      return jsonResponse(mapReply());
    }) as typeof fetch;
    await start();
    await settle();
    assert.ok(host.querySelector('#map'));
    assert.strictEqual(L.features.length, 0);
    assert.strictEqual(L.markers.length, 0);
  });

  test('a ?tag= in the URL opens that marker or country popup', async () => {
    dom.location.search = '?tag=paris';
    await start();
    await settle();
    assert.ok(L.log.some((c) => c[0] === 'setView' && Array.isArray(c[1]) && c[1][0] === 48.8 && c[2] === 8));
    assert.deepStrictEqual(L.markers[0].calls, [['openPopup', undefined]]);

    page?._openTagPopup('france');
    const france = L.features.find((f) => f.feature.properties?.name === 'France');
    assert.deepStrictEqual(france?.layer.calls, [['openPopup', 'C']]);
    assert.ok(L.log.some((c) => c[0] === 'fitBounds' && (c[2] as { maxZoom: number }).maxZoom === 6));
    // An unknown slug does nothing.
    const n = L.log.length;
    page?._openTagPopup('nowhere');
    assert.strictEqual(L.log.length, n);
  });

  test('a year filter asks for that range, adds a crumb and keeps the full count', async () => {
    setRoute({ pathname: '/map', query: { timeline: '2024-2025' } });
    await start();
    await settle();
    const url = new URL(mapCalls()[0], 'http://x');
    assert.strictEqual(url.searchParams.get('year_from'), '2024');
    assert.strictEqual(url.searchParams.get('year_to'), '2025');
    assert.deepStrictEqual(last(headers)!.props.breadcrumb, [{ name: 'map', href: '/map' }, { name: '2024–2025' }]);
    assert.deepStrictEqual((last(headers)!.props.timeline as { initialRange: unknown }).initialRange, { from: 2024, to: 2025 });
    assert.ok(!L.log.some((c) => c[0] === 'fitBounds'), 'a filter keeps the view');
  });

  test('a route change on a drawn map refilters the markers in place', async () => {
    await start();
    await settle();
    const mapsMade = L.log.filter((c) => c[0] === 'map').length;
    mapReply = () => ({ ok: true, status: 200, body: { tags: TAGS.slice(0, 1) } });
    setRoute({ pathname: '/map', query: { timeline: '2024-2024' } });
    page?.onRouteUpdate({}, { timeline: '2024-2024' });
    await settle();
    assert.strictEqual(L.log.filter((c) => c[0] === 'map').length, mapsMade, 'the map is not made again');
    assert.strictEqual(L.markers.length, 3, 'one new marker after the two first ones');
    assert.deepStrictEqual(last(last(headers)!.setProps), { breadcrumb: [{ name: 'map', href: '/map' }, { name: '2024' }], total: 1 });
    assert.deepStrictEqual(last(scopes), { from: 2024, to: 2024 });

    // Back to all years: the scope collapses.
    setRoute({ pathname: '/map', query: {} });
    page?.onRouteUpdate({}, {});
    await settle();
    assert.strictEqual(last(scopes), null);
  });

  test('a refilter that fails shows the error; Try again draws the map again', async () => {
    await start();
    await settle();
    mapReply = () => ({ ok: false, status: 500, body: { message: 'gone' } });
    page?.onRouteUpdate({}, {});
    await settle();
    assert.match(host.querySelector('.map-fetch-error__message')?.textContent || '', /gone/);
    mapReply = () => ({ ok: true, status: 200, body: { tags: TAGS } });
    click(host.querySelector('#map-retry-btn') as HTMLElement);
    await settle();
    assert.ok(host.querySelector('#map'));
  });

  test('the timeline range updates the URL only when it changes', async () => {
    await start();
    await settle();
    const onRange = (last(headers)!.props.timeline as { onRangeChange: (r: unknown) => Promise<void> }).onRangeChange;
    await onRange({ from: 2020, to: 2024, source: 'pill', isFullExtent: true });
    assert.strictEqual(navs.length, 0);
    await onRange({ from: 2022, to: 2023, source: 'pill', isFullExtent: false });
    assert.strictEqual(navs.length, 1);
    assert.match(navs[0].path, /timeline=2022-2023/);
    assert.strictEqual(navs[0].replace, true);
    setRoute({ pathname: '/map', query: { timeline: '2022-2023' } });
    await onRange({ from: 2022, to: 2023, source: 'pill', isFullExtent: false });
    assert.strictEqual(navs.length, 1);
    await onRange({ from: 2020, to: 2024, source: 'pill', isFullExtent: true });
    assert.strictEqual(navs.length, 2);
    assert.doesNotMatch(navs[1].path, /timeline=/);
  });

  test('dark theme picks the dark tiles; a theme change swaps them; unmount removes the map', async () => {
    dom.document.documentElement.dataset.theme = 'dark';
    await start();
    await settle();
    assert.strictEqual(L.tiles.url, TILE_DARK);
    dom.document.documentElement.dataset.theme = 'light';
    fire(dom.document, 'themechange');
    assert.strictEqual(L.tiles.url, TILE_LIGHT);
    page?.unmount();
    assert.ok(L.log.some((c) => c[0] === 'remove'));
    // After unmount, a theme change does nothing.
    dom.document.documentElement.dataset.theme = 'dark';
    fire(dom.document, 'themechange');
    assert.strictEqual(L.tiles.url, TILE_LIGHT);
  });

  test('a Leaflet load failure says so in the map box', async () => {
    Reflect.deleteProperty(dom.window, 'L');
    const savedAppend = dom.document.head.appendChild.bind(dom.document.head);
    dom.document.head.appendChild = (<T extends Node>(n: T): T => {
      const out = savedAppend(n);
      const s = n as unknown as HTMLScriptElement;
      if (s.tagName === 'SCRIPT') setImmediate(() => s.onerror?.(new Event('error')));
      return out;
    }) as typeof dom.document.head.appendChild;
    await start();
    await settle();
    assert.strictEqual(host.querySelector('#map')?.textContent, 'Failed to load map library.');
  });
});
