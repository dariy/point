import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { mock, memoryStorage } from './helpers/mock.ts';
import { setupDOM } from './helpers/dom.ts';

import type { StoreSettings } from '../src/utils/helpers.ts';
type User = NonNullable<Parameters<typeof import('../src/store.ts').setUser>[0]>;

/**
 * The copyright line is an admin-editable template: `{{author_name}}` and
 * `{{engine}}` tokens, `[text](url)` links, and literal text everywhere else.
 * Because the field is admin-editable, the escaping is a security property —
 * raw HTML, `javascript:` and protocol-relative hrefs must never survive as
 * markup, so each of those has a case here.
 */
describe('PublicFooter copyright template', () => {
  let PublicFooter: typeof import('../src/plugins/public-footer/PublicFooter.ts').PublicFooter;

  before(async () => {
    // maxZoomCols() measures a probe element, so render() needs enough of a
    // document to append one to. Nothing here is under test — the assertions
    // only read the copyright line back out of the returned HTML.
    const probe = () => mock<HTMLElement>({ style: mock<CSSStyleDeclaration>({}), offsetWidth: 0, remove() {} });
    const classList = () => mock<DOMTokenList>({ add() {}, remove() {}, contains: () => false });
    globalThis.window = mock<typeof window>({
      innerWidth: 1200,
      location: mock<Location>({ pathname: '/', search: '', hash: '' }),
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => mock<MediaQueryList>({ matches: false, addEventListener() {}, removeEventListener() {} }),
      localStorage: mock<Storage>({ getItem: () => null, setItem() {}, removeItem() {} }),
    });
    globalThis.localStorage = globalThis.window.localStorage;
    globalThis.document = mock<Document>({
      addEventListener() {},
      removeEventListener() {},
      createElement: probe,
      body: mock<HTMLElement>({ appendChild: <T extends Node>(n: T) => n, classList: classList() }),
      documentElement: mock<HTMLElement>({ style: mock<CSSStyleDeclaration>({ setProperty() {} }), classList: classList() }),
      querySelector: () => null,
    });
    ({ PublicFooter } = await import('../src/plugins/public-footer/PublicFooter.ts'));
  });

  /** Render with the given settings and return just the copyright line's HTML. */
  function copyright(settings: StoreSettings) {
    const html = String(new PublicFooter(mock<HTMLElement>({}), { settings }).render());
    const m = html.match(/<p class="footer-copyright"[^>]*>([\s\S]*?)<\/p>/);
    assert.ok(m, 'footer renders a .footer-copyright element');
    return (m[1] ?? '').trim();
  }

  test('no template: author and engine are linked by default', () => {
    const out = copyright({ author_name: 'Demo' });
    assert.match(out, /<a href="\/light">Demo<\/a>/);
    assert.match(out, /<a href="https:\/\/github\.com\/dariy\/point"[^>]*>Point<\/a>/);
  });

  test('an external link opens in a new tab, a site-relative one does not', () => {
    const out = copyright({
      footer_copyright: 'photos from [picsum.photos](https://picsum.photos), [admin UI](/light)',
    });
    assert.match(
      out,
      /<a href="https:\/\/picsum\.photos" target="_blank" rel="noopener noreferrer">picsum\.photos<\/a>/,
    );
    assert.match(out, /<a href="\/light">admin UI<\/a>/);
    assert.ok(!/\/light" target/.test(out), 'a same-site link stays in the tab');
  });

  test('raw HTML in the template is escaped, never emitted', () => {
    const out = copyright({ footer_copyright: '<img src=x onerror=alert(1)> <b>bold</b>' });
    assert.ok(!out.includes('<img'), 'no element survives');
    assert.ok(!out.includes('<b>'), 'not even a harmless one');
    assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  });

  test('a link only gets an href for http(s) and same-site paths', () => {
    for (const href of ['javascript:alert(1)', '//evil.example', 'data:text/html,x', 'ftp://h/f']) {
      const out = copyright({ footer_copyright: `[click](${href})` });
      assert.ok(!out.includes('<a'), `${href} is not turned into a link`);
      // The admin sees what they typed rather than the line silently vanishing.
      assert.ok(out.includes('[click]('), `${href} falls back to literal text`);
    }
  });

  test('link text is escaped like any other literal', () => {
    const out = copyright({ footer_copyright: '[<b>x</b>](/p)' });
    assert.match(out, /<a href="\/p">&lt;b&gt;x&lt;\/b&gt;<\/a>/);
  });

  test('an unknown token and stray brackets stay literal', () => {
    const out = copyright({ footer_copyright: '{{nope}} [not a link] (x) {' });
    assert.match(out, /\{\{nope\}\}/);
    assert.match(out, /\[not a link\] \(x\) \{/);
  });
});

/**
 * Revelio — the owner's switch between "everything I can see" and the guest's
 * view of the site. It only exists for a signed-in owner: a guest has nothing
 * to conceal, and a stray reveal button in a visitor's footer would advertise
 * that there is something to see.
 */
describe('PublicFooter revelio toggle', () => {
  let PublicFooter: typeof import('../src/plugins/public-footer/PublicFooter.ts').PublicFooter;
  let setUser: typeof import('../src/store.ts').setUser;
  let setRevelio: typeof import('../src/utils/revelio.ts').setRevelio;

  before(async () => {
    // The suite above stubs localStorage as a black hole (it only renders the
    // copyright line); revelio actually stores its state there, so swap in one
    // that remembers.
    globalThis.localStorage = memoryStorage();
    globalThis.window.localStorage = globalThis.localStorage;
    ({ PublicFooter } = await import('../src/plugins/public-footer/PublicFooter.ts'));
    ({ setUser } = await import('../src/store.ts'));
    ({ setRevelio } = await import('../src/utils/revelio.ts'));
  });

  // render() returns the RawHtml html`` produces; assert.match wants a primitive.
  const render = () => String(new PublicFooter(mock<HTMLElement>({}), { settings: {} }).render());

  test('a guest never sees the switch', () => {
    setUser(null);
    setRevelio(true);
    assert.ok(!render().includes('revelio-toggle'));
  });

  test('the owner gets it, reading as "revealing" by default', () => {
    setUser(mock<User>({ id: 1 }));
    setRevelio(true);
    const html = render();
    assert.match(html, /id="revelio-toggle"/);
    assert.match(html, /class="footer-action-btn revelio-toggle is-revealing"/);
    assert.match(html, /aria-pressed="true"/);
  });

  test('switched off, it offers to reveal again', () => {
    setUser(mock<User>({ id: 1 }));
    setRevelio(false);
    const html = render();
    assert.match(html, /aria-pressed="false"/);
    assert.ok(!/revelio-toggle is-revealing/.test(html), 'not marked as revealing');
    assert.match(html, /aria-label="Reveal hidden items"/);
    setRevelio(true);
  });
});

/**
 * RSS sits next to the theme toggle, outside the "More Actions" drawer, so a
 * guest sees it without a click. The drawer keeps the zoom slider and the
 * account items.
 */
describe('PublicFooter RSS button', () => {
  let PublicFooter: typeof import('../src/plugins/public-footer/PublicFooter.ts').PublicFooter;
  let setUser: typeof import('../src/store.ts').setUser;
  let pluginHost: typeof import('../src/core/pluginHost.ts').pluginHost;

  before(async () => {
    ({ PublicFooter } = await import('../src/plugins/public-footer/PublicFooter.ts'));
    ({ setUser } = await import('../src/store.ts'));
    ({ pluginHost } = await import('../src/core/pluginHost.ts'));
  });

  const render = () => String(new PublicFooter(mock<HTMLElement>({}), { settings: {} }).render());
  /** The HTML of the drawer, up to its closing tag (it has no nested divs). */
  const drawer = (html: string) => html.match(/<div class="footer-sliding-actions[^"]*">([\s\S]*?)<\/div>/)?.[1] ?? '';

  test('a guest sees RSS outside the drawer, before the theme toggle', () => {
    setUser(null);
    pluginHost.init([{ id: 'rss', type: 'service' }]);
    const html = render();
    assert.match(html, /href="\/feed.xml"/);
    assert.ok(!drawer(html).includes('/feed.xml'), 'RSS is not in the drawer');
    assert.ok(drawer(html).includes('footer-zoom'), 'the zoom slider stays in the drawer');
    assert.ok(html.indexOf('/feed.xml') < html.indexOf('id="theme-toggle"'), 'RSS comes before the theme toggle');
  });

  /**
   * The HTML of .footer-menu, the wrapper that becomes the popover on the
   * narrow atlas line. It holds one nested div (the drawer), so it ends at the
   * second closing tag.
   */
  const menu = (html: string) => html.match(/<div class="footer-menu">([\s\S]*?<\/div>[\s\S]*?)<\/div>/)?.[1] ?? '';

  test('on the narrow atlas line RSS and the theme toggle are outside the popover', () => {
    setUser(null);
    pluginHost.init([{ id: 'rss', type: 'service' }]);
    const html = render();
    const popover = menu(html);
    assert.ok(popover.includes('footer-sliding-actions'), 'the popover holds the drawer');
    assert.ok(popover.includes('footer-zoom'), 'the zoom slider stays in the popover');
    assert.ok(!popover.includes('/feed.xml'), 'RSS is not in the popover');
    assert.ok(!popover.includes('id="theme-toggle"'), 'the theme toggle is not in the popover');
    assert.match(html, /href="\/feed.xml"/);
    assert.match(html, /id="theme-toggle"/);
  });

  test('with the rss plugin off there is no RSS button', () => {
    setUser(null);
    pluginHost.init([]);
    assert.ok(!render().includes('/feed.xml'));
  });
});

/**
 * show_login_link: the admin can hide the log-in link from signed-out
 * readers. Absent means on, so a site that never saved it keeps the link.
 * The owner's own items (admin panel, log out) never depend on it.
 */
describe('PublicFooter log-in link setting', () => {
  let PublicFooter: typeof import('../src/plugins/public-footer/PublicFooter.ts').PublicFooter;
  let setUser: typeof import('../src/store.ts').setUser;

  before(async () => {
    ({ PublicFooter } = await import('../src/plugins/public-footer/PublicFooter.ts'));
    ({ setUser } = await import('../src/store.ts'));
  });

  const render = (settings: StoreSettings) => String(new PublicFooter(mock<HTMLElement>({}), { settings }).render());

  test('a guest sees the log-in link when the setting is absent or on', () => {
    setUser(null);
    for (const settings of [{}, { show_login_link: true }, { show_login_link: 'true' }]) {
      assert.match(render(settings), /aria-label="Log in"/, JSON.stringify(settings));
    }
  });

  test('a guest does not see the log-in link when the setting is off', () => {
    setUser(null);
    for (const value of [false, 'false']) {
      const html = render({ show_login_link: value });
      assert.ok(!html.includes('aria-label="Log in"'), `off for ${JSON.stringify(value)}`);
      assert.ok(!html.includes('title="Log in"'), 'no log-in button');
    }
  });

  test('the owner keeps the admin panel link and log out with the setting off', () => {
    setUser(mock<User>({ id: 1 }));
    const html = render({ show_login_link: 'false' });
    assert.match(html, /aria-label="Admin panel"/);
    assert.match(html, /id="footer-logout"/);
    setUser(null);
  });
});

/**
 * _fitLine on the narrow atlas line (linkedom, no layout). The line width is
 * modelled: the full line is 460px, the narrow line is 400px with RSS in it
 * and 352px with RSS in the popover. CSS gives .footer-menu a box on the
 * narrow atlas line only, so getComputedStyle gives `contents` unless the
 * footer has .is-narrow. RSS stays in the line when the narrow line fits, and
 * moves into the drawer (the popover) only when it does not. The theme toggle
 * never leaves the line (user, 2026-12-17, p-guest-ux-rz5ad.9).
 */
describe('PublicFooter narrow line fit', () => {
  let PublicFooter: typeof import('../src/plugins/public-footer/PublicFooter.ts').PublicFooter;
  let setUser: typeof import('../src/store.ts').setUser;
  let pluginHost: typeof import('../src/core/pluginHost.ts').pluginHost;
  let dom: ReturnType<typeof setupDOM>;

  before(async () => {
    ({ PublicFooter } = await import('../src/plugins/public-footer/PublicFooter.ts'));
    ({ setUser } = await import('../src/store.ts'));
    ({ pluginHost } = await import('../src/core/pluginHost.ts'));
  });
  beforeEach(() => { dom = setupDOM(); });
  afterEach(() => dom.cleanup());

  /** Render into the document and model the line; `width` sets the space. */
  function mount() {
    setUser(null);
    pluginHost.init([{ id: 'rss', type: 'service' }]);
    const host = dom.document.createElement('div');
    dom.body.appendChild(host);
    const footer = new PublicFooter(host, { settings: {} });
    host.innerHTML = String(footer.render());
    const content = host.querySelector('.footer-content')!;
    const site = host.querySelector('.site-footer')!;
    const actions = host.querySelector('.footer-actions')!;
    const rss = host.querySelector('.footer-rss')!;
    const view = {
      footer, site, actions, rss,
      drawer: host.querySelector('.footer-sliding-actions')!,
      toggle: host.querySelector('#theme-toggle')!,
      width: 500,
    };
    Object.defineProperty(content, 'scrollWidth', {
      get: () => (!site.classList.contains('is-narrow') ? 460 : rss.parentElement === actions ? 400 : 352),
    });
    Object.defineProperty(content, 'clientWidth', { get: () => view.width });
    globalThis.getComputedStyle = ((el: Element) => ({
      display: el.classList.contains('footer-menu') && !site.classList.contains('is-narrow') ? 'contents' : 'none',
    })) as unknown as typeof getComputedStyle;
    return view;
  }

  test('the full line fits: not narrow, RSS in the line', () => {
    const v = mount();
    v.footer._fitLine();
    assert.ok(!v.site.classList.contains('is-narrow'));
    assert.ok(v.rss.parentElement === v.actions, 'RSS is in the line');
  });

  test('the narrow line fits: RSS stays in the line, before the theme toggle', () => {
    const v = mount();
    v.width = 420;
    v.footer._fitLine();
    assert.ok(v.site.classList.contains('is-narrow'));
    assert.ok(v.rss.parentElement === v.actions, 'RSS is in the line');
    assert.ok(v.rss.nextElementSibling === v.toggle, 'RSS is before the theme toggle');
  });

  test('the narrow line overflows: RSS goes into the popover, the theme toggle stays in the line', () => {
    const v = mount();
    v.width = 358;
    v.footer._fitLine();
    assert.ok(v.site.classList.contains('is-narrow'));
    assert.ok(v.rss.parentElement === v.drawer, 'RSS is in the drawer (the popover)');
    assert.ok(v.toggle.parentElement === v.actions, 'the theme toggle stays in the line');
  });

  test('when the line gets space again, RSS goes back before the theme toggle', () => {
    const v = mount();
    v.width = 358;
    v.footer._fitLine();
    v.width = 420;
    v.footer._fitLine();
    assert.ok(v.rss.parentElement === v.actions && v.rss.nextElementSibling === v.toggle);
  });
});
