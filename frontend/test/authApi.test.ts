/**
 * api/auth.ts — the URL, method and body of each call, the client-side
 * password hash (Web Crypto and the pure-JS fallback agree), the error
 * mapping of a non-2xx reply, and the WebAuthn wire encoding of the passkey
 * ceremonies.
 */
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM } from './helpers/dom.ts';
import { routeFetch, fail } from './helpers/routeFetch.ts';
import type * as Auth from '../src/api/auth.ts';

const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const PW = '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8'; // "password"

const b64url = (bytes: number[]) =>
  Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
const bytesOf = (buf: ArrayBuffer) => [...new Uint8Array(buf)];
const buf = (bytes: number[]) => new Uint8Array(bytes).buffer;

describe('api/auth', () => {
  let dom: ReturnType<typeof setupDOM>;
  let auth: typeof Auth;
  let net: ReturnType<typeof routeFetch>;

  before(async () => { auth = await import('../src/api/auth.ts'); });
  beforeEach(() => { dom = setupDOM(); });
  afterEach(() => { net?.restore(); dom.cleanup(); });

  describe('sha256', () => {
    test('Web Crypto gives the standard digest', async () => {
      assert.strictEqual(await auth.sha256('abc'), ABC);
    });

    test('the pure-JS fallback gives the same digest', async () => {
      Object.defineProperty(window, 'crypto', { value: undefined, configurable: true });
      assert.strictEqual(await auth.sha256('abc'), ABC);
      assert.strictEqual(await auth.sha256(''), EMPTY);
      assert.strictEqual(await auth.sha256('password'), PW);
      const long = 'x'.repeat(130); // more than two 64-byte blocks
      Object.defineProperty(window, 'crypto', { value: globalThis.crypto, configurable: true });
      const expected = await auth.sha256(long);
      Object.defineProperty(window, 'crypto', { value: undefined, configurable: true });
      assert.strictEqual(await auth.sha256(long), expected);
      assert.strictEqual(await auth.sha256('ü→'), '', 'a char above 0xFF is not hashed');
    });
  });

  describe('session calls', () => {
    test('login sends the hashed password under `name`, and null for no username', async () => {
      net = routeFetch({ 'POST /api/auth/login': () => ({ message: 'ok', user: { id: 1 } }) });
      const res = await auth.login('', 'password', true);
      assert.deepStrictEqual(res, { message: 'ok', user: { id: 1 } });
      assert.deepStrictEqual(net.requests[0].body, { username: null, name: PW, remember_me: true });
      await auth.login('owner', 'password');
      assert.deepStrictEqual(net.requests[1].body, { username: 'owner', name: PW, remember_me: false });
    });

    test('a 401 on login maps to { status, message } and does not ask for a login', async () => {
      net = routeFetch({ 'POST /api/auth/login': () => fail(401, 'Invalid credentials') });
      let asked = 0;
      window.addEventListener('api:unauthorized', () => asked++);
      await assert.rejects(auth.login(null, 'x'), (e: { status: number; message: string }) =>
        e.status === 401 && e.message === 'Invalid credentials');
      assert.strictEqual(asked, 0);
    });

    test('getMe returns the user, null on 401, and throws on other errors', async () => {
      let reply: unknown = { id: 2, username: 'o' };
      net = routeFetch({ 'GET /api/auth/me': () => reply });
      assert.deepStrictEqual(await auth.getMe(), { id: 2, username: 'o' });
      reply = fail(401, 'no session');
      assert.strictEqual(await auth.getMe(), null);
      reply = fail(500, 'boom');
      await assert.rejects(auth.getMe(), (e: { status: number }) => e.status === 500);
    });

    test('password and email changes hash the current password', async () => {
      net = routeFetch({});
      await auth.changePassword('password', 'abc');
      await auth.changeEmail('password', 'me@example.com');
      assert.deepStrictEqual(net.requests.map(r => [r.method, r.path, r.body]), [
        ['POST', '/api/auth/change-password', { current_name: PW, new_name: ABC }],
        ['POST', '/api/auth/change-email', { current_name: PW, email: 'me@example.com' }],
      ]);
    });

    test('logout, sessions, passkey status, api keys and oauth clients hit their endpoints', async () => {
      net = routeFetch({});
      await auth.logout();
      await auth.getSessions();
      await auth.deleteSession(7);
      await auth.deleteAllOtherSessions();
      await auth.getPasskeyStatus();
      await auth.deletePasskey();
      await auth.getApiKeys();
      await auth.createApiKey('lr');
      await auth.createApiKey('cli', '2027-01-01T00:00:00Z', 'lightroom');
      await auth.revokeApiKey(3);
      await auth.deleteApiKey(3);
      await auth.getOAuthClients();
      await auth.revokeOAuthClient('a b/c');
      assert.deepStrictEqual(net.requests.map(r => `${r.method} ${r.url}`), [
        'POST /api/auth/logout',
        'GET /api/auth/sessions',
        'DELETE /api/auth/sessions/7',
        'DELETE /api/auth/sessions',
        'GET /api/auth/webauthn/status',
        'DELETE /api/auth/webauthn/credential',
        'GET /api/auth/api-keys',
        'POST /api/auth/api-keys',
        'POST /api/auth/api-keys',
        'POST /api/auth/api-keys/3/revoke',
        'DELETE /api/auth/api-keys/3',
        'GET /api/auth/oauth-clients',
        'DELETE /api/auth/oauth-clients/a%20b%2Fc',
      ]);
      assert.deepStrictEqual(net.requests[7].body, { name: 'lr', expires_at: null, scope: 'general' });
      assert.deepStrictEqual(net.requests[8].body, { name: 'cli', expires_at: '2027-01-01T00:00:00Z', scope: 'lightroom' });
    });

    test('a non-2xx reply on a session call rejects with its status and message', async () => {
      net = routeFetch({ 'DELETE /api/auth/sessions/': () => fail(404, 'no such session') });
      await assert.rejects(auth.deleteSession(9), (e: { status: number; message: string }) =>
        e.status === 404 && e.message === 'no such session');
    });
  });

  describe('passkeys', () => {
    test('registerPasskey decodes the options and sends the attestation base64url-encoded', async () => {
      net = routeFetch({
        'POST /api/auth/webauthn/register/begin': () => ({
          publicKey: {
            challenge: b64url([1, 2, 3]),
            rp: { name: 'Point' },
            user: { id: b64url([9, 9]), name: 'owner', displayName: 'Owner' },
            excludeCredentials: [{ type: 'public-key', id: b64url([251, 255, 190]) }],
          },
        }),
      });
      let seen: CredentialCreationOptions | undefined;
      Object.assign(navigator, {
        credentials: {
          create: async (opts: CredentialCreationOptions) => {
            seen = opts;
            return {
              id: 'cred-1', type: 'public-key', rawId: buf([251, 255]),
              response: { clientDataJSON: buf([1]), attestationObject: buf([2, 3]) },
            };
          },
        },
      });

      await auth.registerPasskey();

      const pk = seen?.publicKey as PublicKeyCredentialCreationOptions;
      assert.deepStrictEqual(bytesOf(pk.challenge as ArrayBuffer), [1, 2, 3]);
      assert.deepStrictEqual(bytesOf(pk.user.id as ArrayBuffer), [9, 9]);
      assert.strictEqual(pk.user.name, 'owner');
      assert.deepStrictEqual(bytesOf(pk.excludeCredentials?.[0].id as ArrayBuffer), [251, 255, 190]);

      const finish = net.sent('POST', '/api/auth/webauthn/register/finish')[0];
      assert.deepStrictEqual(finish.body, {
        id: 'cred-1', rawId: '-_8', type: 'public-key',
        response: { clientDataJSON: 'AQ', attestationObject: 'AgM' },
      });
    });

    test('loginWithPasskey sends the assertion fields and returns the user', async () => {
      net = routeFetch({
        'POST /api/auth/webauthn/login/begin': () => ({
          publicKey: { challenge: b64url([4]), allowCredentials: [{ type: 'public-key', id: b64url([5]) }] },
        }),
        'POST /api/auth/webauthn/login/finish': () => ({ message: 'ok', user: { id: 1 } }),
      });
      let seen: CredentialRequestOptions | undefined;
      Object.assign(navigator, {
        credentials: {
          get: async (opts: CredentialRequestOptions) => {
            seen = opts;
            return {
              id: 'c', type: 'public-key', rawId: buf([1]),
              response: { clientDataJSON: buf([1]), authenticatorData: buf([2]), signature: buf([3]), userHandle: buf([4]) },
            };
          },
        },
      });

      const res = await auth.loginWithPasskey();

      assert.deepStrictEqual(res, { message: 'ok', user: { id: 1 } });
      const pk = seen?.publicKey as PublicKeyCredentialRequestOptions;
      assert.deepStrictEqual(bytesOf(pk.challenge as ArrayBuffer), [4]);
      assert.deepStrictEqual(bytesOf(pk.allowCredentials?.[0].id as ArrayBuffer), [5]);
      const finish = net.sent('POST', '/api/auth/webauthn/login/finish')[0];
      assert.deepStrictEqual(finish.body.response, {
        clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw', userHandle: 'BA',
      });
    });

    test('options with no credential list and an assertion with no user handle', async () => {
      net = routeFetch({
        'POST /api/auth/webauthn/login/begin': () => ({ publicKey: { challenge: b64url([4]) } }),
      });
      let seen: CredentialRequestOptions | undefined;
      Object.assign(navigator, {
        credentials: {
          get: async (opts: CredentialRequestOptions) => {
            seen = opts;
            return {
              id: 'c', type: 'public-key', rawId: buf([1]),
              response: { clientDataJSON: buf([1]), authenticatorData: buf([2]), signature: buf([3]), userHandle: null },
            };
          },
        },
      });
      await auth.loginWithPasskey();
      assert.ok(!('allowCredentials' in (seen?.publicKey ?? {})));
      const finish = net.sent('POST', '/api/auth/webauthn/login/finish')[0];
      assert.ok(!('userHandle' in (finish.body.response as object)));
    });
  });
});
