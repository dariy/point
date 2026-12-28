/**
 * The module-level ocean (`attachAtlasOcean` and the other exports) with the
 * app's own deps (`defaultDeps`): the container on `body`, the state observer,
 * the box observer and the teardown. Leaflet is a fake on `window.L`; the
 * places fetch fails, so the map stays a plain map.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDOM, HarnessResizeObserver } from './helpers/dom.ts';
import {
  ATLAS_MAP_CLASS, ATLAS_WINDOW_HINT_CLASS, animateAtlasOcean, attachAtlasOcean, atlasPresentation, collapseAtlasOcean,
  destroyAtlasOcean, detachAtlasOcean, expandAtlasOcean, isAdminPath, presentAtlasOcean, releaseAtlasExpand,
} from '../src/plugins/tags-atlas/atlasOcean.ts';
import { setAtlasLayerState } from '../src/plugins/tags-atlas/atlasLayerState.ts';
import { setRoute } from '../src/store.ts';

/** The last item of `a`. */
const last = <T>(a: readonly T[]): T | undefined => a[a.length - 1];

let dom: ReturnType<typeof setupDOM>;
let savedMO: PropertyDescriptor | undefined;
let maps: Array<{ calls: string[] }>;

function fakeL() {
  const group = () => {
    const g = { addTo: () => g, addLayer: () => g, removeLayer: () => g, clearLayers: () => g };
    return g;
  };
  return {
    map(container: HTMLElement) {
      const calls: string[] = [];
      const m = {
        calls,
        on() { return m; }, off() { return m; },
        setView() { calls.push('setView'); return m; },
        getCenter: () => ({ lat: 0, lng: 0 }), getZoom: () => 2, getContainer: () => container,
        invalidateSize() { calls.push('invalidate'); },
        setMaxBounds() {}, remove() { calls.push('remove'); },
      };
      maps.push(m);
      return m;
    },
    tileLayer() { const t = { addTo: () => t, setUrl() {} }; return t; },
    layerGroup: group,
    DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {}, stop() {} },
  };
}

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('atlasOcean with the app deps', () => {
  beforeEach(() => {
    dom = setupDOM();
    savedMO = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
    Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: (dom.window as any).MutationObserver });
    maps = [];
    (dom.window as unknown as { L: unknown }).L = fakeL();
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    setRoute({ pathname: '/', params: {}, query: {} });
  });
  afterEach(() => {
    destroyAtlasOcean();
    if (savedMO) Object.defineProperty(globalThis, 'MutationObserver', savedMO);
    else Reflect.deleteProperty(globalThis, 'MutationObserver');
    dom.cleanup();
  });

  test('before the first attach the presentation is hidden', () => {
    assert.equal(atlasPresentation(), 'hidden');
    releaseAtlasExpand();
    detachAtlasOcean('/posts/x');
    assert.equal(document.querySelector(`.${ATLAS_MAP_CLASS}`), null);
  });

  test('attach puts the container on body and follows the layer state', async () => {
    attachAtlasOcean();
    const el = document.querySelector<HTMLElement>(`body > .${ATLAS_MAP_CLASS}`);
    assert.ok(el);
    assert.equal(el.getAttribute('aria-label'), 'Map of the posts in this list');
    const hint = el.querySelector(`.${ATLAS_WINDOW_HINT_CLASS}`)!;
    assert.equal(hint.getAttribute('aria-hidden'), 'true');
    assert.ok(hint.querySelector('svg'));
    assert.equal(atlasPresentation(), 'hidden');
    // The state observer: mapList shows the map, and the map is built.
    setAtlasLayerState('mapList');
    await tick();
    assert.equal(atlasPresentation(), 'mapList');
    await settle();
    assert.equal(maps.length, 1);
    // The box observer is on the container.
    assert.ok(HarnessResizeObserver.observers.some((o) => o.targets.includes(el)));
    setAtlasLayerState('map');
    await tick();
    assert.equal(atlasPresentation(), 'full');
    // A second attach keeps the same container.
    attachAtlasOcean();
    assert.equal(document.querySelectorAll(`.${ATLAS_MAP_CLASS}`).length, 1);
    destroyAtlasOcean();
    assert.equal(document.querySelector(`.${ATLAS_MAP_CLASS}`), null);
    assert.equal(atlasPresentation(), 'hidden');
    assert.equal(last(maps[0].calls), 'remove');
  });

  test('a move to a page with no list hides the map', async () => {
    attachAtlasOcean();
    setAtlasLayerState('mapList');
    await tick();
    assert.equal(atlasPresentation(), 'mapList');
    detachAtlasOcean('/posts/a-post');
    assert.equal(atlasPresentation(), 'hidden');
  });

  test('a route into the admin destroys the map', async () => {
    attachAtlasOcean();
    setAtlasLayerState('map');
    await tick();
    await settle();
    assert.equal(maps.length, 1);
    detachAtlasOcean('/tags/paris');
    // A public route keeps the map.
    setRoute({ pathname: '/tags/paris', params: {}, query: {} });
    assert.ok(document.querySelector(`.${ATLAS_MAP_CLASS}`));
    // The admin section has no CSS for the container: the map goes.
    setRoute({ pathname: '/light/tags/paris', params: {}, query: {} });
    assert.equal(document.querySelector(`.${ATLAS_MAP_CLASS}`), null);
    assert.equal(atlasPresentation(), 'hidden');
    assert.equal(last(maps[0].calls), 'remove');
    // The next public list page makes a new map.
    setRoute({ pathname: '/', params: {}, query: {} });
    attachAtlasOcean();
    assert.ok(document.querySelector(`body > .${ATLAS_MAP_CLASS}`));
  });

  const win = { kind: 'window' as const, rect: { left: 0, top: 0, width: 100, height: 80 } };

  test('present makes the ocean on a page with no list', () => {
    presentAtlasOcean(win);
    assert.equal(atlasPresentation(), 'window');
    assert.equal(document.querySelectorAll(`body > .${ATLAS_MAP_CLASS}`).length, 1);
  });

  test('animate makes the ocean and ends at the presentation', async () => {
    await animateAtlasOcean(win, 0);
    assert.equal(atlasPresentation(), 'window');
    assert.equal(document.querySelectorAll(`body > .${ATLAS_MAP_CLASS}`).length, 1);
  });

  test('expand makes the ocean and holds the target until the release', async () => {
    let released = 0;
    await expandAtlasOcean({ center: { lat: 48.85, lng: 2.35 }, zoom: 6, onRelease: () => released++ }, 0);
    assert.equal(released, 0);
    releaseAtlasExpand();
    assert.equal(released, 1);
  });

  test('collapse with no slot ends and leaves the map hidden', async () => {
    let asked = 0;
    await collapseAtlasOcean(() => { asked++; return null; }, 0);
    assert.ok(asked > 0);
    assert.equal(atlasPresentation(), 'hidden');
  });

  test('a route with no pathname uses the location', () => {
    presentAtlasOcean(win);
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'location');
    const at = (pathname: string) =>
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { pathname, search: '' } });
    try {
      at('/tags/paris');
      setRoute({} as never);
      assert.equal(atlasPresentation(), 'window');
      at('/light');
      setRoute({} as never);
      assert.equal(atlasPresentation(), 'hidden');
      assert.equal(document.querySelector(`.${ATLAS_MAP_CLASS}`), null);
    } finally {
      if (saved) Object.defineProperty(globalThis, 'location', saved);
      else Reflect.deleteProperty(globalThis, 'location');
    }
  });
});

describe('isAdminPath', () => {
  test('matches /light and its subpaths only', () => {
    assert.equal(isAdminPath('/light'), true);
    assert.equal(isAdminPath('/light/tags/paris'), true);
    assert.equal(isAdminPath('/lighthouse'), false);
    assert.equal(isAdminPath('/tags/light'), false);
    assert.equal(isAdminPath('/'), false);
  });
});
