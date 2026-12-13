/**
 * PostContent — the article render (body, tags, per-post CSS, nav, arrows),
 * the link, image, EXIF and code-block passes on the body, the immersive
 * hand-off to the post-viewer slot and its close paths, and the teardown of
 * the viewer and the comments.
 *
 * Plugin chunks are put in pluginHost's import cache, so no module loads.
 * window.Prism is a fake with a grammar, so no vendor file loads.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM, fire } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { pluginHost } from '../src/core/pluginHost.ts';
import { PostContent } from '../src/components/public/PostContent.ts';
import type { PostContentProps } from '../src/components/public/PostContent.ts';
import type { Post } from '../src/api/posts.ts';
import { setSettings, setUser, setNavTags, setRoute } from '../src/store.ts';
import { markAtlasOpen } from '../src/utils/atlasReturn.ts';

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

type Mounted = { el: HTMLElement | null; ctx: Record<string, unknown>; unmounted: boolean };

const post = (over: Partial<Post> = {}): Post => ({
  id: 7, slug: 'p7', title: 'Title', excerpt: 'Excerpt text', status: 'published',
  content_html: '<p>Some words here.</p>', published_at: '2026-03-01T10:00:00Z', created_at: '2026-03-01T10:00:00Z',
  tags: [], media: [],
  ...over,
} as Post);

describe('PostContent', () => {
  let dom: ReturnType<typeof setupDOM>;
  let navs: string[];
  let fetched: string[];
  let reply: (url: string) => { ok: boolean; status: number; body: unknown };
  let comp: PostContent | null;
  let viewers: Mounted[];
  let comments: Mounted[];
  const savedFetch = globalThis.fetch;

  const register = (id: string, slot: string, sink: Mounted[]) => {
    const entry = `/test/${id}.js`;
    pluginHost._loaded.set(entry, Promise.resolve({
      mount(el: HTMLElement | null, ctx: Record<string, unknown>) {
        const m: Mounted = { el, ctx, unmounted: false };
        sink.push(m);
        return { unmount() { m.unmounted = true; } };
      },
    }));
    return { id, type: 'slot' as const, slot, entry };
  };

  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/posts/p7' });
    navs = [];
    fetched = [];
    viewers = [];
    comments = [];
    comp = null;
    dom.window.addEventListener('app:navigate', (e) => {
      if (e instanceof CustomEvent) navs.push(e.detail.path);
    });
    setSettings({ posts_per_page: 4 });
    setUser(null);
    setNavTags([]);
    setRoute(null);
    pluginHost.init([]);
    reply = () => ({ ok: true, status: 200, body: { page: 3, per_page: 4 } });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      fetched.push(url);
      return jsonResponse(reply(url));
    }) as typeof fetch;
  });

  afterEach(() => {
    comp?.unmount();
    pluginHost.init([]);
    globalThis.fetch = savedFetch;
    Reflect.deleteProperty(dom.window, 'Prism');
    dom.body.className = '';
    dom.cleanup();
  });

  const mount = (props: PostContentProps) => {
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    comp = new PostContent(host, props);
    comp.mount();
    return host;
  };

  test('no post renders nothing', () => {
    const host = mount({});
    assert.strictEqual(host.innerHTML.trim(), '');
  });

  test('an article renders its body, date, tags, per-post CSS, nav and side arrows', () => {
    setNavTags([{ id: 1, name: 'Fern', slug: 'fern', post_count: 1, is_related: false, show_in_ancestors: false, children: [] }]);
    const host = mount({
      post: post({
        css: '.post-content p { color: red; }',
        is_hidden: true,
        tags: [{ name: 'Fern', slug: 'fern' }, { name: 'Plant', slug: 'plant', inherited: true }],
      } as unknown as Partial<Post>),
      prevPost: { slug: 'p6', title: 'Six <b>' } as Post,
      nextPost: { slug: 'p8', title: 'Eight' } as Post,
    });
    const article = host.querySelector('article.post-single');
    assert.ok(article?.classList.contains('is-hidden'));
    assert.strictEqual(host.querySelector('.post-content p')?.textContent, 'Some words here.');
    assert.match(host.querySelector('#post-css')?.textContent || '', /color: red/);
    assert.strictEqual(host.querySelector('time.post-date')?.getAttribute('datetime'), '2026-03-01T10:00:00Z');
    const tagLinks = [...host.querySelectorAll('.post-tags-vertical .tag-strip-scroll a')].map((a) => a.textContent?.trim());
    assert.deepStrictEqual(tagLinks, ['Fern'], 'an inherited tag is not shown');
    assert.strictEqual(host.querySelector('.post-nav-link.prev')?.getAttribute('href'), '/posts/p6');
    assert.strictEqual(host.querySelector('.post-nav-link.next .nav-title')?.textContent, 'Eight');
    // The title is user text: it is escaped, not parsed as markup.
    assert.strictEqual(host.querySelector('.post-nav-link.prev .nav-title')?.textContent, 'Six <b>');
    assert.strictEqual(host.querySelector('.post-nav-link.prev b'), null);
    assert.strictEqual(host.querySelectorAll('.post-side-nav-btn').length, 2);
    assert.ok(!dom.body.classList.contains('immersive-layout'));
  });

  test('one neighbour renders one arrow and an empty slot; none renders no nav', () => {
    let host = mount({ post: post(), nextPost: { slug: 'p8', title: 'Eight' } as Post });
    assert.strictEqual(host.querySelectorAll('.post-side-nav-btn').length, 1);
    assert.ok(host.querySelector('.post-side-nav-btn.next'));
    assert.strictEqual(host.querySelector('.post-navigation')?.firstElementChild?.tagName, 'SPAN');
    comp?.unmount();
    host = mount({ post: post(), prevPost: { slug: 'p6', title: 'Six' } as Post });
    assert.ok(host.querySelector('.post-side-nav-btn.prev'));
    assert.strictEqual(host.querySelector('.post-navigation')?.lastElementChild?.tagName, 'SPAN');
    comp?.unmount();
    host = mount({ post: post() });
    assert.strictEqual(host.querySelector('.post-navigation'), null);
    assert.strictEqual(host.querySelector('.post-side-nav'), null);
  });

  test('a manifest without post-navigation drops the nav block', () => {
    pluginHost.init([{ id: 'other', type: 'slot', slot: 'x' }]);
    const host = mount({ post: post(), prevPost: { slug: 'p6', title: 'Six' } as Post });
    assert.strictEqual(host.querySelector('.post-navigation'), null);
    assert.strictEqual(host.querySelector('.post-side-nav'), null);
  });

  test('external links open in a new tab; local links do not', () => {
    const host = mount({ post: post({ content_html: '<p><a href="https://example.com/x">out</a> <a href="/posts/p1">in</a></p>' }) });
    const [ext, local] = [...host.querySelectorAll('.post-content a')];
    assert.strictEqual(ext.getAttribute('target'), '_blank');
    assert.strictEqual(ext.getAttribute('rel'), 'noopener noreferrer');
    assert.strictEqual(local.getAttribute('target'), null);
  });

  test('images get a fallback alt, media get controls, and a click or a key opens the viewer at that slide', () => {
    const entered: number[] = [];
    const host = mount({
      post: post({ content_html: '<p>Words.</p><img src="/a.jpg"><img src="/b.jpg" alt="Bee"><a href="/x"><img src="/c.jpg"></a><video src="/v.mp4"></video><audio src="/s.mp3"></audio>' }),
      onEnterImmersive: (i = -1) => entered.push(i),
    });
    const imgs = [...host.querySelectorAll('.post-content img')];
    assert.strictEqual(imgs[0].getAttribute('alt'), 'Excerpt text');
    assert.strictEqual(imgs[1].getAttribute('alt'), 'Bee');
    assert.ok(imgs[0].classList.contains('zoomable'));
    assert.strictEqual(imgs[0].getAttribute('tabindex'), '0');
    assert.ok(!imgs[2].classList.contains('zoomable'), 'a linked image keeps its link');
    assert.strictEqual(host.querySelector('video')?.hasAttribute('controls'), true);
    assert.strictEqual(host.querySelector('audio')?.hasAttribute('controls'), true);

    fire(imgs[1], 'click');
    const enter = fire(imgs[0], 'keydown', { key: 'Enter' });
    fire(imgs[0], 'keydown', { key: ' ' });
    fire(imgs[0], 'keydown', { key: 'a' });
    // Slide 0 is the text block; the images follow it.
    assert.deepStrictEqual(entered, [2, 1, 1]);
    assert.ok(enter.defaultPrevented);
  });

  test('an image that is not in the media list opens the viewer at the first slide', () => {
    const entered: number[] = [];
    const host = mount({
      post: post({ content_html: '<p>Words.</p><img src="/a.jpg">' }),
      onEnterImmersive: (i = -1) => entered.push(i),
    });
    const img = host.querySelector('.post-content img') as HTMLElement;
    img.setAttribute('src', '/elsewhere.jpg');
    fire(img, 'click');
    assert.deepStrictEqual(entered, [0]);
  });

  test('EXIF buttons attach to unlinked images when the setting shows them', () => {
    setSettings({ exif_visibility: 'public' });
    const meta = { Make: 'Canon', Model: 'R5', ISOSpeedRatings: 100 };
    const host = mount({
      post: post({
        content_html: '<p>Words.</p><img src="/a.jpg?s=512"><a href="/x"><img src="/b.jpg"></a><img src="/c.jpg">',
        media: [{ path: '/a.jpg', metadata: meta }, { path: '/b.jpg', metadata: meta }],
      } as unknown as Partial<Post>),
    });
    const figures = host.querySelectorAll('figure.media-exif-wrapper');
    assert.strictEqual(figures.length, 1);
    assert.strictEqual(figures[0].querySelector('img')?.getAttribute('src'), '/a.jpg?s=512');
    assert.ok(figures[0].querySelector('.exif-info-btn'));
  });

  test('EXIF stays off when the setting hides it', () => {
    setSettings({ exif_visibility: 'hide' });
    const host = mount({
      post: post({ content_html: '<img src="/a.jpg"><p>x</p>', media: [{ path: '/a.jpg', metadata: { Make: 'Canon' } }] } as unknown as Partial<Post>),
    });
    assert.strictEqual(host.querySelector('figure.media-exif-wrapper'), null);
  });

  test('code blocks with a language are highlighted through Prism; others stay plain', async () => {
    const calls: string[] = [];
    Object.assign(dom.window, {
      Prism: {
        manual: true,
        languages: { go: { g: 1 }, clike: {} },
        util: { setLanguage(el: Element, lang: string) { el.classList.add(`language-${lang}`); } },
        highlight(text: string, _g: unknown, lang: string) {
          calls.push(lang);
          return `<span class="token">${text.replace(/</g, '&lt;')}</span>`;
        },
      },
    });
    const host = mount({
      post: post({ content_html: '<pre><code class="language-go">x := 1 &lt; 2</code></pre><pre><code>plain</code></pre><pre>bare</pre>' }),
    });
    await settle();
    const [hl, plain] = [...host.querySelectorAll('pre')];
    assert.deepStrictEqual(calls, ['go']);
    assert.ok(hl.classList.contains('language-go'), 'the <pre> gets the class too');
    assert.strictEqual(hl.querySelector('code .token')?.textContent, 'x := 1 < 2');
    assert.strictEqual(plain.querySelector('.token'), null);
  });

  test('a code block whose grammar is missing keeps its plain text', async () => {
    Object.assign(dom.window, {
      Prism: {
        manual: true,
        languages: new Proxy({}, { get: () => undefined, has: () => false }),
        util: { setLanguage() { throw new Error('not called'); } },
        highlight() { throw new Error('not called'); },
      },
    });
    // A language the module has loaded once is cached; the dynamic import of an
    // unknown one fails, so the cached promise is the one that resolves.
    const p7 = post({ content_html: '<pre><code class="language-go">plain go</code></pre>' });
    const host = mount({ post: p7 });
    await settle();
    assert.strictEqual(host.querySelector('code')?.textContent, 'plain go');
  });

  test('comments mount below the article and unmount with the component', async () => {
    pluginHost.init([register('remark42', 'post-comments', comments)]);
    const host = mount({ post: post() });
    await settle();
    assert.strictEqual(comments.length, 1);
    assert.ok(comments[0].el?.classList.contains('post-comments'));
    assert.ok(host.querySelector('article.post-single .post-comments'));
    assert.strictEqual((comments[0].ctx.post as Post).slug, 'p7');
    comp?.unmount();
    comp = null;
    await settle();
    assert.ok(comments[0].unmounted);
  });

  test('an immersive post mounts the viewer with its items and sets the immersive layout', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    const p = post({ content_html: '<img src="/a.jpg"><img src="/b.jpg">', media: [{ path: '/a.jpg' }] } as Partial<Post>);
    const host = mount({ post: p, startIndex: 1, nextPost: { slug: 'p8', title: 'Eight' } as Post });
    await settle();
    assert.ok(host.querySelector('#media-viewer-mount'));
    assert.ok(dom.body.classList.contains('immersive-layout'));
    assert.strictEqual(viewers.length, 1);
    const ctx = viewers[0].ctx;
    assert.strictEqual(ctx.startIndex, 1);
    assert.strictEqual(ctx.editUrl, '/light/posts/7/edit');
    assert.deepStrictEqual((ctx.items as { url: string }[]).map((i) => i.url), ['/a.jpg', '/b.jpg']);
    assert.strictEqual((ctx.navNext as Post).slug, 'p8');

    // A re-render tears the old viewer down before the mount node is replaced.
    comp?.setProps({ startIndex: 0 });
    await settle();
    assert.ok(viewers[0].unmounted);
    assert.strictEqual(viewers.length, 2);
  });

  test('onStep writes the slide hash; the first slide of a real immersive post clears it', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    mount({ post: post({ content_html: '<img src="/a.jpg"><img src="/b.jpg">' }) });
    await settle();
    const onStep = viewers[0].ctx.onStep as (i: number) => void;
    onStep(1);
    dom.location.pathname = '/posts/p7';
    onStep(0);
    assert.deepStrictEqual(dom.history.entries.map((e) => e[1]), ['/posts/p7#2', '/posts/p7']);
  });

  test('a forced viewer keeps #1 on the first slide and closes back to the article', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    let exited = 0;
    mount({ post: post(), forceImmersive: true, onExitImmersive: () => { exited++; } });
    await settle();
    assert.ok(dom.body.classList.contains('immersive-layout'));
    (viewers[0].ctx.onStep as (i: number) => void)(0);
    assert.strictEqual(dom.history.entries[0][1], '/posts/p7#1');
    await (viewers[0].ctx.onClose as () => Promise<void>)();
    assert.strictEqual(exited, 1);
    assert.deepStrictEqual(fetched, []);
  });

  test('close from a post opened on the map goes back to the map list URL', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    markAtlasOpen({ returnUrl: '/?layer=map&z=4' });
    mount({ post: post({ content_html: '<img src="/a.jpg">' }) });
    await settle();
    await (viewers[0].ctx.onClose as () => Promise<void>)();
    assert.deepStrictEqual(navs, ['/?layer=map&z=4']);
    assert.deepStrictEqual(fetched, []);
  });

  test('close asks the server for the page of the post in its tag and goes there', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    mount({ post: post({ content_html: '<img src="/a.jpg">' }), tagSlug: 'fern' });
    await settle();
    await (viewers[0].ctx.onClose as () => Promise<void>)();
    assert.strictEqual(fetched.length, 1);
    const url = new URL(fetched[0], 'http://x');
    assert.strictEqual(url.pathname, '/api/posts/p7/page');
    assert.strictEqual(url.searchParams.get('tag'), 'fern');
    assert.strictEqual(url.searchParams.get('per_page'), '4');
    assert.strictEqual(navs.length, 1);
    assert.match(navs[0], /page=3|\/page\/3/);
  });

  test('close falls back to the list when the page lookup fails', async () => {
    pluginHost.init([register('immersive', 'post-viewer', viewers)]);
    reply = () => ({ ok: false, status: 500, body: { error: 'boom' } });
    mount({ post: post({ content_html: '<img src="/a.jpg">' }) });
    await settle();
    await (viewers[0].ctx.onClose as () => Promise<void>)();
    assert.strictEqual(navs.length, 1);
    assert.doesNotMatch(navs[0], /p7/);
  });

  test('a switch from immersive to article clears the immersive body classes', async () => {
    dom.body.classList.add('immersive-layout', 'ui-hidden', 'immersive-overlay-sheet');
    mount({ post: post() });
    assert.ok(!dom.body.classList.contains('immersive-layout'));
    assert.ok(!dom.body.classList.contains('ui-hidden'));
    assert.ok(!dom.body.classList.contains('immersive-overlay-sheet'));
  });
});
