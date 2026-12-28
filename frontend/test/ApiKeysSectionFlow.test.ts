/**
 * ApiKeysSection, mounted on a linkedom document with a fake fetch: the load,
 * create (general and Lightroom, the secret shown one time), delete, revoke of
 * a connected app, and the server message for each refusal. The markup of the
 * connected-apps table has its own test in ApiKeysSection.test.ts.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, click, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { spy } from './helpers/mock.ts';
import { getToast, setToast } from '../src/store.ts';
import { ApiKeysSection } from '../src/components/light/sections/ApiKeysSection.ts';

const KEYS = [
  { id: 1, name: 'laptop', prefix: 'pt_ab', scope: 'general', created_at: '2026-11-01T10:00:00Z' },
  { id: 2, name: 'classic', prefix: 'pt_lr', scope: 'lightroom', created_at: '2026-11-02T10:00:00Z' },
];
const CLIENTS = [{ client_id: 'c 1', redirect_hosts: [], registered_at: '2026-11-03T10:00:00Z', live_tokens: 1 }];

const toast = () => getToast() as { message?: string; type?: string } | null;
const okBtn = () => must(document.querySelector<HTMLElement>('#confirm-ok-btn, #prompt-ok-btn'), 'dialog ok');
function answer(value: string) {
  must(document.querySelector<HTMLInputElement>('#prompt-input'), 'prompt input').value = value;
  click(must(document.querySelector<HTMLElement>('#prompt-ok-btn')));
}

describe('ApiKeysSection (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch>;
  let root: HTMLElement;
  let section: ApiKeysSection;

  async function mount(over: Record<string, Route> = {}) {
    net = routeFetch({
      'GET /api/auth/api-keys': () => ({ api_keys: KEYS, total: 2 }),
      'GET /api/auth/oauth-clients': () => ({ clients: CLIENTS }),
      ...over,
    });
    section = new ApiKeysSection(root);
    section.mount();
    await settleAll();
  }

  beforeEach(() => {
    dom = setupDOM();
    setToast(null);
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    section?.unmount();
    net?.restore();
    setToast(null);
    dom.cleanup();
  });

  test('the load lists the keys with their scope, and the connected apps', async () => {
    await mount();
    const text = root.textContent ?? '';
    assert.match(text, /laptop/);
    assert.match(text, /pt_ab…/);
    assert.match(text, /General/);
    assert.match(text, /Lightroom \(create only\)/);
    assert.match(text, /Connected apps/);
    assert.match(text, /—/, 'an app with no redirect host shows a dash');
  });

  test('no keys and no mcp plugin: an empty state and no apps table', async () => {
    await mount({ 'GET /api/auth/api-keys': () => fail(500, 'x'), 'GET /api/auth/oauth-clients': () => fail(404, 'off') });
    assert.match(root.textContent ?? '', /No API keys found\./);
    assert.doesNotMatch(root.textContent ?? '', /Connected apps/);
  });

  test('Create API Key asks a name, shows the secret one time, copies it and reloads', async () => {
    await mount({ 'POST /api/auth/api-keys': () => ({ raw_key: 'pt_secret_123' }) });
    const writes = spy<[string], Promise<void>>(async () => {});
    Object.assign(navigator, { clipboard: { writeText: writes } });
    click(must(root.querySelector<HTMLElement>('#create-api-key-btn')));
    assert.match(document.body.textContent ?? '', /Enter a name for the new API key:/);
    answer('phone');
    await settleAll();
    assert.deepEqual(net.sent('POST', '/api/auth/api-keys')[0].body, { name: 'phone', expires_at: null, scope: 'general' });
    assert.match(document.body.textContent ?? '', /pt_secret_123/);
    click(okBtn());
    assert.deepEqual(writes.calls, [['pt_secret_123']]);
    assert.equal(net.sent('GET', '/api/auth/api-keys').length, 2, 'the list loads again');
  });

  test('Create Lightroom Key sends the lightroom scope; an empty name sends nothing', async () => {
    await mount({ 'POST /api/auth/api-keys': () => ({ raw_key: 'k' }) });
    click(must(root.querySelector<HTMLElement>('#create-lightroom-key-btn')));
    assert.match(document.body.textContent ?? '', /It can only create posts, tags and media/);
    answer('');
    await settleAll();
    assert.equal(net.sent('POST', '/api/auth/api-keys').length, 0);
    click(must(root.querySelector<HTMLElement>('#create-lightroom-key-btn')));
    answer('lr');
    await settleAll();
    assert.equal(net.sent('POST', '/api/auth/api-keys')[0].body.scope, 'lightroom');
  });

  test('a refused create shows the server message', async () => {
    await mount({ 'POST /api/auth/api-keys': () => fail(400, 'name is taken') });
    click(must(root.querySelector<HTMLElement>('#create-api-key-btn')));
    answer('dup');
    await settleAll();
    assert.deepEqual(toast(), { message: 'name is taken', type: 'error' });
  });

  test('Delete asks, sends the delete and reloads', async () => {
    await mount();
    click(must(root.querySelectorAll<HTMLElement>('.delete-api-key-btn')[1]));
    assert.match(document.body.textContent ?? '', /Applications using it will lose access/);
    click(okBtn());
    await settleAll();
    assert.equal(net.sent('DELETE', '/api/auth/api-keys/2').length, 1);
    assert.equal(net.sent('GET', '/api/auth/api-keys').length, 2);
  });

  test('a refused delete shows the server message', async () => {
    await mount({ 'DELETE /api/auth/api-keys/': () => fail(404, 'no such key') });
    click(must(root.querySelector<HTMLElement>('.delete-api-key-btn')));
    click(okBtn());
    await settleAll();
    assert.deepEqual(toast(), { message: 'no such key', type: 'error' });
  });

  test('Revoke asks, sends the revoke with the id encoded, and reloads', async () => {
    await mount();
    click(must(root.querySelector<HTMLElement>('.revoke-oauth-client-btn')));
    assert.match(document.body.textContent ?? '', /Revoke this app\?/);
    click(okBtn());
    await settleAll();
    assert.equal(net.sent('DELETE', '/api/auth/oauth-clients/c%201').length, 1);
    assert.equal(net.sent('GET', '/api/auth/oauth-clients').length, 2);
  });

  test('a refused revoke shows the server message', async () => {
    await mount({ 'DELETE /api/auth/oauth-clients/': () => fail(500, 'store locked') });
    click(must(root.querySelector<HTMLElement>('.revoke-oauth-client-btn')));
    click(okBtn());
    await settleAll();
    assert.deepEqual(toast(), { message: 'store locked', type: 'error' });
  });
});
