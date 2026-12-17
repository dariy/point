/**
 * mountAtlasLayerGesture on linkedom: the pointer drag on the handle (move,
 * release, cancel, snap), the tap, the keys, the wheel, the touch pull in
 * `list`, the side layout and the teardown. The geometry is stubbed: the
 * viewport is 400 × 800 px, so the stack positions are list 0, mapList 680
 * (800 minus a 120 px card row) and map 800.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setupDOM } from './helpers/dom.ts';
import { mountAtlasLayerGesture, SPEED_WINDOW_MS, WHEEL_DEBOUNCE_MS } from '../src/plugins/tags-atlas/atlasLayerGesture.ts';
import { getAtlasLayerState, setAtlasLayerState } from '../src/plugins/tags-atlas/atlasLayerState.ts';

let dom: ReturnType<typeof setupDOM>;
let savedMO: PropertyDescriptor | undefined;
let handle: HTMLElement;
let grid: HTMLElement;
let mapEl: HTMLElement;
let unmount: () => void;
let reduced: boolean;
let captured: number[];

/** An event with the fields the gesture reads (Event's own fields are getters). */
function ev(type: string, fields: Record<string, unknown> = {}): Event {
  const e = new Event(type, { bubbles: true, cancelable: fields.cancelable !== false });
  for (const [k, v] of Object.entries(fields)) Object.defineProperty(e, k, { value: v });
  return e;
}

const pointer = (target: Element, type: string, x: number, y: number, t: number, extra: Record<string, unknown> = {}) =>
  target.dispatchEvent(ev(type, { pointerId: 1, pointerType: 'touch', button: 0, clientX: x, clientY: y, timeStamp: t, ...extra }));

const touch = (target: Element, type: string, x: number, y: number, t: number, cancelable = true) => {
  const pt = { identifier: 5, clientX: x, clientY: y };
  return target.dispatchEvent(ev(type, {
    touches: type === 'touchend' ? [] : [pt], changedTouches: [pt], timeStamp: t, cancelable,
  }));
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const body = () => document.body;

function mount(state: 'list' | 'mapList' | 'map', handleTop: number) {
  setAtlasLayerState(state);
  handle.getBoundingClientRect = () => ({ top: handleTop, left: 0, width: 400, height: 30, right: 400, bottom: handleTop + 30 }) as DOMRect;
  unmount = mountAtlasLayerGesture(handle, () => grid);
}

describe('mountAtlasLayerGesture', () => {
  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body><div class="atlas-layer-map"><div id="tile"></div></div><main class="site-main"><div id="grid"><a id="card">x</a></div></main><div id="handle"></div></body></html>');
    savedMO = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver');
    Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: (dom.window as any).MutationObserver });
    Object.assign(dom.window, { innerHeight: 800, innerWidth: 400, scrollY: 0 });
    reduced = false;
    globalThis.matchMedia = ((q: string) => ({ matches: reduced && q.includes('reduce'), media: q })) as typeof matchMedia;
    handle = document.getElementById('handle')!;
    grid = document.getElementById('grid')!;
    mapEl = document.querySelector<HTMLElement>('.atlas-layer-map')!;
    captured = [];
    handle.setPointerCapture = (id: number) => { captured.push(id); };
  });
  afterEach(() => {
    unmount?.();
    if (savedMO) Object.defineProperty(globalThis, 'MutationObserver', savedMO);
    else Reflect.deleteProperty(globalThis, 'MutationObserver');
    dom.cleanup();
  });

  test('the live region and aria-expanded follow the state', async () => {
    mount('list', 0);
    const live = handle.querySelector('.atlas-layer-handle__live')!;
    assert.equal(live.textContent, 'List');
    assert.equal(handle.getAttribute('aria-expanded'), 'false');
    setAtlasLayerState('map');
    await wait(0);
    assert.equal(live.textContent, 'Map only');
    assert.equal(handle.getAttribute('aria-expanded'), 'true');
    unmount();
    assert.equal(handle.querySelector('.atlas-layer-handle__live'), null);
  });

  test('a tap on the handle cycles the state', () => {
    mount('list', 0);
    pointer(handle, 'pointerdown', 100, 10, 0);
    assert.deepEqual(captured, [1], 'the handle captures the pointer at once');
    pointer(handle, 'pointerup', 101, 11, 80);
    assert.equal(getAtlasLayerState(), 'mapList');
  });

  test('a tap on a card in mapList does not change the state', () => {
    mount('mapList', 680);
    const card = document.getElementById('card')!;
    pointer(card, 'pointerdown', 100, 700, 0);
    pointer(card, 'pointerup', 100, 700, 50);
    assert.equal(getAtlasLayerState(), 'mapList');
  });

  test('a gesture on the map or with a right mouse button is not a layer gesture', () => {
    mount('mapList', 680);
    const tile = document.getElementById('tile')!;
    pointer(tile, 'pointerdown', 100, 100, 0);
    pointer(tile, 'pointermove', 100, 300, 50);
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
    pointer(tile, 'pointerup', 100, 300, 60);
    pointer(handle, 'pointerdown', 100, 690, 0, { pointerType: 'mouse', button: 2 });
    pointer(handle, 'pointerup', 100, 690, 50, { pointerType: 'mouse', button: 2 });
    assert.equal(getAtlasLayerState(), 'mapList');
  });

  test('a slow drag down from mapList follows the finger and snaps to map', async () => {
    mount('mapList', 680);
    pointer(handle, 'pointerdown', 100, 690, 0);
    pointer(handle, 'pointermove', 100, 700, 10);
    assert.ok(body().hasAttribute('data-atlas-dragging'));
    // The handle follows: 680 + 10 px; the list height is 800 − 690.
    assert.equal(body().style.getPropertyValue('--atlas-layer-list-h'), '110px');
    pointer(handle, 'pointermove', 100, 790, 10 + 2 * SPEED_WINDOW_MS);
    pointer(handle, 'pointermove', 100, 790, 10 + 4 * SPEED_WINDOW_MS);
    assert.equal(body().dataset.atlasDragTarget, 'map');
    pointer(handle, 'pointerup', 100, 790, 10 + 4 * SPEED_WINDOW_MS);
    // The handle slides to its snap position, then the state changes.
    assert.ok(body().hasAttribute('data-atlas-snapping'));
    assert.equal(body().style.getPropertyValue('--atlas-layer-list-h'), '0px');
    assert.equal(getAtlasLayerState(), 'mapList');
    // A new press during the snap is ignored.
    pointer(handle, 'pointerdown', 100, 690, 500);
    await wait(260);
    assert.equal(getAtlasLayerState(), 'map');
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
    assert.ok(!body().hasAttribute('data-atlas-snapping'));
    assert.equal(body().style.getPropertyValue('--atlas-layer-list-h'), '');
  });

  test('a fast flick up moves one state, with no slide under reduced motion', () => {
    reduced = true;
    mount('map', 770);
    pointer(handle, 'pointerdown', 100, 780, 0);
    pointer(handle, 'pointermove', 100, 760, 10);
    pointer(handle, 'pointermove', 100, 740, 20);
    pointer(handle, 'pointerup', 100, 740, 20);
    assert.equal(getAtlasLayerState(), 'mapList');
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
  });

  test('a cancelled drag goes back to its state', () => {
    reduced = true;
    mount('mapList', 680);
    pointer(handle, 'pointerdown', 100, 690, 0);
    pointer(handle, 'pointermove', 100, 200, 300);
    assert.equal(body().dataset.atlasDragTarget, 'list');
    pointer(handle, 'pointercancel', 100, 200, 600);
    assert.equal(getAtlasLayerState(), 'mapList');
  });

  test('the footer bar sets the layer height for the drag', () => {
    reduced = true;
    const footer = document.createElement('div');
    footer.id = 'footer-mount';
    footer.getBoundingClientRect = () => ({ top: 740, bottom: 780, height: 40 }) as DOMRect;
    body().append(footer);
    mount('mapList', 600);
    pointer(footer, 'pointerdown', 100, 760, 0);
    pointer(footer, 'pointermove', 100, 770, 10);
    assert.equal(body().style.getPropertyValue('--atlas-layer-footer-h'), '40px');
    // The layer is 780 px high: the list height is 780 − (600 + 10).
    assert.equal(body().style.getPropertyValue('--atlas-layer-list-h'), '170px');
    pointer(footer, 'pointerup', 100, 770, 400);
  });

  test('the side layout drags the handle in x and widens the map', () => {
    reduced = true;
    body().setAttribute('data-atlas-side', '');
    mount('mapList', 0);
    pointer(handle, 'pointerdown', 100, 300, 0);
    pointer(handle, 'pointermove', 140, 302, 10);
    // sidePositions(400, 0, 30): mapList 0; the map width is 40 + 30.
    assert.equal(body().style.getPropertyValue('--atlas-layer-map-w'), '70px');
    pointer(handle, 'pointermove', 400, 302, 10 + 2 * SPEED_WINDOW_MS);
    pointer(handle, 'pointermove', 400, 302, 10 + 4 * SPEED_WINDOW_MS);
    pointer(handle, 'pointerup', 400, 302, 10 + 4 * SPEED_WINDOW_MS);
    assert.equal(getAtlasLayerState(), 'map');
  });

  test('keys on the handle step the state', () => {
    mount('list', 0);
    const key = (k: string, target: Element = handle) => {
      const e = ev('keydown', { key: k });
      target.dispatchEvent(e);
      return e.defaultPrevented;
    };
    assert.equal(key('Enter'), true);
    assert.equal(getAtlasLayerState(), 'mapList');
    key('ArrowDown');
    assert.equal(getAtlasLayerState(), 'map');
    key('Escape');
    assert.equal(getAtlasLayerState(), 'list');
    assert.equal(key('x'), false);
    const live = handle.querySelector('.atlas-layer-handle__live')!;
    assert.equal(key('Enter', live), false, 'a key on a child is not the handle');
    assert.equal(getAtlasLayerState(), 'list');
  });

  test('one wheel gesture moves one state', async () => {
    mount('list', 0);
    const wheel = (dy: number) => handle.dispatchEvent(ev('wheel', { deltaY: dy }));
    wheel(30);
    wheel(30);
    assert.equal(getAtlasLayerState(), 'mapList');
    await wait(WHEEL_DEBOUNCE_MS + 20);
    wheel(-30);
    assert.equal(getAtlasLayerState(), 'list');
    await wait(WHEEL_DEBOUNCE_MS + 20);
    wheel(0);
    assert.equal(getAtlasLayerState(), 'list');
  });

  test('a pull down on the list at scroll top opens the map', () => {
    reduced = true;
    mount('list', 0);
    const card = document.getElementById('card')!;
    touch(card, 'touchstart', 100, 100, 0);
    // Under the lock distance the page is held still.
    const e = ev('touchmove', { touches: [{ identifier: 5, clientX: 100, clientY: 104 }], changedTouches: [{ identifier: 5, clientX: 100, clientY: 104 }], timeStamp: 5 });
    card.dispatchEvent(e);
    assert.equal(e.defaultPrevented, true);
    touch(card, 'touchmove', 100, 140, 10);
    assert.ok(body().hasAttribute('data-atlas-dragging'));
    touch(card, 'touchmove', 100, 400, 10 + 2 * SPEED_WINDOW_MS);
    touch(card, 'touchmove', 100, 720, 10 + 4 * SPEED_WINDOW_MS);
    touch(card, 'touchend', 100, 720, 10 + 4 * SPEED_WINDOW_MS);
    assert.equal(getAtlasLayerState(), 'mapList');
  });

  test('a pull up, a scrolled list or a cancelled pull does not open the map', () => {
    reduced = true;
    mount('list', 0);
    const card = document.getElementById('card')!;
    touch(card, 'touchstart', 100, 300, 0);
    touch(card, 'touchmove', 100, 250, 10);
    touch(card, 'touchend', 100, 250, 20);
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
    Object.assign(dom.window, { scrollY: 200 });
    touch(card, 'touchstart', 100, 300, 0);
    touch(card, 'touchmove', 100, 350, 10);
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
    touch(card, 'touchend', 100, 350, 20);
    Object.assign(dom.window, { scrollY: 0 });
    touch(card, 'touchstart', 100, 100, 0);
    touch(card, 'touchmove', 100, 300, 10);
    touch(card, 'touchcancel', 100, 300, 20);
    assert.equal(getAtlasLayerState(), 'list');
    // A touch on the handle is the pointer path, not a pull.
    touch(handle, 'touchstart', 100, 10, 0);
    touch(handle, 'touchmove', 100, 200, 10);
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
  });

  test('the teardown ends a drag in progress and removes the listeners', () => {
    mount('mapList', 680);
    pointer(handle, 'pointerdown', 100, 690, 0);
    pointer(handle, 'pointermove', 100, 720, 10);
    assert.ok(body().hasAttribute('data-atlas-dragging'));
    unmount();
    assert.ok(!body().hasAttribute('data-atlas-dragging'));
    assert.ok(!body().hasAttribute('data-atlas-settling'));
    pointer(handle, 'pointerdown', 100, 10, 0);
    pointer(handle, 'pointerup', 100, 10, 50);
    assert.equal(getAtlasLayerState(), 'mapList');
    unmount = () => {};
  });
});
