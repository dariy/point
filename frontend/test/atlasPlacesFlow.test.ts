/**
 * AtlasPlaces from start() to destroy() on a fake Leaflet and a fake fetch:
 * the place load (`start`, `_drawLayers`), the shapes and the markers, the
 * selection and its cloud (`_select`, `_loadAndSpawnCloud`, `_spawnCloud`),
 * the chip focus (`_focusCloudNode`, `_applyCloudFocus`), the legend toggles,
 * the year scope (`_onScopeChange`), the restores (`_restoreFromUrl`,
 * `_restoreFromPost`), a window's cloud (`openWindowPlace`), the search fly
 * (`pickPlace`) and the clusters. The DOM is linkedom.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { AtlasPlaces } from '../src/plugins/tags-atlas/AtlasPlaces.ts';
import { setRoute, setUser } from '../src/store.ts';

/** The last item of `a`. */
const last = <T>(a: readonly T[]): T | undefined => a[a.length - 1];

type Handler = (e?: unknown) => void;
interface LL { lat: number; lng: number }

const ll = (lat: number, lng: number): LL => ({ lat, lng });
const toLL = (v: unknown): LL => (Array.isArray(v) ? ll(v[0], v[1]) : (v as LL));

/** Something that keeps event handlers and fires them. */
function emitter() {
  const on = new Map<string, Handler[]>();
  return {
    on(evs: string, fn: Handler) {
      for (const ev of evs.split(' ')) on.set(ev, [...(on.get(ev) ?? []), fn]);
      return this;
    },
    off(evs: string, fn: Handler) {
      for (const ev of evs.split(' ')) on.set(ev, (on.get(ev) ?? []).filter((f) => f !== fn));
      return this;
    },
    fire(ev: string, e?: unknown) { for (const fn of [...(on.get(ev) ?? [])]) fn(e); },
    count: (ev: string) => on.get(ev)?.length ?? 0,
  };
}

function fakeLayerGroup() {
  const layers = new Set<any>();
  const g = {
    layers,
    addTo() { return g; },
    addLayer(m: any) { layers.add(m); return g; },
    removeLayer(m: any) { layers.delete(m); return g; },
    clearLayers() { layers.clear(); return g; },
  };
  return g;
}

/** A marker whose icon is a real element; each chip measures 60 × 20 px. */
function fakeMarker(at: unknown, opts: { icon?: { className?: string; html?: string } } = {}) {
  const el = document.createElement('div');
  el.className = opts.icon?.className ?? '';
  el.innerHTML = opts.icon?.html ?? '';
  const chip = el.firstElementChild as (HTMLElement & { offsetWidth: number; offsetHeight: number }) | null;
  if (chip) { chip.offsetWidth = 60; chip.offsetHeight = 20; }
  let pos = toLL(at);
  const m = Object.assign(emitter(), {
    _icon: el as HTMLElement,
    opts,
    addTo(layer: ReturnType<typeof fakeLayerGroup>) { layer.addLayer(m); m.fire('add'); return m; },
    getLatLng: () => pos,
    setLatLng(v: unknown) { pos = toLL(v); return m; },
  });
  return m;
}

function fakeBounds(pts: LL[]) {
  const b = {
    pts: [...pts],
    contains: () => true,
    extend(o: { pts: LL[] }) { b.pts.push(...o.pts); return b; },
  };
  return b;
}

interface Feature { properties: Record<string, string>; ring: LL[] }

function fakeL() {
  const shapes: any[] = [];
  const lines: any[] = [];
  const L = {
    shapes,
    lines,
    layerGroup: fakeLayerGroup,
    marker: fakeMarker,
    divIcon: (o: unknown) => o,
    latLng: (lat: number, lng: number) => ll(lat, lng),
    latLngBounds: (pts: unknown[]) => fakeBounds(pts.map(toLL)),
    polyline(pts: unknown[], style: Record<string, unknown>) {
      const line = {
        pts: pts.map(toLL),
        style: { ...style },
        setStyle(s: Record<string, unknown>) { Object.assign(line.style, s); },
        setLatLngs(p: unknown[]) { line.pts = p.map(toLL); },
      };
      lines.push(line);
      return line;
    },
    geoJSON(gj: { features: Feature[] }, o: any) {
      for (const f of gj.features) {
        if (o.filter && !o.filter(f)) continue;
        const layer = Object.assign(emitter(), {
          feature: f,
          interactive: o.interactive,
          style: o.style(f),
          setStyle(s: Record<string, unknown>) { layer.style = s; },
          getBounds: () => fakeBounds(f.ring),
          getLatLngs: () => [f.ring],
        });
        shapes.push(layer);
        o.onEachFeature(f, layer);
      }
      return { addTo() {} };
    },
    DomEvent: {
      disableClickPropagation() {},
      disableScrollPropagation() {},
      stop() {},
    },
  };
  return L;
}

/** Container px: 10 px per degree, lng → x, lat → y. */
function point(x: number, y: number) {
  return { x, y, add: ([dx, dy]: [number, number]) => point(x + dx, y + dy) };
}

function fakeMap(root: HTMLElement) {
  const calls: string[] = [];
  const map = Object.assign(emitter(), {
    calls,
    zoom: 4,
    options: {} as { maxBounds?: unknown },
    getSize: () => ({ x: 1000, y: 1000 }),
    getZoom: () => map.zoom,
    getMaxZoom: () => 18,
    latLngToContainerPoint: (v: unknown) => { const p = toLL(v); return point(p.lng * 10, p.lat * 10); },
    containerPointToLatLng: (p: { x: number; y: number }) => ll(p.y / 10, p.x / 10),
    project: (v: unknown, z: number) => { const p = toLL(v); return { x: p.lng * 2 ** z, y: p.lat * 2 ** z }; },
    getContainer: () => root,
    fitBounds: (b: { pts: LL[] } | unknown[]) => { calls.push('fitBounds ' + (Array.isArray(b) ? b.length : b.pts.length)); },
    panInside: (v: LL) => { calls.push(`panInside ${v.lat},${v.lng}`); },
    flyTo: (v: LL, z: number) => { calls.push(`flyTo ${v.lat},${v.lng} z${z}`); },
    flyToBounds: (b: { pts: LL[] }) => { calls.push(`flyToBounds ${b.pts.length}`); },
    setMaxBounds: (b: unknown) => { calls.push('setMaxBounds ' + (b ? 'on' : 'off')); },
    dragging: { enabled: () => true, disable() {}, enable() {} },
  });
  return map;
}

const square = (lat: number, lng: number): LL[] =>
  [ll(lat - 1, lng - 1), ll(lat - 1, lng + 1), ll(lat + 1, lng + 1), ll(lat + 1, lng - 1)];

const COUNTRIES = { features: [
  { properties: { name: 'Germany' }, ring: square(51, 10) },
  { properties: { name: 'Spain' }, ring: square(40, -4) },
] };
const PROVINCES = { features: [
  { properties: { name: 'Ontario' }, ring: square(50, -85) },
  { properties: { name: 'Quebec' }, ring: square(52, -72) },
] };
const STATES = { features: [] };

const TAGS = [
  { id: 1, slug: 'berlin', name: 'Berlin', kind: 'geo', latitude: 52.5, longitude: 13.4, post_count: 9 },
  { id: 2, slug: 'germany', name: 'Germany', kind: 'geo', latitude: 51, longitude: 10, post_count: 20 },
  { id: 3, slug: 'ontario', name: 'Ontario', kind: 'geo', latitude: 50, longitude: -85, post_count: 3 },
  { id: 4, slug: 'lisbon', name: 'Lisbon', kind: 'geo', latitude: 38.7, longitude: -9.1, post_count: 2, is_hidden: true },
  { id: 5, slug: 'travel', name: 'Travel', kind: 'tag', post_count: 30 },
];

const CLOUD = {
  tags: [
    { id: 1, slug: 'berlin', name: 'Berlin', kind: 'geo', latitude: 52.5, longitude: 13.4 },
    { id: 2, slug: 'germany', name: 'Germany', kind: 'geo', latitude: 51, longitude: 10 },
    { id: 5, slug: 'travel', name: 'Travel', kind: 'tag' },
    { id: 6, slug: '2020', name: '2020', kind: 'year', is_hidden: true },
  ],
  posts: [
    { id: 10, slug: 'wall', title: 'The Wall', media_url: '/media/wall.jpg?thumb=128' },
    { id: 11, slug: 'draft', title: 'Draft', status: 'draft' },
  ],
  membershipEdges: [{ post: 10, tag: 5 }, { post: 10, tag: 2 }, { post: 11, tag: 5 }],
  hierarchyEdges: [{ parent: 2, child: 1 }],
};

let dom: ReturnType<typeof setupDOM>;
let requests: string[];
let fail: Set<string>;
let graph: { tags: unknown[] };

function stubFetch() {
  requests = [];
  fail = new Set();
  graph = { tags: TAGS };
  globalThis.fetch = (async (url: RequestInfo | URL) => {
    const u = String(url);
    requests.push(u);
    for (const f of fail) if (u.includes(f)) throw new Error('offline');
    let body: unknown = {};
    if (u.includes('countries')) body = COUNTRIES;
    else if (u.includes('canada')) body = PROVINCES;
    else if (u.includes('us-states')) body = STATES;
    else if (u.startsWith('/api/pages/graph/tag/')) body = CLOUD;
    else if (u.startsWith('/api/pages/graph')) body = graph;
    return jsonResponse({ ok: true, status: 200, body });
  }) as typeof fetch;
}

/** Let the awaited fetches settle. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

async function started(opts: { route?: string; query?: Record<string, string>; hold?: boolean } = {}) {
  setRoute({ pathname: opts.route ?? '/', params: {}, query: opts.query ?? {} });
  const root = document.createElement('div');
  document.body.append(root);
  const L = fakeL();
  const map = fakeMap(root);
  const selected: Array<string | null> = [];
  const p = new AtlasPlaces({
    L, map, root, isAlive: () => true,
    onSelect: (t) => selected.push(t ? t.slug : null),
  });
  if (opts.hold) p.holdFit();
  await p.start();
  await settle();
  return { root, L, map, p, selected };
}

type Setup = Awaited<ReturnType<typeof started>>;

const marker = (s: Setup, id: number) => s.p._labels.get(id)!.marker;
const chips = (s: Setup) => [...s.p._cloudMarkers.layers].map((m: any) => m._icon.firstElementChild as HTMLElement);
const chip = (s: Setup, text: string) => {
  const m = [...s.p._cloudMarkers.layers].find((x: any) => x._icon.textContent.includes(text));
  assert.ok(m, `no chip ${text}`);
  return m as ReturnType<typeof fakeMarker>;
};
const shape = (s: Setup, name: string) => s.L.shapes.find((l) => l.feature.properties.name === name && l.interactive);

describe('AtlasPlaces load and draw', () => {
  beforeEach(() => { dom = setupDOM(); stubFetch(); setUser(null); });
  afterEach(() => dom.cleanup());

  test('start fetches the places and the boundary files, then draws them', async () => {
    const s = await started();
    assert.ok(requests.includes('/api/pages/graph?posts=0'));
    assert.equal(requests.filter((u) => u.endsWith('.geojson')).length, 3);
    // Germany and Ontario are shapes with a label; Berlin and Lisbon are markers.
    assert.equal(s.L.shapes.filter((l) => l.interactive && l.style.color === '#e05c00').length, 2);
    assert.equal(shape(s, 'Quebec'), undefined, 'an untagged province takes no clicks');
    assert.equal(s.p._labelLayer.layers.size, 2);
    assert.deepEqual([...s.p._placeActivators.keys()].sort(), [1, 2, 3, 4]);
    assert.equal(s.p._placeActivators.get(2)!.key, 'c2');
    assert.equal(s.p._placeActivators.get(1)!.key, 'm1');
    assert.ok(s.p._placeActivators.get(2)!.bounds, 'a shape has bounds for a search fit');
    // Berlin's marker has its name and place id.
    const icon = marker(s, 1)._icon;
    assert.equal(icon.getAttribute('aria-label'), 'Berlin');
    assert.equal(icon.dataset.placeId, '1');
    // Lisbon is hidden: a dashed dot and "(hidden)" in its name.
    assert.ok(marker(s, 4)._icon.querySelector('.atlas-marker__dot--hidden'));
    assert.equal(marker(s, 4)._icon.getAttribute('aria-label'), 'Lisbon (hidden)');
    assert.deepEqual(s.map.calls.filter((c) => c.startsWith('fitBounds')), ['fitBounds 4']);
    // The overlays: the hint, and a legend with four toggles for a guest.
    assert.equal(s.root.querySelector('#atlas-hint')!.textContent, 'Click a place to reveal its tags & posts');
    assert.equal(s.root.querySelectorAll('.atlas-toggle').length, 4);
    s.p.destroy();
  });

  test('a failed place load leaves a plain map', async () => {
    fail.add('/api/pages/graph');
    const s = await started();
    assert.equal(s.p._data, null);
    assert.equal(s.p._placeActivators.size, 0);
    s.p.destroy();
  });

  test('a failed boundary file draws all places as markers', async () => {
    fail.add('.geojson');
    const s = await started();
    assert.equal(s.L.shapes.length, 0);
    assert.equal(s.p._placeActivators.get(2)!.key, 'm2');
    s.p.destroy();
  });

  test('a held fit waits until releaseFit', async () => {
    const s = await started({ hold: true });
    assert.equal(s.map.calls.filter((c) => c.startsWith('fitBounds')).length, 0);
    s.p.releaseFit();
    assert.deepEqual(s.map.calls.filter((c) => c.startsWith('fitBounds')), ['fitBounds 4']);
    s.p.destroy();
  });

  test('an empty year range shows the empty hint', async () => {
    graph = { tags: [] };
    const s = await started();
    const hint = s.root.querySelector('#atlas-hint')!;
    assert.equal(hint.textContent, 'No places in this timeline range');
    assert.ok(hint.classList.contains('atlas-hint--empty'));
    s.p.destroy();
  });

  test('the legend button opens and closes the toggles', async () => {
    const s = await started();
    const more = s.root.querySelector<HTMLElement>('.atlas-legend__more')!;
    const legend = s.root.querySelector('.atlas-legend')!;
    more.click();
    assert.ok(legend.classList.contains('is-open'));
    assert.equal(more.getAttribute('aria-expanded'), 'true');
    more.click();
    assert.ok(!legend.classList.contains('is-open'));
    s.p.destroy();
  });

  test('a thumbnail that fails to load collapses its chip', async () => {
    const s = await started();
    // linkedom does not put the image class on the global object.
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'HTMLImageElement');
    Object.defineProperty(globalThis, 'HTMLImageElement', { configurable: true, value: dom.window.HTMLImageElement });
    const node = document.createElement('span');
    node.className = 'atlas-node atlas-node--has-thumb';
    const img = document.createElement('img');
    img.className = 'atlas-node__thumb';
    node.append(img);
    s.root.append(node);
    // A browser runs the capture listener on the root; linkedom has no
    // capture phase, so the event bubbles to it here.
    img.dispatchEvent(new Event('error', { bubbles: true }));
    assert.ok(!node.classList.contains('atlas-node--has-thumb'));
    assert.equal(node.querySelector('img'), null);
    if (saved) Object.defineProperty(globalThis, 'HTMLImageElement', saved);
    else Reflect.deleteProperty(globalThis, 'HTMLImageElement');
    s.p.destroy();
  });

  test('destroy removes the overlays and the map handlers', async () => {
    const s = await started();
    assert.ok(s.map.count('zoomend') > 0);
    s.p.destroy();
    assert.equal(s.root.querySelector('.atlas-legend'), null);
    assert.equal(s.root.querySelector('#atlas-hint'), null);
    assert.equal(s.map.count('zoomend'), 0);
  });
});

describe('AtlasPlaces selection and cloud', () => {
  beforeEach(() => { dom = setupDOM(); stubFetch(); setUser(null); });
  afterEach(() => dom.cleanup());

  test('a marker click opens the cloud of the place', async () => {
    const s = await started();
    marker(s, 1).fire('click', {});
    await settle();
    assert.deepEqual(s.selected, ['berlin']);
    assert.ok(requests.some((u) => u.startsWith('/api/pages/graph/tag/1')));
    assert.ok(marker(s, 1)._icon.classList.contains('atlas-marker--active'));
    assert.ok(s.root.querySelector('#atlas-hint')!.classList.contains('is-hidden'));
    assert.ok(s.map.calls.includes('panInside 52.5,13.4'));
    // Chips: Germany (geo), Travel, 2020 (hidden), two posts, and the centre.
    const texts = chips(s).map((c) => c.textContent);
    assert.equal(texts.length, 6);
    assert.ok(texts.includes('Berlin'));
    const center = chips(s).find((c) => c.classList.contains('atlas-node--center'))!;
    assert.equal(center.textContent, 'Berlin');
    const wall = chip(s, 'The Wall')._icon.firstElementChild!;
    assert.ok(wall.classList.contains('atlas-node--has-thumb'));
    assert.ok(chip(s, 'Draft')._icon.firstElementChild!.classList.contains('atlas-node--hidden'));
    assert.equal(chip(s, 'Draft')._icon.firstElementChild!.getAttribute('title'), 'Draft (draft)');
    // Four links: three memberships and one hierarchy edge (Germany → Berlin).
    assert.equal(s.p._cloudLines.layers.size, 4);
    assert.equal(s.p._cloud!.edges.filter((e) => e.baseOpacity === 0.65).length, 1);
    s.p.destroy();
  });

  test('a chip click lights its links; a second click opens it', async () => {
    const s = await started();
    marker(s, 1).fire('click', {});
    await settle();
    const nav: string[] = [];
    window.addEventListener('app:navigate', (e) => nav.push((e as CustomEvent).detail.path));
    chip(s, 'Travel').fire('click', {});
    // Travel: its posts (Wall, Draft) and, through the Wall, Germany.
    const cls = (t: string) => chip(s, t)._icon.firstElementChild!.classList;
    assert.ok(cls('Travel').contains('atlas-node--sel'));
    assert.ok(!cls('The Wall').contains('atlas-node--dim'));
    assert.ok(cls('Germany').contains('atlas-node--related'));
    assert.ok(cls('2020').contains('atlas-node--dim'));
    const center = s.p._cloud!.centerMarker._icon.firstElementChild!;
    assert.ok(center.classList.contains('atlas-node--center-blur'));
    const dimmed = s.p._cloud!.edges.filter((e) => e.line.style.opacity < e.baseOpacity);
    assert.equal(dimmed.length, 1, 'the Germany → Berlin link is dim');
    chip(s, 'Travel').fire('click', {});
    assert.deepEqual(nav, ['/tags/travel']);
    // A post chip: two clicks open the post and leave the return context.
    chip(s, 'The Wall').fire('click', {});
    chip(s, 'The Wall').fire('click', {});
    assert.deepEqual(nav, ['/tags/travel', '/posts/wall']);
    assert.deepEqual(JSON.parse(sessionStorage.getItem('atlasOpenContext')!), { placeTagId: 1 });
    // The centre: the first click shows the overview again, the second opens the tag.
    s.p._cloud!.centerMarker.fire('click', {});
    assert.ok(!cls('2020').contains('atlas-node--dim'));
    s.p._cloud!.centerMarker.fire('click', {});
    assert.deepEqual(last(nav), '/tags/berlin');
    s.p.destroy();
  });

  test('a second click on the open place recentres its cloud', async () => {
    const s = await started();
    const germany = shape(s, 'Germany');
    germany.fire('click', { latlng: ll(50, 9) });
    await settle();
    assert.equal(germany.style.weight, 2.5, 'the shape is lit');
    const fetches = requests.length;
    germany.fire('click', { latlng: ll(52, 12) });
    assert.equal(requests.length, fetches, 'no new fetch');
    assert.deepEqual(s.p._cloud!.anchorLatLng, ll(52, 12));
    assert.ok(s.map.calls.includes('panInside 52,12'));
    // A map click clears the place.
    s.map.fire('click');
    assert.equal(s.p._activeTag, null);
    assert.equal(s.p._cloudMarkers.layers.size, 0);
    assert.equal(germany.style.weight, 1.5);
    assert.deepEqual(s.selected, ['germany', null]);
    s.p.destroy();
  });

  test('a cloud that fails to load shows no cloud; a later click uses the cache', async () => {
    fail.add('/graph/tag/');
    const s = await started();
    marker(s, 1).fire('click', {});
    await settle();
    assert.equal(s.p._cloud, null);
    assert.equal(s.p._activeTag!.slug, 'berlin');
    fail.clear();
    s.map.fire('click');
    marker(s, 1).fire('click', {});
    await settle();
    assert.ok(s.p._cloud);
    s.map.fire('click');
    const n = requests.length;
    marker(s, 1).fire('click', {});
    assert.equal(requests.length, n, 'the cloud comes from the cache');
    assert.ok(s.p._cloud);
    s.p.destroy();
  });

  test('a zoom moves the chips and the links with the place', async () => {
    const s = await started();
    marker(s, 1).fire('click', {});
    await settle();
    const wall = chip(s, 'The Wall');
    const before = wall.getLatLng();
    wall.setLatLng(ll(0, 0));
    s.p._cloud!.edges[0].line.setLatLngs([ll(0, 0), ll(0, 0)]);
    s.map.fire('zoomend');
    assert.deepEqual(wall.getLatLng(), before);
    assert.notDeepEqual(s.p._cloud!.edges[0].line.pts, [ll(0, 0), ll(0, 0)]);
    s.p.destroy();
  });

  test('the legend toggles drop a node type from the open cloud', async () => {
    const s = await started();
    marker(s, 1).fire('click', {});
    await settle();
    const post = s.root.querySelector<HTMLElement>('.atlas-toggle[data-type="post"]')!;
    post.click();
    assert.equal(post.getAttribute('aria-pressed'), 'false');
    assert.ok(post.classList.contains('is-off'));
    assert.ok(!chips(s).some((c) => c.textContent === 'The Wall'));
    s.root.querySelector<HTMLElement>('.atlas-toggle[data-type="geo"]')!.click();
    assert.ok(!chips(s).some((c) => c.textContent === 'Germany'));
    post.click();
    assert.ok(chips(s).some((c) => c.textContent === 'The Wall'));
    s.p.destroy();
  });

  test('the owner gets the Hidden filter; off, it redraws the map without hidden places', async () => {
    setUser({ id: 1, username: 'owner' } as never);
    const s = await started();
    const hidden = s.root.querySelector<HTMLElement>('.atlas-toggle[data-type="concealed"]');
    assert.ok(hidden);
    marker(s, 1).fire('click', {});
    await settle();
    hidden.click();
    await settle();
    assert.ok(!s.p._placeActivators.has(4), 'Lisbon is not drawn');
    assert.equal(s.p._activeTag!.slug, 'berlin', 'the selection stays');
    assert.ok(!chips(s).some((c) => c.textContent === '2020' || c.textContent === 'Draft'));
    s.p.destroy();
    setUser(null);
  });

  test('a new year scope fetches the places again for that range', async () => {
    const s = await started();
    graph = { tags: TAGS.slice(0, 2) };
    setRoute({ pathname: '/', params: {}, query: { timeline: '2010-2020' } });
    await settle();
    assert.ok(requests.includes('/api/pages/graph?posts=0&year_from=2010&year_to=2020'));
    assert.deepEqual([...s.p._placeActivators.keys()].sort(), [1, 2]);
    // A cloud now asks with the year range.
    marker(s, 1).fire('click', {});
    await settle();
    assert.ok(requests.includes('/api/pages/graph/tag/1?year_from=2010&year_to=2020'));
    s.p.destroy();
  });

  test('a load of /tags/<slug> selects that place without a pan', async () => {
    const s = await started({ route: '/tags/berlin' });
    assert.equal(s.p._activeTag!.slug, 'berlin');
    assert.deepEqual(s.selected, []);
    assert.ok(!s.map.calls.some((c) => c.startsWith('panInside')));
    s.p.destroy();
  });

  test('a return from a post selects its place and focuses its chip', async () => {
    sessionStorage.setItem('atlasReturn', JSON.stringify({ postSlug: 'wall', placeTagId: 1 }));
    const s = await started();
    assert.equal(sessionStorage.getItem('atlasReturn'), null);
    assert.equal(s.p._cloud!.focusKey, 'p10');
    assert.ok(chip(s, 'The Wall')._icon.firstElementChild!.classList.contains('atlas-node--sel'));
    s.p.destroy();
  });

  test('a window opens a one-ring cloud and drops the chips outside its bounds', async () => {
    const s = await started();
    // Only the chips right of the place fit.
    s.p.openWindowPlace('berlin', { left: 0, top: -200, width: 400, height: 400 });
    await settle();
    assert.deepEqual(s.p._activeLimit, { maxRings: 1, bounds: { left: 0, top: -200, width: 400, height: 400 } });
    const keys = s.p._cloud!.sats.map((x) => x.key);
    assert.ok(keys.length > 0 && keys.length < 5, `some chips are dropped: ${keys}`);
    for (const k of keys) assert.ok(s.p._cloud!.nodePos.get(k)!.dx >= 30);
    for (const e of s.p._cloud!.edges) assert.ok(s.p._cloud!.nodePos.has(e.a) && s.p._cloud!.nodePos.has(e.b));
    // The same request again keeps the open cloud.
    const cloud = s.p._cloud;
    s.p.openWindowPlace('berlin', null);
    assert.equal(s.p._cloud, cloud);
    s.p.destroy();
  });

  test('a search pick on a shape flies to its bounds and lifts maxBounds for the fly', async () => {
    const s = await started();
    s.map.options.maxBounds = 'world';
    assert.equal(s.p.pickPlace(2), true);
    await settle();
    assert.deepEqual(s.map.calls.filter((c) => /^(flyTo|setMaxBounds)/.test(c)), ['setMaxBounds off', 'flyToBounds 4']);
    assert.equal(s.p._activeTag!.slug, 'germany');
    assert.ok(!s.map.calls.some((c) => c.startsWith('panInside')), 'a fly does not pan');
    s.map.fire('zoomend');
    assert.equal(last(s.map.calls), 'setMaxBounds on');
    // A marker pick flies to the place at the pick zoom.
    assert.equal(s.p.pickPlace(1), true);
    assert.ok(s.map.calls.includes('flyTo 52.5,13.4 z10'));
    assert.equal(s.p.pickPlace(99), false);
    s.p.destroy();
  });

  test('close places merge into a cluster; a cluster click fits its places', async () => {
    graph = { tags: [
      { id: 1, slug: 'berlin', name: 'Berlin', kind: 'geo', latitude: 52.5, longitude: 13.4, post_count: 9 },
      { id: 7, slug: 'potsdam', name: 'Potsdam', kind: 'geo', latitude: 52.4, longitude: 13.1, post_count: 1 },
    ] };
    const s = await started();
    assert.equal(s.p._clusters.length, 1);
    const cluster = s.p._clusters[0];
    assert.deepEqual(cluster.ids, [1, 7]);
    assert.equal(cluster.marker._icon.getAttribute('aria-label'), '2 places: Berlin and 1 more');
    assert.ok(!s.p._markerLayer.layers.has(marker(s, 7)), 'a clustered marker is off the map');
    cluster.marker.fire('click', {});
    assert.ok(s.map.calls.includes('fitBounds 2'));
    // At the maximum zoom the cluster breaks up.
    s.map.zoom = 18;
    s.map.fire('zoomend');
    assert.equal(s.p._clusters.length, 0);
    assert.ok(s.p._markerLayer.layers.has(marker(s, 7)));
    s.p.destroy();
  });
});
