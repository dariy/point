/**
 * router.ts — the real Router over a stand-in route table: route match and
 * params, query parsing, unknown routes (public 404 and the admin redirect),
 * the setup guard, the auth redirect, same-route reuse, refresh, load errors,
 * the window events, and the link-click interception.
 */
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, must } from './helpers/dom.ts';
import { routeFetch, settleAll, type Route as FetchRoute } from './helpers/routeFetch.ts';
import type * as RouterModule from '../src/router.ts';
import type * as Store from '../src/store.ts';

type Router = typeof RouterModule.router;

interface Log { mounted: { name: string; props: RouterModule.PageProps }[]; unmounted: string[]; updates: unknown[][] }

/** A page module whose instances log mount, unmount and onRouteUpdate. */
function page(log: Log, name: string, { updates = false } = {}) {
  class Page {
    el: HTMLElement;
    props: RouterModule.PageProps;
    onRouteUpdate?: (params: unknown, query: unknown) => void;
    constructor(el: HTMLElement, props: RouterModule.PageProps) {
      this.el = el; this.props = props;
      if (updates) this.onRouteUpdate = (p, q) => { log.updates.push([name, p, q]); };
    }
    mount() { log.mounted.push({ name, props: this.props }); this.el.textContent = name; }
    unmount() { log.unmounted.push(name); }
  }
  return { default: Page };
}

describe('Router (flow)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let router: Router;
  let store: typeof Store;
  let net: ReturnType<typeof routeFetch>;
  let log: Log;
  let assigned: string[];
  let authed: boolean;
  let app: HTMLElement;
  const quiet = console.error;

  const routes = (): RouterModule.Route[] => [
    { path: '/', load: async () => page(log, 'home'), public: true },
    { path: '/posts/:slug', load: async () => page(log, 'post', { updates: true }), public: true },
    { path: '/tags/:slug', load: async () => page(log, 'tag', { updates: true }), public: true, key: 'list' },
    { path: '/search', load: async () => page(log, 'search', { updates: true }), public: true, key: 'list' },
    { path: '/broken', load: async () => { throw new Error('chunk'); }, public: true },
    { path: '/light', load: async () => page(log, 'dashboard'), title: 'Dashboard' },
    { path: '/light/posts', load: async () => page(log, 'posts') },
    { path: '/light/broken', load: async () => { throw new Error('chunk'); } },
    { path: '/light/login', load: async () => page(log, 'login'), public: true },
    { path: '/setup', load: async () => page(log, 'setup'), public: true },
  ];

  /** Boot the router at `path`, with the setup status the server reports. */
  async function boot(path: string, status: FetchRoute = () => ({ setup_complete: true })) {
    dom = setupDOM('<!doctype html><html><body><div id="app"></div></body></html>', { path });
    Object.assign(dom.location, { assign: (url: string) => { assigned.push(url); } });
    app = must(document.getElementById('app'));
    net = routeFetch({ 'GET /api/setup/status': status });
    router._currentPage = null;
    router._currentRoute = null;
    router.init(routes(), { mountPoint: app, authGuard: () => authed });
    await settleAll();
  }

  before(async () => {
    ({ router } = await import('../src/router.ts'));
    store = await import('../src/store.ts');
  });

  beforeEach(() => {
    log = { mounted: [], unmounted: [], updates: [] };
    assigned = [];
    authed = true;
    console.error = () => {};
  });

  afterEach(() => {
    console.error = quiet;
    net?.restore();
    dom?.cleanup();
  });

  const names = () => log.mounted.map(m => m.name);

  describe('matching', () => {
    test('init renders the current URL with decoded params and the query', async () => {
      await boot('/posts/hello%20world?page=2&q=sea');
      assert.deepStrictEqual(names(), ['post']);
      assert.deepStrictEqual(log.mounted[0].props, { params: { slug: 'hello world' }, query: { page: '2', q: 'sea' } });
      assert.deepStrictEqual(store.getRoute(), { pathname: '/posts/hello%20world', params: { slug: 'hello world' }, query: { page: '2', q: 'sea' } });
      assert.strictEqual(net.requests.length, 0, 'a public route does not ask for the setup status');
    });

    test('a trailing slash matches, and the hash is not part of the path', async () => {
      await boot('/posts/a/');
      router.navigate('/posts/b#top');
      await settleAll();
      assert.deepStrictEqual(log.mounted[0].props.params, { slug: 'a' });
      assert.deepStrictEqual(log.updates, [['post', { slug: 'b' }, {}]]);
    });

    test('an unknown public route shows the 404 fallback, with a link home', async () => {
      await boot('/nope/deeper');
      assert.deepStrictEqual(names(), []);
      assert.strictEqual(app.querySelector('h1')?.textContent, '404');
      assert.strictEqual(app.querySelector('p')?.textContent, 'Page not found.');
      assert.strictEqual(app.querySelector('a')?.getAttribute('href'), '/');
      assert.match(document.title, /Page not found/);
    });

    test('an unknown admin route toasts and replaces the entry with /light', async () => {
      await boot('/light/nope');
      assert.deepStrictEqual(store.getToast(), { message: 'Page not found.', type: 'error' });
      assert.deepStrictEqual(dom.history.entries, [['replace', '/light']]);
      assert.deepStrictEqual(names(), ['dashboard']);
      assert.strictEqual(document.title.startsWith('Dashboard'), true);
    });

    test('notFound() renders the fallback over the current page', async () => {
      await boot('/');
      router.notFound();
      assert.deepStrictEqual(log.unmounted, ['home']);
      assert.strictEqual(app.querySelector('h1')?.textContent, '404');
    });

    test('the fallback on an admin URL links to /light, and needs a mount point', async () => {
      await boot('/light');
      router.notFound();
      assert.strictEqual(app.querySelector('a')?.getAttribute('href'), '/light');
      router._mountPoint = null;
      router._showFallback('Error', 'x');
      assert.strictEqual(document.title.startsWith('Error'), true);
    });
  });

  describe('guards', () => {
    test('setup not complete: an admin route goes to /setup', async () => {
      await boot('/light/posts', () => ({ setup_complete: false }));
      assert.deepStrictEqual(dom.history.entries, [['replace', '/setup']]);
      assert.deepStrictEqual(names(), ['setup']);
    });

    test('setup complete: /setup goes to /light', async () => {
      await boot('/setup');
      assert.deepStrictEqual(dom.history.entries, [['replace', '/light']]);
      assert.deepStrictEqual(names(), ['dashboard']);
    });

    test('a failed status check lets the route render', async () => {
      await boot('/light/posts', () => new Error('offline'));
      assert.deepStrictEqual(names(), ['posts']);
      net.restore();
      net = routeFetch({ 'GET /api/setup/status': () => ({ __response: true, status: 503, payload: {} }) });
      router.navigate('/light');
      await settleAll();
      assert.deepStrictEqual(names(), ['posts', 'dashboard']);
    });

    test('no session: a private route is a full load of the login page with next', async () => {
      authed = false;
      await boot('/light/posts?tab=drafts');
      assert.deepStrictEqual(assigned, ['/light/login?next=%2Flight%2Fposts%3Ftab%3Ddrafts']);
      assert.deepStrictEqual(names(), []);
    });

    test('no session: a public route still renders', async () => {
      authed = false;
      await boot('/light/login');
      assert.deepStrictEqual(names(), ['login']);
    });
  });

  describe('page lifecycle', () => {
    test('the same route reuses the page through onRouteUpdate', async () => {
      await boot('/posts/a');
      router.navigate('/posts/b?x=1');
      await settleAll();
      assert.deepStrictEqual(names(), ['post']);
      assert.deepStrictEqual(log.updates, [['post', { slug: 'b' }, { x: '1' }]]);
      assert.deepStrictEqual(dom.history.entries, [['push', '/posts/b?x=1']]);
    });

    test('two patterns with one key share the page', async () => {
      await boot('/tags/sea');
      router.navigate('/search?q=a');
      await settleAll();
      assert.deepStrictEqual(names(), ['tag']);
      assert.deepStrictEqual(log.updates, [['tag', {}, { q: 'a' }]]);
    });

    test('a page with no onRouteUpdate is remounted; another route unmounts the old page', async () => {
      await boot('/');
      router.navigate('/', { replace: true });
      await settleAll();
      router.navigate('/posts/a');
      await settleAll();
      assert.deepStrictEqual(names(), ['home', 'home', 'post']);
      assert.deepStrictEqual(log.unmounted, ['home', 'home']);
      assert.deepStrictEqual(dom.history.entries, [['replace', '/'], ['push', '/posts/a']]);
    });

    test('refresh() drops the page and renders it again; a path replaces the entry', async () => {
      await boot('/posts/a');
      router.refresh();
      await settleAll();
      router.refresh('/posts/c');
      await settleAll();
      assert.deepStrictEqual(names(), ['post', 'post', 'post']);
      assert.deepStrictEqual(log.unmounted, ['post', 'post']);
      assert.deepStrictEqual(dom.history.entries, [['replace', '/posts/c']]);
      assert.deepStrictEqual(log.mounted[2].props.params, { slug: 'c' });
    });

    test('a public page that fails to load shows the error fallback', async () => {
      await boot('/broken');
      assert.strictEqual(app.querySelector('h1')?.textContent, 'Error');
      assert.strictEqual(app.querySelector('p')?.textContent, 'Failed to load page. Please try again.');
    });

    test('an admin page that fails to load toasts and goes to /light', async () => {
      await boot('/light/broken');
      assert.deepStrictEqual(store.getToast(), { message: 'Failed to load page. Please try again.', type: 'error' });
      assert.deepStrictEqual(names(), ['dashboard']);
    });

    test('the atlas layer state is carried into the next list URL', async () => {
      await boot('/');
      document.body.setAttribute('data-atlas-layer', 'map');
      router.navigate('/tags/sea');
      await settleAll();
      const [, url] = dom.history.entries[0];
      assert.match(String(url), /^\/tags\/sea\?view=/);
    });
  });

  describe('events', () => {
    test('popstate re-renders, and app:navigate navigates', async () => {
      await boot('/');
      dom.location.pathname = '/posts/z';
      window.dispatchEvent(new window.Event('popstate'));
      await settleAll();
      window.dispatchEvent(new window.CustomEvent('app:navigate', { detail: { path: '/light', replace: true, state: { a: 1 } } }));
      await settleAll();
      assert.deepStrictEqual(names(), ['home', 'post', 'dashboard']);
      assert.deepStrictEqual(dom.history.entries, [['replace', '/light']]);
    });

    test('api:unauthorized asks for a login with no next', async () => {
      await boot('/');
      const seen: unknown[] = [];
      window.addEventListener('app:login-required', (e) => seen.push((e as CustomEvent).detail));
      window.dispatchEvent(new window.CustomEvent('api:unauthorized'));
      assert.deepStrictEqual(seen, [{ next: null }]);
    });
  });

  describe('link clicks', () => {
    /**
     * An anchor with the resolved URL parts a browser gives it. linkedom has
     * no URL parts on <a>, so the test sets them from the href.
     */
    function link(href: string, attrs: Record<string, string> = {}) {
      const a = document.createElement('a');
      a.setAttribute('href', href);
      for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
      if (attrs.target) Object.defineProperty(a, 'target', { value: attrs.target });
      const u = new URL(href, 'http://localhost/');
      Object.defineProperties(a, {
        pathname: { value: u.pathname }, search: { value: u.search }, hash: { value: u.hash },
      });
      const span = document.createElement('span');
      a.appendChild(span);
      document.body.appendChild(a);
      return span;
    }

    test('a same-origin link navigates in the app', async () => {
      await boot('/');
      const evt = click(link('/posts/a?x=1#c'), { button: 0 });
      await settleAll();
      assert.strictEqual(evt.defaultPrevented, true);
      assert.deepStrictEqual(dom.history.entries, [['push', '/posts/a?x=1#c']]);
      assert.deepStrictEqual(names(), ['home', 'post']);
    });

    test('links the browser must handle are left alone', async () => {
      await boot('/');
      const cases: [string, Record<string, string>, Record<string, unknown>][] = [
        ['/posts/a', {}, { button: 1 }],
        ['/posts/a', {}, { button: 0, metaKey: true }],
        ['/posts/a', {}, { button: 0, ctrlKey: true }],
        ['/posts/a', {}, { button: 0, shiftKey: true }],
        ['/posts/a', {}, { button: 0, altKey: true }],
        ['https://example.com/', {}, { button: 0 }],
        ['//cdn.example.com/x', {}, { button: 0 }],
        ['mailto:a@b.c', {}, { button: 0 }],
        ['#top', {}, { button: 0 }],
        ['/api/export', {}, { button: 0 }],
        ['/posts/a', { 'data-external': '' }, { button: 0 }],
        ['/posts/a', { target: '_blank' }, { button: 0 }],
        ['/light/login?next=/', {}, { button: 0 }],
      ];
      for (const [href, attrs, props] of cases) {
        const evt = click(link(href, attrs), props);
        assert.strictEqual(evt.defaultPrevented, false, `${href} ${JSON.stringify(attrs)} ${JSON.stringify(props)}`);
      }
      // No anchor, an anchor with an empty href, and an event already handled.
      assert.strictEqual(click(document.body, { button: 0 }).defaultPrevented, false);
      const empty = document.createElement('a');
      empty.setAttribute('href', '');
      document.body.appendChild(empty);
      assert.strictEqual(click(empty, { button: 0 }).defaultPrevented, false);
      const handled = link('/posts/a');
      handled.addEventListener('click', (e) => e.preventDefault());
      click(handled, { button: 0 });
      await settleAll();
      assert.deepStrictEqual(dom.history.entries, []);
      assert.deepStrictEqual(names(), ['home']);
    });
  });
});
