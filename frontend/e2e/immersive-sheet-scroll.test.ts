// The bottom sheet of the sheet viewer, in portrait on a touch device.
//
// 1. The open sheet stops under the chrome cluster. The map of the sheet (the
//    atlas ocean, above the cluster) is clipped to the scroller, so it does not
//    cover the close and share buttons.
// 2. One touch in the scroller has one owner (ImmersiveSheetViewer.ts::
//    _wireSheetScroll). A drag down with the scroll at the top drags the
//    sheet. All other drags scroll the content and do not move the sheet.
//
// The drags are real touches (CDP Input.dispatchTouchEvent), because the test
// is about the native scroll. Thus Chromium only.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { launchFor, touchOnly, onIpad } from './devices.ts';

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:8001';
const PW = crypto.createHash('sha256').update('devpassword').digest('hex');
const SLUG = 'scroll-probe';
const VIEWPORT = { width: 640, height: 760 };

describe('Immersive bottom sheet: buttons and scroll', { skip: onIpad ? 'CDP touch is Chromium only' : false }, () => {
  let browser: Browser | undefined;
  let ctx: BrowserContext;
  let page: Page;
  let cdp: CDPSession;
  let cookie = '';

  const api = (p: string, body: unknown, method = 'POST') =>
    fetch(BASE + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: 'session=' + cookie } : {}) },
      body: JSON.stringify(body),
    });

  before(async () => {
    const touch = { hasTouch: true, isMobile: true, viewport: VIEWPORT };
    ({ browser, context: ctx } = await launchFor(undefined, touch, { hasTouch: true }));
    page = await ctx.newPage();
    await page.addInitScript(() => { localStorage.removeItem('atlasLayerState'); localStorage.removeItem('pointerFine'); });
    await touchOnly(page);
    await page.route(/arcgisonline\.com/, (route) => route.abort());
    cdp = await ctx.newCDPSession(page);

    const setup = await api('/api/setup', { name: PW, blog_title: 'E2E Blog', author_name: 'E2E User', email: 'e2e@example.com' });
    if (!setup.ok) throw new Error('Setup failed: ' + setup.status);
    const login = await api('/api/auth/login', { username: 'the_owner', name: PW });
    if (!login.ok) throw new Error('Login failed: ' + login.status);
    cookie = ((login.headers.get('set-cookie') || '').match(/session=([^;]+)/) || [])[1] || '';
    const vis = await api('/api/settings', { tags_visibility: 'all' }, 'PUT');
    if (!vis.ok) throw new Error('Settings failed: ' + vis.status);
    const on = await api('/api/plugins/immersive-sheet', { enabled: true }, 'PATCH');
    if (!on.ok) throw new Error('immersive-sheet on: ' + on.status);
    const tag = await api('/api/tags', { name: 'Scrollton', slug: 'scrollton', kind: 'place', latitude: 45.6, longitude: 25.9 });
    if (!tag.ok) throw new Error('Tag creation failed: ' + (await tag.text()));
    // A long excerpt: the sheet content is higher than the screen.
    const excerpt = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of a long excerpt that makes the sheet scroll.`).join('\n\n');
    const res = await api('/api/posts', {
      title: 'Scroll probe', slug: SLUG, content: 'Body of the post.', excerpt,
      status: 'published', tags: ['scrollton'], immersive_mode: 'immersive',
    });
    if (!res.ok) throw new Error('Post creation failed: ' + (await res.text()));
  });

  after(async () => {
    await browser?.close();
  });

  // Transitions only: the hint chevron bobs in an infinite CSS animation.
  const settled = () => page.waitForFunction(() => document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== 'running'));

  /** One real touch drag from (x, y) by dy, in steps 10ms apart. */
  const drag = async (x: number, y: number, dy: number) => {
    const t0 = Date.now() / 1000;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', py: number, i: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: py }], timestamp: t0 + i * 0.01 });
    await touch('touchStart', y, 0);
    for (let i = 1; i <= 12; i++) await touch('touchMove', y + (dy * i) / 12, i);
    await touch('touchEnd', y + dy, 13);
    // The sheet slide (a transform transition) and the scroll come to rest.
    await page.waitForTimeout(500);
    await settled();
  };

  const state = () => page.evaluate(() => {
    const r = (sel: string) => {
      const b = document.querySelector(sel)?.getBoundingClientRect();
      return b ? { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom } : null;
    };
    const scroller = document.querySelector<HTMLElement>('.immersive-sheet-scroll')!;
    return {
      open: !!document.querySelector('.immersive-sheet-mode.sheet-open'),
      scrollTop: scroller.scrollTop,
      room: scroller.scrollHeight - scroller.clientHeight,
      sheet: r('.immersive-sheet'),
      scroller: r('.immersive-sheet-scroll'),
      close: r('.lightbox-close'),
      share: r('.carousel-share-btn'),
      slot: r('.immersive-sheet-map'),
    };
  });

  const openSheet = async () => {
    await page.goto('about:blank');
    await page.goto(`${BASE}/posts/${SLUG}#1`);
    await page.mouse.move(5, 5);
    await page.mouse.move(0, 0);
    await page.locator('.immersive-sheet-hint').waitFor({ state: 'visible' });
    await page.locator('.immersive-sheet-hint').click();
    await page.waitForFunction(() => document.querySelector('.immersive-sheet-mode.sheet-open'));
    await page.waitForTimeout(500);
    await settled();
  };

  it('the open sheet and its map stop under the close and share buttons', async () => {
    await openSheet();
    const s = await state();
    const text = JSON.stringify(s);
    assert.ok(s.slot, 'the post has a map slot: ' + text);
    assert.ok(s.close && s.share, 'the buttons show: ' + text);
    assert.ok(s.sheet!.y >= s.close!.bottom, 'the sheet starts under the close button: ' + text);
    assert.ok(s.sheet!.y >= s.share!.bottom, 'the sheet starts under the share button: ' + text);
    // A tap on each button reaches the button, not the map above the viewer.
    for (const sel of ['.lightbox-close', '.carousel-share-btn']) {
      const hit = await page.evaluate((sel) => {
        const b = document.querySelector(sel)!.getBoundingClientRect();
        const el = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return !!el?.closest(sel);
      }, sel);
      assert.ok(hit, `${sel} is on top at its centre: ` + text);
    }
  });

  it('a drag in the content scrolls it; a drag down from the top shuts the sheet', async () => {
    await openSheet();
    const s0 = await state();
    assert.ok(s0.room > 200, 'the content is higher than the sheet: ' + JSON.stringify(s0));
    // Left of the map column, in the text.
    const x = s0.scroller!.x + 40;
    const y = s0.scroller!.y + s0.scroller!.h * 0.5;

    await drag(x, y + 120, -240);
    const s1 = await state();
    assert.ok(s1.open, 'a drag up keeps the sheet open: ' + JSON.stringify(s1));
    assert.ok(s1.scrollTop > 100, 'a drag up scrolls the content: ' + JSON.stringify(s1));

    // A drag down in scrolled content scrolls back. The sheet stays open, also
    // when the scroll gets to the top in the same drag.
    await drag(x, y - 120, 300);
    const s2 = await state();
    assert.ok(s2.open, 'a drag down in scrolled content keeps the sheet open: ' + JSON.stringify(s2));
    assert.ok(s2.scrollTop < s1.scrollTop, 'a drag down scrolls the content back: ' + JSON.stringify(s2));
    assert.equal(s2.sheet!.y, s0.sheet!.y, 'the sheet did not move: ' + JSON.stringify(s2));

    // A second drag down gets the scroll to the top, if the first did not.
    if (s2.scrollTop > 0) await drag(x, y - 120, 300);
    const s3 = await state();
    assert.ok(s3.scrollTop <= 0, 'the content is at the top: ' + JSON.stringify(s3));
    assert.ok(s3.open, 'still open: ' + JSON.stringify(s3));

    // At the top, a drag down drags the sheet and shuts it.
    await drag(x, y - 120, 300);
    const s4 = await state();
    assert.ok(!s4.open, 'a drag down from the top shuts the sheet: ' + JSON.stringify(s4));
  });
});
