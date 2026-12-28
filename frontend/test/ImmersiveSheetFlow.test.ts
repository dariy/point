/**
 * ImmersiveSheetViewer — the sheet's render (title, excerpt, tags, actions,
 * footer), the inline EXIF, the comments slot, the open and close controls,
 * the keys, the swipe (bottom and side layouts), the scroller's touch owner,
 * the resize, the kept state from history and the teardown.
 *
 * The gesture callbacks are called directly: linkedom has no touch events.
 * The sheet's height comes from a stub getBoundingClientRect on the sheet.
 * The map slot is not here: it needs the atlas ocean (atlasOcean tests).
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM, click, fire, must, HarnessResizeObserver } from './helpers/dom.ts';
import { pluginHost } from '../src/core/pluginHost.ts';
import { ImmersiveSheetViewer } from '../src/plugins/immersive/ImmersiveSheetViewer.ts';
import type { MediaViewerProps } from '../src/components/shared/MediaViewer.ts';
import type { Post, PostStub } from '../src/api/posts.ts';
import type { MediaItem } from '../src/utils/postMedia.ts';
import { getTheme, setSettings, setTheme, setUser, setNavTags } from '../src/store.ts';
import { resolvedTheme } from '../src/utils/theme.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

const SHEET_H = 400;
const IMAGES: MediaItem[] = [
  { type: 'image', url: '/a.jpg' },
  { type: 'image', url: '/b.jpg' },
];

const POST = {
  id: 3, slug: 'p3', title: 'Sheet <Post>', excerpt: 'See https://example.com/x now',
  view_count: 42,
  tags: [{ id: 1, name: 'Fern', slug: 'fern' }, { id: 2, name: 'Plant', slug: 'plant', inherited: true }],
  media: [{ path: '/a.jpg', metadata: { Make: 'Canon', Model: 'R5', ISOSpeedRatings: 200 } }],
} as unknown as Post;

describe('ImmersiveSheetViewer flow', () => {
  let dom: ReturnType<typeof setupDOM>;
  let navs: { path: string; state?: unknown }[];
  let viewer: ImmersiveSheetViewer | null;
  let closes: number;
  let shared: unknown[];
  const savedImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');

  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/posts/p3' });
    navs = [];
    closes = 0;
    shared = [];
    viewer = null;
    dom.window.addEventListener('app:navigate', (e) => {
      if (e instanceof CustomEvent) navs.push({ path: e.detail.path, state: e.detail.state });
    });
    Object.assign(dom.window, { innerHeight: 800, innerWidth: 1200 });
    Object.assign(globalThis.navigator, { share: async (d: unknown) => { shared.push(d); } });
    Object.defineProperty(globalThis, 'Image', { configurable: true, writable: true, value: class { src = ''; } });
    setSettings({ immersive_nav_direction: 'chronological', immersive_overlay_mode: 'sheet' });
    setUser(null);
    setNavTags([]);
    pluginHost.init([]);
  });

  afterEach(() => {
    viewer?.unmount();
    pluginHost.init([]);
    if (savedImage) Object.defineProperty(globalThis, 'Image', savedImage);
    else Reflect.deleteProperty(globalThis, 'Image');
    dom.body.className = '';
    dom.cleanup();
  });

  const mount = (props: MediaViewerProps = {}) => {
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    // The sheet is measured in _initInteractivity: give every sheet a height
    // before the component renders it.
    const proto = dom.window.HTMLElement.prototype as HTMLElement;
    const savedRect = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const h = this.classList?.contains('immersive-sheet') ? SHEET_H : 0;
      return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: h, width: 0, height: h, toJSON() {} } as DOMRect;
    };
    viewer = new ImmersiveSheetViewer(host, {
      items: IMAGES, post: POST, startIndex: 0, showShare: false,
      onClose: () => { closes++; },
      ...props,
    });
    viewer.mount();
    dom.cleanup = ((orig) => () => { proto.getBoundingClientRect = savedRect; orig(); })(dom.cleanup);
    return viewer;
  };
  const $ = <T extends Element = HTMLElement>(sel: string) => must(dom.document.querySelector<T>(sel), sel);
  const wrapper = () => $('.media-viewer-wrapper');
  const sheet = () => $('.immersive-sheet');
  const isOpen = () => wrapper().classList.contains('sheet-open');
  const lastReplace = () => {
    const e = dom.history.entries.filter((x) => x[0] === 'replace');
    return e[e.length - 1];
  };

  test('the sheet shows the title, a linked excerpt, own tags, views, the actions and the footer', () => {
    setSettings({ immersive_nav_direction: 'chronological', show_view_counts: true, footer_copyright: '© Me' });
    setUser({ id: 1, username: 'me', display_name: 'Me', email: 'me@example.com' });
    pluginHost.init([{ id: 'rss', type: 'service' }]);
    mount({
      editUrl: '/light/posts/3/edit',
      navPrev: { slug: 'p2', title: 'Two' } as PostStub,
      navNext: { slug: 'p4', title: '' } as PostStub,
    });
    assert.ok(wrapper().classList.contains('immersive-sheet-mode'));
    assert.strictEqual($('.immersive-sheet-crumb-current').textContent, 'Sheet <Post>');
    assert.strictEqual($('.immersive-sheet-excerpt a').getAttribute('href'), 'https://example.com/x');
    assert.strictEqual($('.immersive-sheet-meta').textContent, '42 views');
    const tags = [...dom.document.querySelectorAll('.immersive-sheet-tags a')].map((a) => a.textContent?.trim());
    assert.deepStrictEqual(tags, ['Fern']);
    assert.strictEqual($('[data-action="edit"]').getAttribute('href'), '/light/posts/3/edit');
    assert.ok($('[data-action="share"]'));
    const links = [...dom.document.querySelectorAll<HTMLAnchorElement>('.immersive-sheet-postnav')];
    assert.deepStrictEqual(links.map((a) => [a.getAttribute('href'), a.getAttribute('rel'), a.textContent]),
      [['/posts/p2', 'prev', '‹ Two'], ['/posts/p4', 'next', 'Next ›']]);
    assert.ok($('.footer-action-btn[href="/feed.xml"]'));
    assert.ok($('.immersive-sheet-theme'));
    assert.strictEqual(dom.document.querySelector('.immersive-sheet-map'), null, 'no map slot with the atlas off');
  });

  test('no post: an empty sheet; no neighbours: no footer nav; no user: no edit', () => {
    mount({ post: undefined });
    assert.strictEqual(sheet().children.length, 0);
    viewer?.unmount();
    mount({ editUrl: '/light/posts/3/edit' });
    assert.strictEqual(dom.document.querySelector('[data-action="edit"]'), null);
    assert.strictEqual(dom.document.querySelector('.immersive-sheet-postnav-row'), null);
    assert.strictEqual(dom.document.querySelector('.immersive-sheet-meta'), null);
  });

  test('the inline EXIF block follows the active slide', async () => {
    setSettings({ immersive_nav_direction: 'chronological', exif_visibility: 'public' });
    mount({ media: POST.media });
    const exif = $('.immersive-sheet-exif');
    assert.ok(!exif.classList.contains('hidden'));
    assert.ok($('.immersive-sheet-body').classList.contains('has-exif'));
    assert.match(exif.textContent || '', /Camera data/);
    assert.match(exif.textContent || '', /Canon/);
    assert.strictEqual(dom.document.querySelector('.exif-info-btn'), null, 'no floating EXIF control');
    fire(dom.document, 'keydown', { key: 'ArrowRight' });
    await settle();
    viewer?._updateExif();
    assert.strictEqual(viewer?._index, 1);
    assert.ok(exif.classList.contains('hidden'));
    assert.strictEqual(exif.textContent, '');
    assert.ok(!$('.immersive-sheet-body').classList.contains('has-exif'));
  });

  test('the comments slot mounts with the post and unmounts with the viewer', async () => {
    const comps: { post: unknown; unmounted: boolean }[] = [];
    pluginHost._loaded.set('/test/comments.js', Promise.resolve({
      mount(_el: HTMLElement, ctx: { post: unknown }) {
        const c = { post: ctx.post, unmounted: false };
        comps.push(c);
        return { unmount() { c.unmounted = true; } };
      },
    }));
    pluginHost.init([{ id: 'comments', type: 'slot', slot: 'post-comments', entry: '/test/comments.js' }]);
    mount();
    await settle();
    assert.strictEqual(comps.length, 1);
    assert.strictEqual(comps[0].post, POST);
    viewer?.unmount();
    viewer = null;
    assert.ok(comps[0].unmounted);
  });

  test('the hint opens the sheet; a tap on the photo and the grip close it', () => {
    mount();
    assert.strictEqual(viewer?._sheetHeight, SHEET_H);
    click($('.immersive-sheet-hint'));
    assert.ok(isOpen());
    assert.strictEqual(sheet().getAttribute('aria-hidden'), 'false');
    assert.strictEqual(sheet().style.transform, `translateY(-${SHEET_H}px)`);
    assert.strictEqual($('.immersive-visuals').style.transform, `translateY(-${SHEET_H / 2}px)`);
    assert.deepStrictEqual(lastReplace()?.[0], 'replace');

    click($('.immersive-visuals'));
    assert.ok(!isOpen());
    assert.strictEqual(sheet().getAttribute('aria-hidden'), 'true');
    assert.strictEqual(sheet().style.transform, 'translateY(0px)');
    assert.strictEqual(closes, 0, 'a tap on the photo closes the sheet, not the viewer');

    click($('.immersive-sheet-hint'));
    click($('.immersive-sheet-grip'));
    assert.ok(!isOpen());
  });

  test('share sends the page; edit is a plain link; the theme button flips the theme', async () => {
    setUser({ id: 1, username: 'me', display_name: 'Me', email: 'me@example.com' });
    mount({ editUrl: '/light/posts/3/edit' });
    const ev = click($('[data-action="share"]'));
    assert.ok(ev.defaultPrevented);
    await settle();
    assert.strictEqual(shared.length, 1);
    assert.ok(!click($('[data-action="edit"]')).defaultPrevented);
    click($('.immersive-sheet-actions'));
    setTheme('dark');
    click($('.immersive-sheet-theme'));
    // The site default is auto (light here: no matchMedia), so a flip to light
    // goes back to auto.
    assert.strictEqual(resolvedTheme(), 'light');
    click($('.immersive-sheet-theme'));
    assert.strictEqual(getTheme(), 'dark');
  });

  test('a footer link keeps an open sheet on the next post; a modified click is the browser\'s', () => {
    mount({ navNext: { slug: 'p4', title: 'Four' } as PostStub });
    const link = $('.immersive-sheet-postnav');
    const meta = click(link, { button: 0, metaKey: true });
    assert.ok(!meta.defaultPrevented);
    assert.deepStrictEqual(navs, []);
    click(link, { button: 0 });
    assert.deepStrictEqual(navs, [{ path: '/posts/p4', state: undefined }]);
    click($('.immersive-sheet-hint'));
    click($('.immersive-sheet-postnav'), { button: 0 });
    assert.deepStrictEqual(navs[1], { path: '/posts/p4', state: { sheetKept: true } });
    assert.deepStrictEqual(viewer?._postNavState(), { sheetKept: true });
    // A click in the footer that is not on a link does nothing.
    click($('.immersive-sheet-copyright'), { button: 0 });
    assert.strictEqual(navs.length, 2);
  });

  test('ArrowUp opens, then scrolls; ArrowDown scrolls, then closes; Escape closes', () => {
    mount();
    const scroller = $('.immersive-sheet-scroll');
    const scrolls: number[] = [];
    Object.assign(scroller, { scrollTop: 0, scrollBy: (o: { top: number }) => { scrolls.push(o.top); } });
    const up = fire(dom.document, 'keydown', { key: 'ArrowUp' });
    assert.ok(up.defaultPrevented);
    assert.ok(isOpen());
    // At the top: ArrowUp has no room to scroll.
    fire(dom.document, 'keydown', { key: 'ArrowUp' });
    assert.deepStrictEqual(scrolls, []);
    Object.assign(scroller, { scrollHeight: 1000, clientHeight: 300, scrollTop: 0 });
    fire(dom.document, 'keydown', { key: 'ArrowDown' });
    assert.deepStrictEqual(scrolls, [120]);
    scroller.scrollTop = 200;
    fire(dom.document, 'keydown', { key: 'ArrowUp' });
    assert.deepStrictEqual(scrolls, [120, -120]);
    scroller.scrollTop = 700;
    fire(dom.document, 'keydown', { key: 'ArrowDown' });
    assert.ok(!isOpen(), 'at the bottom ArrowDown closes');
    fire(dom.document, 'keydown', { key: 'ArrowUp' });
    fire(dom.document, 'keydown', { key: 'Escape' });
    assert.ok(!isOpen());
    assert.strictEqual(closes, 0);
  });

  test('keys in a text field are not the sheet\'s', () => {
    mount();
    const input = dom.document.createElement('input');
    $('.immersive-sheet-main').appendChild(input);
    fire(input, 'keydown', { key: 'ArrowUp' });
    assert.ok(!isOpen());
  });

  test('a vertical swipe drags the sheet and snaps to the nearer end', () => {
    const v = mount();
    v._onSwipeMove(5, -100);
    assert.strictEqual(sheet().style.transform, 'translateY(-100px)');
    assert.strictEqual(sheet().style.transition, 'none');
    v._onSwipeCancel();
    assert.ok(!isOpen(), 'under half: the sheet snaps shut');
    v._onSwipeMove(0, -300);
    // The axis is latched: a later sideways move still drives the sheet.
    v._onSwipeMove(-400, -300);
    v._onSwipeCancel();
    assert.ok(isOpen(), 'over half: the sheet snaps open');
    // Dragged past the end, the offset stops at the sheet height.
    v._onSwipeMove(0, -900);
    assert.strictEqual(v._currentOffset, SHEET_H);
    v._onSwipeCommit('down');
    assert.ok(!isOpen());
    v._onSwipeMove(0, -50);
    v._onSwipeCommit('up');
    assert.ok(isOpen());
  });

  test('closed: a swipe down dismisses the viewer; open: a sideways swipe does not step', async () => {
    const steps: number[] = [];
    const v = mount({ onStep: (i) => steps.push(i) });
    v._onSwipeMove(0, 120);
    assert.strictEqual(v._sheetDrag, false);
    v._onSwipeCommit('down');
    assert.strictEqual(closes, 1);
    v._openSheet();
    v._onSwipeMove(-200, 0);
    v._onSwipeCommit('left');
    await wait(300);
    assert.deepStrictEqual(steps, []);
    v._closeSheet();
    v._onSwipeMove(-200, 0);
    v._onSwipeCommit('left');
    await wait(300);
    assert.deepStrictEqual(steps, [1], 'closed: a sideways swipe steps');
    v._onSwipeMove(10, 0);
    v._onSwipeCancel();
    assert.ok(!isOpen());
  });

  test('a touch that the scroller owns scrolls and leaves the sheet alone', () => {
    const v = mount();
    v._openSheet();
    const scroller = $('.immersive-sheet-scroll');
    scroller.scrollTop = 0;
    const inner = $('.immersive-sheet-main');
    const touch = (type: string, x: number, y: number, n = 1) =>
      fire(inner, type, { touches: Array.from({ length: n }, () => ({ clientX: x, clientY: y })) });
    // A drag up at the top: the scroll owns it.
    touch('touchstart', 100, 300);
    touch('touchmove', 100, 300);
    assert.strictEqual(v._touchOwner, null, 'no move yet, no owner');
    const up = touch('touchmove', 100, 250);
    assert.strictEqual(v._touchOwner, 'scroll');
    assert.ok(!up.defaultPrevented);
    v._onSwipeMove(0, -50);
    assert.strictEqual(v._currentOffset, SHEET_H);
    v._onSwipeCommit('up');
    assert.strictEqual(v._touchOwner, null);
    // A drag down at the top: the sheet owns it, and the native scroll stops.
    touch('touchstart', 100, 300);
    const down = touch('touchmove', 100, 360);
    assert.strictEqual(v._touchOwner, 'sheet');
    assert.ok(down.defaultPrevented);
    v._onSwipeMove(0, 60);
    assert.strictEqual(v._currentOffset, SHEET_H - 60);
    // A drag down with the content scrolled: the scroll owns it.
    scroller.scrollTop = 50;
    touch('touchstart', 100, 300);
    touch('touchmove', 100, 360);
    assert.strictEqual(v._touchOwner, 'scroll');
    v._onSwipeCancel();
    assert.strictEqual(v._touchOwner, null);
    // A second finger is a pinch: the scroll owns it.
    touch('touchstart', 100, 300);
    touch('touchmove', 100, 360, 2);
    assert.strictEqual(v._touchOwner, 'scroll');
    // A touch outside the scroller is not tracked.
    v._touchOwner = null;
    fire($('.immersive-visuals'), 'touchstart', { touches: [{ clientX: 0, clientY: 0 }] });
    assert.strictEqual(v._touchInScroll, false);
    fire($('.immersive-visuals'), 'touchmove', { touches: [{ clientX: 0, clientY: 40 }] });
    assert.strictEqual(v._touchOwner, null);
  });

  test('the side layout: the panel slides by class, a swipe up opens, down shuts, then dismisses', async () => {
    const steps: number[] = [];
    const v = mount({ onStep: (i) => steps.push(i) });
    v._applySide(true);
    assert.ok(wrapper().classList.contains('immersive-sheet-side'));
    assert.strictEqual(v._gestureIgnoreSelector(), '.immersive-sheet-side .immersive-sheet');
    v._onSwipeMove(0, -80);
    assert.strictEqual(v._sheetDrag, false, 'the side panel does not drag');
    v._onSwipeCommit('up');
    assert.ok(isOpen());
    assert.strictEqual(sheet().style.transform, '', 'no inline slide in the side layout');
    Object.assign(sheet(), { offsetWidth: 300 });
    assert.strictEqual(v._stageWidth(), 1200 - 300);
    v._onSwipeMove(0, 80);
    v._onSwipeCommit('down');
    assert.ok(!isOpen());
    assert.strictEqual(closes, 0);
    v._onSwipeMove(0, 80);
    v._onSwipeCommit('down');
    assert.strictEqual(closes, 1);
    // A sideways swipe steps with the panel shut or open.
    v._onSwipeMove(-200, 0);
    v._onSwipeCommit('left');
    await wait(300);
    assert.deepStrictEqual(steps, [1]);
    // The same verdict again changes nothing; back to the bottom keeps the state.
    v._openSheet();
    v._applySide(true);
    v._applySide(false);
    assert.ok(!wrapper().classList.contains('immersive-sheet-side'));
    assert.ok(isOpen());
    assert.strictEqual(sheet().style.transform, `translateY(-${SHEET_H}px)`);
  });

  test('a resize and a sheet resize measure again and keep an open sheet open', () => {
    // Frames run when the test says so: the resize syncs now and after two frames.
    const frames: FrameRequestCallback[] = [];
    Object.assign(globalThis, { requestAnimationFrame: (cb: FrameRequestCallback) => frames.push(cb) });
    const v = mount();
    v._openSheet();
    Object.assign(dom.window, { innerHeight: 300 });
    fire(dom.window, 'resize');
    assert.strictEqual(v._sheetHeight, 300, 'the travel stops at the window height');
    assert.strictEqual(sheet().style.transform, 'translateY(-300px)');
    Object.assign(dom.window, { innerHeight: 800 });
    // A second resize stops the frames of the first.
    fire(dom.window, 'resize');
    while (frames.length) frames.shift()?.(0);
    assert.strictEqual(sheet().style.transform, `translateY(-${SHEET_H}px)`);
    Object.assign(dom.window, { innerHeight: 300 });
    fire(dom.window, 'resize');
    Object.assign(dom.window, { innerHeight: 800 });
    const ro = HarnessResizeObserver.observers.find((o) => !o.disconnected);
    assert.ok(ro);
    ro.trigger();
    assert.strictEqual(v._sheetHeight, SHEET_H);
    assert.strictEqual(sheet().style.transform, `translateY(-${SHEET_H}px)`);
  });

  test('a history entry with a kept sheet opens it at once', () => {
    Object.assign(dom.history, { state: { sheetKept: true } });
    const v = mount();
    assert.ok(isOpen());
    assert.strictEqual(sheet().getAttribute('aria-hidden'), 'false');
    assert.strictEqual(v._currentOffset, SHEET_H);
    assert.strictEqual(sheet().style.transition, 'none', 'no slide');
    Object.assign(dom.history, { state: undefined });
  });

  test('unmount stops the resize listener and the sheet observer', () => {
    const v = mount();
    const ro = v._sheetObserver as unknown as HarnessResizeObserver;
    v.unmount();
    viewer = null;
    assert.strictEqual(v._onResize, null);
    assert.strictEqual(v._sheetObserver, null);
    assert.ok(ro.disconnected);
  });
});
