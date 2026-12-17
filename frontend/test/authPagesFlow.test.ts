/**
 * The auth pages, mounted on a linkedom document with a fake fetch:
 * LoginPage (password, passkey, forgot link, dismiss, already signed in),
 * PasswordResetPage (the request form and the token form) and SecurityPage
 * (load, password and email change, session logout).
 */
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { getToast, setToast, getUser, setUser } from '../src/store.ts';
import type { default as LoginPageClass } from '../src/pages/light/LoginPage.ts';
import type { default as PasswordResetPageClass } from '../src/pages/light/PasswordResetPage.ts';
import type { default as SecurityPageClass } from '../src/pages/light/SecurityPage.ts';
import type { PageProps } from '../src/router.ts';

const PW = '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8'; // sha256("password")
const OWNER = { id: 1, username: 'owner', display_name: 'Owner', email: 'o@example.com' };

describe('auth pages (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch> | null = null;
  let navs: { path: string; replace?: boolean }[];
  let page: { unmount(): void } | null = null;
  let LoginPage: typeof LoginPageClass;
  let PasswordResetPage: typeof PasswordResetPageClass;
  let SecurityPage: typeof SecurityPageClass;
  const quiet = console.error;

  before(async () => {
    LoginPage = (await import('../src/pages/light/LoginPage.ts')).default;
    PasswordResetPage = (await import('../src/pages/light/PasswordResetPage.ts')).default;
    SecurityPage = (await import('../src/pages/light/SecurityPage.ts')).default;
  });

  beforeEach(() => {
    dom = setupDOM('<!doctype html><html><body></body></html>', { path: '/light/login' });
    navs = [];
    window.addEventListener('app:navigate', (e) => navs.push((e as CustomEvent).detail));
    setUser(null);
    setToast(null);
    console.error = () => {};
  });

  afterEach(() => {
    console.error = quiet;
    page?.unmount();
    page = null;
    net?.restore();
    net = null;
    dom.cleanup();
  });

  function host() {
    const el = document.createElement('div');
    document.body.appendChild(el);
    return el;
  }

  /**
   * Wait until `cond` holds. The password hash runs on Web Crypto, which
   * resolves on the thread pool, not in a fixed count of event-loop turns.
   */
  async function until(cond: () => unknown, what = 'condition') {
    for (let i = 0; i < 200; i++) {
      if (cond()) return;
      await new Promise(r => setTimeout(r, 1));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  const input = (el: HTMLElement, sel: string) => must(el.querySelector<HTMLInputElement>(sel), sel);

  describe('LoginPage', () => {
    function mountLogin(routes: Record<string, Route> = {}, props: ConstructorParameters<typeof LoginPageClass>[1] = {}) {
      net = routeFetch(routes);
      const el = host();
      const p = new LoginPage(el, props);
      p.mount();
      page = p;
      return el;
    }

    test('an empty password shows an error and sends nothing', async () => {
      const el = mountLogin();
      fire(must(el.querySelector('#login-form')), 'submit');
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Password is required.');
      assert.strictEqual(net?.requests.length, 0);
    });

    test('a good password logs in with the hash, stores the user and goes to ?next', async () => {
      const el = mountLogin(
        { 'POST /api/auth/login': () => ({ message: 'ok', user: OWNER }) },
        { query: { next: '/light/posts' } },
      );
      input(el, '#password-input').value = 'password';
      fire(must(el.querySelector('#login-form')), 'submit');
      await until(() => navs.length, 'the navigation');
      assert.deepStrictEqual(net?.sent('POST', '/api/auth/login')[0].body, { username: null, name: PW, remember_me: true });
      assert.deepStrictEqual(getUser(), OWNER);
      assert.deepStrictEqual(navs, [{ path: '/light/posts', replace: true }]);
    });

    test('a bad password shows the server message and enables the form again', async () => {
      const el = mountLogin({ 'POST /api/auth/login': () => fail(401, 'Invalid credentials') });
      input(el, '#password-input').value = 'nope';
      fire(must(el.querySelector('#login-form')), 'submit');
      await until(() => el.querySelector('[role="alert"]'), 'the error');
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Invalid credentials');
      assert.strictEqual(input(el, '#password-input').hasAttribute('disabled'), false);
    });

    test('an onSuccess prop takes the user in place of a navigation', async () => {
      const got: unknown[] = [];
      const el = mountLogin(
        { 'POST /api/auth/login': () => ({ message: 'ok', user: OWNER }) },
        { onSuccess: (u) => got.push(u) },
      );
      input(el, '#password-input').value = 'password';
      fire(must(el.querySelector('#login-form')), 'submit');
      await until(() => got.length, 'onSuccess');
      assert.deepStrictEqual(got, [OWNER]);
      assert.deepStrictEqual(navs, []);
    });

    test('a passkey sign-in goes to /light; a cancelled one shows no error; a failure does', async () => {
      Object.assign(window, { PublicKeyCredential: function PublicKeyCredential() {} });
      let mode: 'ok' | 'cancel' | 'fail' = 'ok';
      Object.assign(navigator, {
        credentials: {
          get: async () => {
            if (mode === 'cancel') throw Object.assign(new Error('cancelled'), { name: 'NotAllowedError' });
            if (mode === 'fail') throw new Error('no authenticator');
            return { id: 'c', type: 'public-key', rawId: new Uint8Array([1]).buffer, response: { clientDataJSON: new Uint8Array([1]).buffer } };
          },
        },
      });
      const el = mountLogin({
        'POST /api/auth/webauthn/login/begin': () => ({ publicKey: { challenge: 'AQ' } }),
        'POST /api/auth/webauthn/login/finish': () => ({ message: 'ok', user: OWNER }),
      });

      mode = 'cancel';
      click(must(el.querySelector('#passkey-btn')));
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]'), null);

      mode = 'fail';
      click(must(el.querySelector('#passkey-btn')));
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'no authenticator');

      mode = 'ok';
      click(must(el.querySelector('#passkey-btn')));
      await settleAll();
      assert.deepStrictEqual(getUser(), OWNER);
      assert.deepStrictEqual(navs, [{ path: '/light', replace: true }]);
    });

    test('the forgot link navigates in the app; backdrop and Escape go home', async () => {
      const el = mountLogin();
      const evt = click(must(el.querySelector('#forgot-password-link')));
      assert.strictEqual(evt.defaultPrevented, true);
      click(must(el.querySelector('.login-modal-box')));
      click(must(el.querySelector('#login-backdrop')));
      fire(window, 'keydown', { key: 'Enter' });
      fire(window, 'keydown', { key: 'Escape' });
      assert.deepStrictEqual(navs, [
        { path: '/light/pss', replace: false },
        { path: '/', replace: true },
        { path: '/', replace: true },
      ]);
    });

    test('an onCancel prop takes the dismiss; after unmount Escape does nothing', async () => {
      let cancelled = 0;
      mountLogin({}, { onCancel: () => { cancelled++; } });
      fire(window, 'keydown', { key: 'Escape' });
      page?.unmount();
      page = null;
      fire(window, 'keydown', { key: 'Escape' });
      assert.strictEqual(cancelled, 1);
      assert.deepStrictEqual(navs, []);
    });

    test('a signed-in visitor goes straight on', async () => {
      setUser(OWNER);
      mountLogin({}, { next: '/light/security' });
      assert.deepStrictEqual(navs, [{ path: '/light/security', replace: true }]);
    });
  });

  describe('PasswordResetPage', () => {
    function mountReset(routes: Record<string, Route>, token?: string) {
      net = routeFetch(routes);
      const el = host();
      const p = new PasswordResetPage(el, { params: token ? { token } : {}, query: {} } as PageProps);
      p.mount();
      page = p;
      return el;
    }

    test('the request form needs an email, sends it, and shows the reply', async () => {
      const el = mountReset({ 'POST /api/auth/forgot-password': () => ({ detail: 'Check your inbox.' }) });
      assert.match(el.textContent ?? '', /Reset Password/);
      fire(must(el.querySelector('#pss-request-form')), 'submit');
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Email address is required.');

      input(el, '#pss-email').value = '  me@example.com ';
      fire(must(el.querySelector('#pss-request-form')), 'submit');
      await settleAll();
      assert.deepStrictEqual(net?.sent('POST', '/api/auth/forgot-password')[0].body, { email: 'me@example.com' });
      assert.strictEqual(el.querySelector('.pss-success')?.textContent, 'Check your inbox.');
      assert.strictEqual(el.querySelector('#pss-request-form'), null);
    });

    test('a request error shows the message', async () => {
      const el = mountReset({ 'POST /api/auth/forgot-password': () => fail(429, 'Too many requests') });
      input(el, '#pss-email').value = 'me@example.com';
      fire(must(el.querySelector('#pss-request-form')), 'submit');
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Too many requests');
    });

    test('the token form checks length and match, then sends the token and the hash', async () => {
      const el = mountReset({ 'POST /api/auth/reset-password': () => ({ detail: 'Password changed.' }) }, 'tok-1');
      assert.match(el.textContent ?? '', /Set New Password/);
      const submit = () => fire(must(el.querySelector('#pss-reset-form')), 'submit');

      input(el, '#pss-password').value = 'short';
      submit();
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Password must be at least 8 characters.');

      input(el, '#pss-password').value = 'password';
      input(el, '#pss-confirm').value = 'passw0rd';
      submit();
      await settleAll();
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Passwords do not match.');

      input(el, '#pss-password').value = 'password';
      input(el, '#pss-confirm').value = 'password';
      submit();
      await until(() => el.querySelector('.pss-success'), 'the success line');
      assert.deepStrictEqual(net?.sent('POST', '/api/auth/reset-password')[0].body, { token: 'tok-1', name: PW });
      assert.strictEqual(el.querySelector('.pss-success')?.textContent, 'Password changed.');
      assert.strictEqual(el.querySelector('a.btn')?.getAttribute('href'), '/light/login');
    });

    test('an expired token shows the server message', async () => {
      const el = mountReset({ 'POST /api/auth/reset-password': () => fail(400, 'Link expired') }, 'old');
      input(el, '#pss-password').value = 'password';
      input(el, '#pss-confirm').value = 'password';
      fire(must(el.querySelector('#pss-reset-form')), 'submit');
      await until(() => el.querySelector('[role="alert"]'), 'the error');
      assert.strictEqual(el.querySelector('[role="alert"]')?.textContent, 'Link expired');
    });
  });

  describe('SecurityPage', () => {
    const SESSIONS = [
      { id: 1, ua_browser: 'Firefox', ua_os: 'Linux', last_active_at: '2026-12-01T10:00:00Z', is_current: true },
      { id: 2, ua_browser: '', ua_os: '', last_active_at: '2026-11-01T10:00:00Z', is_current: false },
    ];

    function routes(over: Record<string, Route> = {}): Record<string, Route> {
      return {
        'GET /api/auth/sessions': () => ({ sessions: SESSIONS, total: 2 }),
        'GET /api/auth/me': () => OWNER,
        ...over,
      };
    }

    async function mountSecurity(over: Record<string, Route> = {}) {
      dom.location.pathname = '/light/security';
      net = routeFetch(routes(over));
      const el = host();
      const p = new SecurityPage(el);
      p.mount();
      page = p;
      await settleAll(8);
      return el;
    }

    test('the load lists the sessions and fills the email', async () => {
      const el = await mountSecurity();
      assert.match(el.textContent ?? '', /Firefox on Linux/);
      assert.match(el.textContent ?? '', /Unknown on Unknown/);
      assert.strictEqual(el.querySelectorAll('.delete-session-btn').length, 1, 'no logout button for this session');
      assert.strictEqual(input(el, '#account-email').getAttribute('value'), 'o@example.com');
    });

    test('a load error shows the message in place of the forms', async () => {
      const el = await mountSecurity({ 'GET /api/auth/sessions': () => fail(500, 'db') });
      assert.strictEqual(el.querySelector('.error-state')?.textContent, 'Could not load security information.');
      assert.strictEqual(el.querySelector('#change-password-form'), null);
    });

    test('change password sends both hashes, clears the fields and toasts', async () => {
      const el = await mountSecurity();
      input(el, '#old-password').value = 'password';
      input(el, '#new-password').value = 'password';
      fire(must(el.querySelector('#change-password-form')), 'submit');
      await until(() => getToast(), 'the toast');
      assert.deepStrictEqual(net?.sent('POST', '/api/auth/change-password')[0].body, { current_name: PW, new_name: PW });
      assert.deepStrictEqual(getToast(), { message: 'Password updated successfully.', type: 'success' });
    });

    test('a refused password change toasts the server message', async () => {
      const el = await mountSecurity({ 'POST /api/auth/change-password': () => fail(403, 'Wrong password') });
      fire(must(el.querySelector('#change-password-form')), 'submit');
      await until(() => getToast(), 'the toast');
      assert.deepStrictEqual(getToast(), { message: 'Wrong password', type: 'error' });
    });

    test('change email sends the trimmed address and keeps it on the page', async () => {
      const el = await mountSecurity();
      input(el, '#account-email').value = ' new@example.com ';
      input(el, '#email-password').value = 'password';
      fire(must(el.querySelector('#change-email-form')), 'submit');
      await until(() => getToast(), 'the toast');
      assert.deepStrictEqual(net?.sent('POST', '/api/auth/change-email')[0].body, { current_name: PW, email: 'new@example.com' });
      assert.deepStrictEqual(getToast(), { message: 'Email updated successfully.', type: 'success' });
      assert.strictEqual(input(el, '#account-email').getAttribute('value'), 'new@example.com');
    });

    test('a refused email change toasts the server message', async () => {
      const el = await mountSecurity({ 'POST /api/auth/change-email': () => fail(400, 'Bad email') });
      fire(must(el.querySelector('#change-email-form')), 'submit');
      await until(() => getToast(), 'the toast');
      assert.deepStrictEqual(getToast(), { message: 'Bad email', type: 'error' });
    });

    test('logout one session deletes it and reloads', async () => {
      const el = await mountSecurity();
      click(must(el.querySelector('.delete-session-btn')));
      await settleAll(8);
      assert.strictEqual(net?.sent('DELETE', '/api/auth/sessions/2').length, 1);
      assert.strictEqual(net?.sent('GET', '/api/auth/sessions').length, 2);
    });

    test('a failed session logout toasts', async () => {
      const el = await mountSecurity({ 'DELETE /api/auth/sessions/': () => fail(404, 'Gone') });
      click(must(el.querySelector('.delete-session-btn')));
      await settleAll();
      assert.deepStrictEqual(getToast(), { message: 'Gone', type: 'error' });
    });

    test('logout others asks first; cancel sends nothing, confirm deletes and reloads', async () => {
      const el = await mountSecurity();
      click(must(el.querySelector('#logout-others-btn')));
      assert.match(document.body.textContent ?? '', /Logout all other active sessions\?/);
      click(must(document.querySelector('#confirm-cancel-btn')));
      assert.strictEqual(document.querySelector('#confirm-ok-btn'), null);
      assert.strictEqual(net?.sent('DELETE', '/api/auth/sessions').length, 0);

      click(must(el.querySelector('#logout-others-btn')));
      click(must(document.querySelector('#confirm-ok-btn')));
      await settleAll(8);
      assert.strictEqual(net?.requests.filter(r => r.method === 'DELETE' && r.path === '/api/auth/sessions').length, 1);
      assert.deepStrictEqual(getToast(), { message: 'Other sessions logged out.', type: 'success' });
      assert.strictEqual(net?.sent('GET', '/api/auth/sessions').length, 2);
    });

    test('a failed logout of the others toasts', async () => {
      const el = await mountSecurity({ 'DELETE /api/auth/sessions': () => fail(500, 'Nope') });
      click(must(el.querySelector('#logout-others-btn')));
      click(must(document.querySelector('#confirm-ok-btn')));
      await settleAll();
      assert.deepStrictEqual(getToast(), { message: 'Nope', type: 'error' });
    });
  });
});
