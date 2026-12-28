/**
 * MediaViewer — the drag, the peek of the next slide, the cross-post step,
 * the neighbour preload (and its error path), the keys, the pinch and the
 * EXIF control. The gesture callbacks are called directly: linkedom has no
 * touch events.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { mock } from './helpers/mock.ts';
import type { MediaItem } from '../src/utils/postMedia.ts';
import type { PostStub } from '../src/api/posts.ts';
import { clearPostReadCache } from '../src/api/posts.ts';
import { MediaViewer } from '../src/components/shared/MediaViewer.ts';
import type { MediaViewerProps } from '../src/components/shared/MediaViewer.ts';
import { setSettings, setUser } from '../src/store.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const IMAGES: MediaItem[] = [
  { type: 'image', url: '/a.jpg' },
  { type: 'image', url: '/b.jpg' },
  { type: 'image', url: '/c.jpg' },
];

describe('MediaViewer flow', () => {
  let dom: ReturnType<typeof setupDOM>;
  let navs: { path: string; state?: unknown }[];
  let fetched: string[];
  let reply: (url: string) => { ok: boolean; status: number; body: unknown };
  let viewer: MediaViewer | null;
  const savedImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  const savedFetch = globalThis.fetch;

  beforeEach(() => {
    dom = setupDOM();
    clearPostReadCache();
    navs = [];
    fetched = [];
    viewer = null;
    dom.window.addEventListener('app:navigate', (e) => {
      if (e instanceof CustomEvent) navs.push({ path: e.detail.path, state: e.detail.state });
    });
    setSettings({ immersive_nav_direction: 'chronological' });
    setUser(null);
    Object.defineProperty(globalThis, 'Image', { configurable: true, writable: true, value: class { src = ''; } });
    reply = () => ({ ok: false, status: 404, body: { error: 'not found' } });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      return jsonResponse(reply(url));
    }) as typeof fetch;
  });

  afterEach(() => {
    viewer?.unmount();
    globalThis.fetch = savedFetch;
    if (savedImage) Object.defineProperty(globalThis, 'Image', savedImage);
    else Reflect.deleteProperty(globalThis, 'Image');
    dom.body.classList.remove('ui-hidden');
    dom.cleanup();
  });

  // Mount into a host, not <body>: unmount() empties its container, and the
  // seamless hand-off parks the ghost on <body>.
  const mount = (props: MediaViewerProps) => {
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    viewer = new MediaViewer(host, { showShare: false, ...props });
    viewer.mount();
    return viewer;
  };
  const slides = () => [...dom.document.querySelectorAll<HTMLElement>('.carousel-slide:not(.edge-ghost)')];
  const activeIndex = () => slides().findIndex((s) => s.classList.contains('active'));
  const gesture = (v: MediaViewer) => must(v._gesture, 'a gesture controller')._opts;

  test('a horizontal drag moves the slide and peeks the next one in; a release puts both back', async () => {
    const v = mount({ items: IMAGES, startIndex: 1 });
    dom.window.innerWidth = 400;
    const [prev, active, next] = slides();

    v._onSwipeMove(-100, 0);
    assert.strictEqual(active.style.transform, 'translateX(-100px)');
    assert.strictEqual(active.style.opacity, '0.75');
    assert.strictEqual(next.style.transform, 'translateX(300px)');
    assert.strictEqual(next.style.opacity, '0.25');
    assert.strictEqual(next.style.zIndex, '11');
    assert.strictEqual(v._peekDir, 'fwd');

    // A change of direction peeks the other neighbour and clears the first.
    v._onSwipeMove(100, 0);
    assert.strictEqual(prev.style.transform, 'translateX(-300px)');
    assert.strictEqual(next.style.transform, '');
    assert.ok(v._peekEl === prev, 'the back neighbour peeks');

    v._onSwipeCancel();
    assert.strictEqual(active.style.transform, '');
    assert.strictEqual(active.style.opacity, '1');
    assert.strictEqual(prev.style.transform, 'translateX(-400px)', 'the peek slides back off');
    await wait(320);
    assert.ok(v._peekEl === null, 'the peek is cleared');
    assert.strictEqual(prev.style.transform, '');
  });

  test('a vertical drag down shrinks the photo, a drag up keeps it, and a swipe down closes', () => {
    let closed = 0;
    const v = mount({ items: IMAGES, onClose: () => { closed++; } });
    dom.window.innerHeight = 800;
    const [active] = slides();

    v._onSwipeMove(0, 200);
    assert.strictEqual(active.style.transform, 'translateY(200px) scale(0.75)');
    assert.strictEqual(active.style.opacity, '0.75');
    v._onSwipeMove(0, -50);
    assert.strictEqual(active.style.transform, '');
    assert.strictEqual(active.style.opacity, '1');

    v._onSwipeCommit('up');
    assert.strictEqual(closed, 0);
    v._onSwipeCommit('down');
    assert.strictEqual(closed, 1);
  });

  test('a drag at a blocked edge rubber-bands and a commit there snaps back', () => {
    const v = mount({ items: IMAGES, startIndex: 0 });
    dom.window.innerWidth = 400;
    const [active] = slides();

    // A long drag: the rubber band keeps it inside the width, and the fade
    // goes past 0.7 of the width, so the opacity stops at its floor.
    v._onSwipeMove(4000, 0);
    const moved = Number(/translateX\((.+)px\)/.exec(active.style.transform)?.[1]);
    assert.ok(moved > 280 && moved < 400, `rubber-banded: ${moved}`);
    assert.strictEqual(active.style.opacity, '0.3', 'no neighbour: the opacity has a floor');

    v._onSwipeCommit('right');
    assert.strictEqual(activeIndex(), 0);
    assert.strictEqual(active.style.transform, '');
  });

  test('a committed swipe inside the post slides to the next photo and reports the step', async () => {
    const steps: number[] = [];
    const v = mount({ items: IMAGES, onStep: (i) => steps.push(i) });
    v._onSwipeMove(-50, 0);
    v._onSwipeCommit('left');
    const [a, b] = slides();
    assert.strictEqual(b.style.transform, 'translateX(0)');
    assert.strictEqual(b.style.opacity, '1');
    await wait(300);
    assert.strictEqual(activeIndex(), 1);
    assert.strictEqual(a.style.cssText, '');
    assert.ok(dom.document.querySelectorAll('.carousel-dot')[1].classList.contains('active'));
    assert.deepStrictEqual(steps, [1]);
  });

  test('the neighbour preload builds a ghost of the edge photo, and a swipe across lands on it with no fade', async (t) => {
    reply = (url) => {
      if (url.includes('/api/posts/slug/next-post')) {
        return { ok: true, status: 200, body: { id: 9, slug: 'next-post', content_html: '<p><img src="/n1.jpg"></p><p><img src="/n2.jpg"></p>' } };
      }
      return { ok: true, status: 200, body: {} };
    };
    const v = mount({ items: [IMAGES[0]], navNext: mock<PostStub>({ slug: 'next-post' }) });
    await settle();
    assert.ok(fetched.some((u) => u.includes('/api/posts/slug/next-post')));
    assert.ok(fetched.some((u) => u.includes('/api/posts/9/navigation')), 'the nav cache is warmed');
    const ghost = must(dom.document.querySelector<HTMLElement>('.edge-ghost'), 'the ghost');
    assert.strictEqual(ghost.dataset.edge, 'fwd');
    assert.strictEqual(must(ghost.querySelector('img'), 'ghost img').getAttribute('src'), '/n1.jpg');
    assert.strictEqual(v._edge.fwd?.index, 0);

    // Fake timers from here: the hand-off arms a 2 s ghost cleanup that must
    // run before the test's DOM is torn down.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    v._onSwipeMove(-80, 0);
    assert.ok(v._peekEl === ghost, 'the ghost peeks in at the post edge');
    v._onSwipeCommit('left');
    t.mock.timers.tick(300);
    assert.strictEqual(ghost.id, 'seamless-ghost');
    assert.ok(ghost.parentElement === dom.body, 'the ghost is parked on <body>');
    assert.deepStrictEqual(navs.map((n) => n.path), ['/posts/next-post']);

    // The next viewer takes the ghost in place of its first slide: no fade.
    v.unmount();
    viewer = null;
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    const next = new MediaViewer(host, { showShare: false, items: [{ type: 'image', url: '/n1.jpg' }] });
    next.mount();
    assert.ok(dom.document.getElementById('seamless-ghost') === null, 'the ghost id is dropped');
    const first = must(host.querySelector<HTMLElement>('.carousel-slide'), 'slide');
    assert.ok(first === ghost, 'the ghost is the first slide');
    assert.strictEqual(first.dataset.index, '0');
    assert.ok(!first.classList.contains('immersive-fade-in'));
    t.mock.timers.runAll();
    assert.ok(first.isConnected, 'the 2 s cleanup leaves an adopted ghost in place');
    next.unmount();
  });

  test('a seamless ghost with no slide to replace is removed', () => {
    const ghost = dom.document.createElement('div');
    ghost.id = 'seamless-ghost';
    dom.body.appendChild(ghost);
    const v = mount({ items: IMAGES, startIndex: 0 });
    // Arm the hand-off through a crossing, then mount a viewer with no slide at the index.
    v._ghost.fwd = ghost;
    v._index = 2;
    v._navigatePost('fwd', { seamless: true });
    assert.strictEqual(navs.length, 0, 'no target: no navigation');
  });

  test('a failed neighbour load leaves no ghost and the crossing fades', async () => {
    const v = mount({
      items: [IMAGES[0]],
      navPrev: mock<PostStub>({ slug: 'gone' }),
      navNext: mock<PostStub>({ slug: 'text-only' }),
    });
    reply = (url) => url.includes('text-only')
      ? { ok: true, status: 200, body: { id: 3, slug: 'text-only', content_html: '<p>Only words.</p>' } }
      : { ok: false, status: 500, body: { error: 'boom' } };
    clearPostReadCache();
    await v._preloadNeighbors();
    assert.ok(dom.document.querySelector('.edge-ghost') === null, 'no ghost');
    assert.strictEqual(v._edge.back, null);

    v._onSwipeCommit('right');
    assert.ok(must(dom.document.querySelector('.immersive-visuals'), 'visuals').classList.contains('immersive-fade-out'));
    await wait(320);
    assert.deepStrictEqual(navs.map((n) => n.path), ['/posts/gone']);
  });

  test('a step back lands on the last photo of the previous post', async () => {
    reply = () => ({ ok: true, status: 200, body: { id: 4, slug: 'prev', content_html: '<p><img src="/p1.jpg"></p><p><img src="/p2.jpg"></p>' } });
    const v = mount({ items: [IMAGES[0]], navPrev: mock<PostStub>({ slug: 'prev' }) });
    await settle();
    assert.strictEqual(v._edge.back?.index, 1);
    fire(dom.document, 'keydown', { key: 'ArrowLeft' });
    await wait(320);
    assert.deepStrictEqual(navs.map((n) => n.path), ['/posts/prev#2']);
  });

  test('the keys step, jump to the ends, hide the UI and close', () => {
    let closed = 0;
    const v = mount({ items: IMAGES, onClose: () => { closed++; } });
    fire(dom.document, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(activeIndex(), 1);
    fire(dom.document, 'keydown', { key: 'PageUp' });
    assert.strictEqual(activeIndex(), 0);
    fire(dom.document, 'keydown', { key: 'End' });
    assert.strictEqual(activeIndex(), 2);
    fire(dom.document, 'keydown', { key: 'Home' });
    assert.strictEqual(activeIndex(), 0);

    // Space hides the UI only after the minimum show time; then shows it again.
    v._lastShowTime = 0;
    fire(dom.document, 'keydown', { key: ' ' });
    assert.ok(dom.body.classList.contains('ui-hidden'));
    fire(dom.document, 'keydown', { key: ' ' });
    assert.ok(!dom.body.classList.contains('ui-hidden'));

    fire(dom.document, 'keydown', { key: 'Escape' });
    assert.strictEqual(closed, 1);

    // A key typed in a field is not the viewer's.
    const input = dom.document.createElement('input');
    dom.body.appendChild(input);
    fire(input, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(activeIndex(), 0);
  });

  test('the trackpad steps only at 1x', () => {
    const v = mount({ items: IMAGES });
    must(v._trackpad, 'trackpad').onHorizontal('left');
    assert.strictEqual(activeIndex(), 1);
    v._zoomState.scale = 2;
    must(v._trackpad, 'trackpad').onHorizontal('right');
    assert.strictEqual(activeIndex(), 1);
  });

  test('a pinch zooms about the focal point, a pan moves, and the end clamps the pan', () => {
    const v = mount({ items: IMAGES });
    dom.window.innerWidth = 400;
    dom.window.innerHeight = 400;
    const wrapper = must(dom.document.querySelector('.media-viewer-wrapper'), 'wrapper');
    const opts = gesture(v);
    const [active] = slides();

    must(opts.onPinchMove)(2, 300, 200);
    assert.strictEqual(v._zoomState.scale, 2);
    assert.strictEqual(v._zoomState.x, -100);
    assert.ok(wrapper.classList.contains('zoomed'));
    assert.strictEqual(active.style.transform, 'translate(-100px, 0px) scale(2)');

    // A pinch past the bound does not change the scale.
    must(opts.onPinchMove)(1000, 200, 200);
    const max = v._zoomState.scale;
    must(opts.onPinchMove)(10, 200, 200);
    assert.strictEqual(v._zoomState.scale, max);

    must(opts.onPinchMove)(2 / max, 200, 200);
    must(opts.onPanMove)(-500, 0);
    must(opts.onPinchEnd)();
    assert.strictEqual(v._zoomState.x, -200, 'the pan is clamped to the edge');
    assert.strictEqual(active.style.transition, 'transform 0.2s ease');

    // While zoomed, a swipe pans and a release clamps; a panel click does not step.
    v._onSwipeMove(10, 0);
    v._onSwipeCancel();
    click(must(dom.document.querySelector('.immersive-nav-next'), 'next panel'));
    assert.strictEqual(activeIndex(), 0);
    // Escape resets the zoom; a double tap at 1x zooms, a second one resets.
    fire(dom.document, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(activeIndex(), 0, 'keys other than Escape are ignored while zoomed');
    fire(dom.document, 'keydown', { key: 'Escape' });
    assert.strictEqual(v._zoomState.scale, 1);
    must(opts.onDoubleTap)(100, 100);
    assert.ok(v._zoomState.scale > 1);
    must(opts.onDoubleTap)(100, 100);
    assert.strictEqual(v._zoomState.scale, 1);

    // A pinch back below 1x drops to fit on release.
    must(opts.onPinchMove)(0.8, 200, 200);
    must(opts.onPinchEnd)();
    assert.strictEqual(v._zoomState.scale, 1);
    assert.ok(!wrapper.classList.contains('zoomed'));
  });

  test('a tap toggles the UI, a tap on a control does not, and a background click closes', () => {
    let closed = 0;
    const v = mount({ items: IMAGES, onClose: () => { closed++; }, showClose: true });
    const opts = gesture(v);
    must(opts.onTap)(10, 10);
    assert.ok(dom.body.classList.contains('ui-hidden'));
    must(opts.onTap)(10, 10);
    assert.ok(!dom.body.classList.contains('ui-hidden'));
    const btn = must(dom.document.querySelector<HTMLElement>('.lightbox-close'), 'close');
    dom.document.elementFromPoint = () => btn;
    must(opts.onTap)(10, 10);
    assert.ok(!dom.body.classList.contains('ui-hidden'));

    // The click after a tap is the tap's own: ignored.
    const wrapper = must(dom.document.querySelector<HTMLElement>('.media-viewer-wrapper'), 'wrapper');
    click(wrapper);
    assert.strictEqual(closed, 0);
    v._onSwipeMove(0, 0); // no-op move
    // Let the tap window pass, then click the background and a slide.
    const realNow = Date.now;
    Date.now = () => realNow() + 1000;
    try {
      click(wrapper);
      assert.strictEqual(closed, 1);
      click(slides()[0]);
      assert.ok(dom.body.classList.contains('ui-hidden'));
      click(btn);
      assert.strictEqual(closed, 2, 'the close button closes');
    } finally {
      Date.now = realNow;
    }
  });

  test('a panel click on a link under it follows the link', () => {
    const v = mount({ items: IMAGES });
    const link = dom.document.createElement('a');
    link.href = '/elsewhere';
    let followed = 0;
    link.addEventListener('click', (e) => { e.preventDefault(); followed++; });
    dom.body.appendChild(link);
    dom.document.elementFromPoint = () => link;
    click(must(dom.document.querySelector('.immersive-nav-next'), 'next panel'));
    assert.strictEqual(followed, 1);
    assert.strictEqual(activeIndex(), 0);
    assert.strictEqual(v._index, 0);
  });

  test('the EXIF control follows the active slide', () => {
    setSettings({ immersive_nav_direction: 'chronological', exif_visibility: 'public' });
    const v = mount({
      items: IMAGES,
      media: [{ path: '/a.jpg', alt_text: null, metadata: { Model: 'X100' } }, { path: '/b.jpg', alt_text: null, metadata: {} }],
    });
    const btn = must(dom.document.querySelector('.media-viewer-wrapper > button.hidden, .media-viewer-wrapper > button'), 'exif button');
    assert.ok(v._exifMeta);
    assert.ok(!btn.classList.contains('hidden'), 'slide 1 has a model');
    v._goTo(1);
    assert.ok(btn.classList.contains('hidden'), 'slide 2 has no curated field');
  });
});
