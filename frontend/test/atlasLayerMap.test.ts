/**
 * mountAtlasLayerMap on a fake Leaflet (`window.L`, so loadLeaflet loads
 * nothing): the lazy build on `show`, `warm` and `frame`, the kept view of
 * `park`, the resize path, the URL viewport (`?at=`), the window tap, the
 * theme tiles and the teardown. The places draw from a fake fetch.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDOM, HarnessResizeObserver } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { mountAtlasLayerMap } from '../src/plugins/tags-atlas/atlasLayerMap.ts';
import { setAtlasLayerState } from '../src/plugins/tags-atlas/atlasLayerState.ts';
import { setRoute } from '../src/store.ts';
import { TILE_DARK, TILE_LIGHT } from '../src/utils/leaflet.ts';

/** The last item of `a`. */
const last = <T>(a: readonly T[]): T | undefined => a[a.length - 1];

type Handler = (e?: unknown) => void;
interface LL { lat: number; lng: number }
const toLL = (v: unknown): LL => (Array.isArray(v) ? { lat: v[0], lng: v[1] } : (v as LL));

let dom: ReturnType<typeof setupDOM>;
/** The parts of the fake map that the tests read. */
interface FakeMap {
  options: Record<string, unknown>;
  calls: string[];
  fire(ev: string): void;
  setView(c: unknown, z: number): unknown;
}
/** The parts of the fake marker that the tests read. */
interface FakeMarker {
  _icon: HTMLElement;
  fire(ev: string, e?: unknown): void;
}
let maps: FakeMap[];
let tileUrls: string[];
let graph: { tags: unknown[] };
let markers: FakeMarker[];

function fakeMarker(at: unknown, o: { icon?: { className?: string; html?: string } } = {}): FakeMarker {
  const on = new Map<string, Handler[]>();
  const el = document.createElement('div');
  el.className = o.icon?.className ?? '';
  el.innerHTML = o.icon?.html ?? '';
  const m = {
    _icon: el as HTMLElement,
    on(ev: string, fn: Handler) { on.set(ev, [...(on.get(ev) ?? []), fn]); return m; },
    fire(ev: string, e?: unknown) { for (const fn of on.get(ev) ?? []) fn(e); },
    addTo() { return m; },
    getLatLng: () => toLL(at),
  };
  markers.push(m);
  return m;
}

function fakeMap(container: HTMLElement, options: Record<string, unknown>): FakeMap {
  const on = new Map<string, Handler[]>();
  const calls: string[] = [];
  let center: LL = { lat: 0, lng: 0 };
  let zoom = 0;
  const map = {
    container, options, calls,
    on(evs: string, fn: Handler) { for (const ev of evs.split(' ')) on.set(ev, [...(on.get(ev) ?? []), fn]); return map; },
    off(evs: string, fn: Handler) { for (const ev of evs.split(' ')) on.set(ev, (on.get(ev) ?? []).filter((f) => f !== fn)); return map; },
    fire(ev: string) { for (const fn of [...(on.get(ev) ?? [])]) fn(); },
    setView(c: unknown, z: number) { center = toLL(c); zoom = z; calls.push(`setView ${center.lat},${center.lng} z${z}`); return map; },
    getCenter: () => center,
    getZoom: () => zoom,
    getMaxZoom: () => 18,
    getSize: () => ({ x: 400, y: 300 }),
    getContainer: () => container,
    invalidateSize(o?: { pan: boolean }) { calls.push(o ? `invalidate pan=${o.pan}` : 'invalidate'); },
    setMaxBounds(b: unknown) { calls.push(b ? 'maxBounds on' : 'maxBounds off'); },
    project: (v: unknown) => { const p = toLL(v); return { x: p.lng, y: p.lat }; },
    unproject: (p: [number, number]) => ({ lat: p[1], lng: p[0] }),
    latLngToContainerPoint: (v: unknown) => { const p = toLL(v); return { x: p.lng - center.lng + 200, y: p.lat - center.lat + 150 }; },
    panBy(d: [number, number]) { calls.push(`panBy ${d[0]},${d[1]}`); },
    fitBounds() { calls.push('fitBounds'); },
    remove() { calls.push('remove'); },
    dragging: { enabled: () => true, enable() {}, disable() {} },
  };
  maps.push(map);
  return map;
}

function fakeL() {
  const group = () => {
    const g = { addTo: () => g, addLayer: () => g, removeLayer: () => g, clearLayers: () => g };
    return g;
  };
  return {
    map: fakeMap,
    tileLayer(url: string) {
      tileUrls.push(url);
      const t = { addTo: () => t, setUrl(u: string) { tileUrls.push(u); } };
      return t;
    },
    layerGroup: group,
    marker: fakeMarker,
    divIcon: (o: unknown) => o,
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {}, stop() {} },
  };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

let container: HTMLElement;
let ctl: ReturnType<typeof mountAtlasLayerMap>;

describe('mountAtlasLayerMap', () => {
  beforeEach(() => {
    dom = setupDOM();
    maps = [];
    tileUrls = [];
    (dom.window as unknown as { L: unknown }).L = fakeL();
    markers = [];
    graph = { tags: [] };
    // The boundary files and the clouds fail: the places are plain markers.
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      if (!String(url).startsWith('/api/pages/graph?')) throw new Error('offline');
      return jsonResponse({ ok: true, status: 200, body: graph });
    }) as typeof fetch;
    setRoute({ pathname: '/', params: {}, query: {} });
    container = document.createElement('div');
    document.body.append(container);
    ctl = mountAtlasLayerMap({ container });
  });
  afterEach(() => {
    ctl.destroy();
    dom.cleanup();
  });

  test('nothing loads before the first show; show builds the map once', async () => {
    assert.equal(ctl.offsetOf({ lat: 0, lng: 0 }), null);
    ctl.setView({ lat: 1, lng: 2 }, 5);
    ctl.useView({ lat: 1, lng: 2, zoom: 5 });
    assert.equal(maps.length, 0);
    ctl.show();
    await settle();
    assert.equal(maps.length, 1);
    const map = maps[0];
    assert.equal(map.options.minZoom, 2);
    // No URL viewport: the world view.
    assert.ok(map.calls.includes('setView 20,0 z2'));
    assert.deepEqual(tileUrls, [TILE_LIGHT]);
    assert.equal(last(HarnessResizeObserver.observers)!.targets[0], container);
    // The overlays of the places are in the container.
    assert.ok(container.querySelector('.atlas-legend'));
    ctl.show();
    await settle();
    assert.equal(maps.length, 1, 'the map is never built again');
    assert.equal(last(map.calls), 'invalidate');
  });

  test('a URL viewport sets the view, and a move writes it back to the URL', async () => {
    dom.location.search = '?at=48.85,2.35,7';
    setAtlasLayerState('mapList');
    ctl.show();
    await settle();
    const map = maps[0];
    assert.ok(map.calls.includes('setView 48.85,2.35 z7'));
    map.setView([50, 3], 8);
    map.fire('moveend');
    assert.deepEqual(last(dom.history.entries), ['replace', '/?at=50.0000%2C3.0000%2C8']);
  });

  test('in list, a move does not write the URL', async () => {
    setAtlasLayerState('list');
    ctl.show();
    await settle();
    maps[0].fire('moveend');
    assert.equal(dom.history.entries.length, 0);
  });

  test('park keeps the view; the next show puts it back', async () => {
    ctl.show();
    await settle();
    const map = maps[0];
    map.setView([10, 20], 4);
    ctl.park();
    map.setView([0, 0], 2);
    // A resize of the hidden box does nothing.
    const ro = last(HarnessResizeObserver.observers)!;
    map.calls.length = 0;
    ro.trigger();
    assert.deepEqual(map.calls, []);
    ctl.show();
    assert.deepEqual(map.calls, ['maxBounds off', 'invalidate pan=false', 'setView 10,20 z4', 'maxBounds on']);
  });

  test('a resize re-measures a shown map', async () => {
    ctl.show();
    await settle();
    const map = maps[0];
    map.calls.length = 0;
    last(HarnessResizeObserver.observers)!.trigger();
    assert.deepEqual(map.calls, ['invalidate']);
  });

  test('useView replaces a parked view that differs, and moves a shown map', async () => {
    ctl.show();
    await settle();
    const map = maps[0];
    map.setView([10, 20], 4);
    ctl.useView({ lat: 10, lng: 20, zoom: 4 });
    assert.equal(last(map.calls), 'setView 10,20 z4');
    ctl.useView({ lat: 30, lng: 40, zoom: 5 });
    assert.equal(last(map.calls), 'setView 30,40 z5');
    ctl.park();
    ctl.useView({ lat: 1, lng: 2, zoom: 3 });
    ctl.show();
    assert.ok(map.calls.includes('setView 1,2 z3'));
  });

  test('warm builds the map off screen and holds the fit for show', async () => {
    ctl.warm();
    await settle();
    assert.equal(maps.length, 1);
    ctl.warm();
    await settle();
    assert.equal(maps.length, 1);
    ctl.show();
    assert.equal(last(maps[0].calls), 'invalidate');
  });

  test('frame before the build centres the window view after it', async () => {
    ctl.frame({ lat: 40, lng: 10 }, { x: 5, y: -5 }, 6, { slug: 'paris', bounds: null });
    ctl.frame(null, { x: 5, y: -5 });
    await settle();
    const map = maps[0];
    // project → (10, 40); the view centre is that minus the offset.
    assert.equal(last(map.calls), 'setView 45,5 z6');
    assert.deepEqual(ctl.offsetOf({ lat: 45, lng: 5 }), { x: 0, y: 0 });
    ctl.panBy(3, 4);
    assert.equal(last(map.calls), 'panBy 3,4');
    ctl.setView({ lat: 1, lng: 2 }, 3);
    assert.equal(last(map.calls), 'setView 1,2 z3');
    // A resize in a window keeps the window's view.
    last(HarnessResizeObserver.observers)!.trigger();
    assert.equal(last(map.calls), 'invalidate pan=false');
    // A second frame after the build moves the view at once.
    ctl.frame({ lat: 0, lng: 0 }, { x: 0, y: 0 });
    assert.equal(last(map.calls), 'setView 0,0 z3');
    ctl.setLabelBounds({ left: 0, top: 0, width: 100, height: 100 });
    // A show from a window keeps the view.
    map.calls.length = 0;
    ctl.show();
    assert.deepEqual(map.calls, ['invalidate pan=false']);
  });

  test('a place pick opens its tag page; in a window it calls the window tap', async () => {
    graph = { tags: [{ id: 1, slug: 'paris', name: 'Paris', kind: 'geo', latitude: 48.85, longitude: 2.35, post_count: 3 }] };
    const nav: string[] = [];
    window.addEventListener('app:navigate', (e) => nav.push((e as CustomEvent).detail.path));
    ctl.show();
    await settle();
    const paris = markers.find((m) => m._icon.dataset.placeId === '1')!;
    paris.fire('click', {});
    assert.deepEqual(nav, ['/tags/paris']);
    // A click on the empty map clears the pick: home, but this is home already.
    maps[0].fire('click');
    assert.deepEqual(nav, ['/tags/paris']);
    // In a window, a pick calls the window tap and opens no page.
    let taps = 0;
    ctl.setWindowTap(() => { taps++; });
    ctl.frame(null, { x: 0, y: 0 });
    paris.fire('click', {});
    assert.equal(taps, 1);
    assert.deepEqual(nav, ['/tags/paris']);
    // The tag-page move comes back with null.
    ctl.setWindowTap(null);
    maps[0].fire('click');
    paris.fire('click', {});
    assert.deepEqual(nav, ['/tags/paris', '/tags/paris']);
  });

  test('the theme switch changes the tiles', async () => {
    ctl.show();
    await settle();
    document.documentElement.dataset.theme = 'dark';
    document.dispatchEvent(new Event('themechange'));
    assert.deepEqual(tileUrls, [TILE_LIGHT, TILE_DARK]);
  });

  test('destroy removes the map; later calls do nothing', async () => {
    ctl.show();
    await settle();
    const map = maps[0];
    ctl.destroy();
    assert.equal(last(map.calls), 'remove');
    assert.ok(last(HarnessResizeObserver.observers)!.disconnected);
    ctl.show();
    ctl.frame(null, { x: 0, y: 0 });
    await settle();
    assert.equal(maps.length, 1);
  });

  test('a failed Leaflet load leaves no map', async () => {
    (dom.window as unknown as { L: unknown }).L = undefined;
    ctl.show();
    const script = document.head.querySelector('script')!;
    (script.onerror as () => void)();
    await settle();
    assert.equal(maps.length, 0);
  });
});
