/**
 * utils/sync.ts — the offline mutation queue drain, over the in-memory
 * IndexedDB and a fake fetch: the order of the queue, temp-id resolution in
 * URLs and bodies, the file upload, halt on the first failure, retry of a
 * failed op, and the guards (offline, empty queue, a drain already running).
 */
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { setupDOM } from './helpers/dom.ts';
import { installFakeIndexedDB, type FakeIndexedDB } from './helpers/fakeIndexedDB.ts';
import { routeFetch, fail } from './helpers/routeFetch.ts';
import type * as Sync from '../src/utils/sync.ts';
import type * as Store from '../src/store.ts';
import type { QueuedOp } from '../src/utils/mutationQueue.ts';

const op = (id: string, t: number, over: Partial<QueuedOp>): QueuedOp => ({
  id, timestamp: t, method: 'POST', url: '/api/posts', body: null, blob_key: null,
  status: 'pending', error: null, temp_id_map: {}, ...over,
});

describe('syncQueue', () => {
  let dom: ReturnType<typeof setupDOM>;
  let idb: FakeIndexedDB;
  let net: ReturnType<typeof routeFetch> | null = null;
  let syncQueue: typeof Sync.syncQueue;
  let store: typeof Store;
  let events: string[];
  const quiet = { log: console.log, error: console.error };

  before(async () => {
    ({ syncQueue } = await import('../src/utils/sync.ts'));
    store = await import('../src/store.ts');
  });

  beforeEach(() => {
    dom = setupDOM();
    idb = installFakeIndexedDB();
    idb.seed('mutation_queue', 'id', []);
    idb.seed('blobs', 'id', []);
    events = [];
    for (const t of ['sync:complete', 'sync:failed']) window.addEventListener(t, () => events.push(t));
    console.log = () => {};
    console.error = () => {};
  });

  afterEach(() => {
    Object.assign(console, quiet);
    net?.restore();
    net = null;
    idb.restore();
    dom.cleanup();
  });

  test('offline: nothing is read or sent', async () => {
    idb.seed('mutation_queue', 'id', [op('local_a', 1, {})]);
    Object.assign(navigator, { onLine: false });
    net = routeFetch({});
    await syncQueue();
    assert.strictEqual(net.requests.length, 0);
    assert.deepStrictEqual(events, []);
  });

  test('no pending or failed op: nothing is sent and no event fires', async () => {
    idb.seed('mutation_queue', 'id', [op('local_a', 1, { status: 'syncing' })]);
    net = routeFetch({});
    await syncQueue();
    assert.strictEqual(net.requests.length, 0);
    assert.deepStrictEqual(events, []);
  });

  test('ops go out oldest first, and temp ids resolve to the server ids', async () => {
    idb.seed('blobs', 'id', [{ id: 'local_m', data: new Uint8Array([1, 2]).buffer, type: 'image/jpeg', name: 'p.jpg' }]);
    idb.seed('mutation_queue', 'id', [
      op('local_del', 40, { method: 'DELETE', url: '/api/posts/local_p/tags/3', body: { ignored: true } }),
      op('local_put', 30, { method: 'PUT', url: '/api/posts/local_p?x=1', body: { title: 'B', media: ['local_m', 'keep'], deep: { cover: 'local_m' }, n: 4 } }),
      op('local_p', 20, { body: { title: 'A', cover_id: 'local_m' } }),
      op('local_m', 10, { url: '/api/media', blob_key: 'local_m', body: {} }),
    ]);
    net = routeFetch({
      'POST /api/media': () => ({ id: 77 }),
      'POST /api/posts': () => ({ id: 5 }),
      'PUT /api/posts/5': () => ({ ok: true }),
      'DELETE /api/posts/5': () => null,
    });

    await syncQueue();

    assert.deepStrictEqual(net.requests.map(r => `${r.method} ${r.url}`), [
      'POST /api/media', 'POST /api/posts', 'PUT /api/posts/5?x=1', 'DELETE /api/posts/5/tags/3',
    ]);
    const [upload, create, put, del] = net.requests;
    const file = (upload.body.raw as FormData).get('file') as File;
    assert.strictEqual(file.name, 'p.jpg');
    assert.strictEqual(file.type, 'image/jpeg');
    assert.deepStrictEqual(create.body, { title: 'A', cover_id: 77 });
    assert.deepStrictEqual(put.body, { title: 'B', media: [77, 'keep'], deep: { cover: 77 }, n: 4 });
    assert.deepStrictEqual(del.body, { raw: undefined }, 'a DELETE sends no body');

    assert.deepStrictEqual(idb.rows('mutation_queue'), [], 'each op is deleted on success');
    assert.deepStrictEqual(idb.rows('blobs'), [], 'the blob goes with its op');
    assert.deepStrictEqual(events, ['sync:complete']);
    assert.deepStrictEqual(store.getOfflineStatus(), { pending: 0, failed: 0, syncing: 0, has_ops: false });
  });

  test('the first failure halts the drain and marks that op failed', async () => {
    idb.seed('mutation_queue', 'id', [
      op('local_a', 1, { body: { title: 'A' } }),
      op('local_b', 2, { body: { title: 'B' } }),
    ]);
    net = routeFetch({ 'POST /api/posts': () => fail(500, 'disk full') });

    await syncQueue();

    assert.strictEqual(net.requests.length, 1, 'the second op is not sent');
    const [a, b] = idb.rows('mutation_queue') as unknown as QueuedOp[];
    assert.strictEqual(a.status, 'failed');
    assert.strictEqual(a.error, 'disk full');
    assert.strictEqual(b.status, 'pending');
    assert.deepStrictEqual(events, ['sync:failed', 'sync:complete']);
    assert.deepStrictEqual(store.getOfflineStatus(), { pending: 1, failed: 1, syncing: 0, has_ops: true });
  });

  test('a network error is stored on the op', async () => {
    idb.seed('mutation_queue', 'id', [op('local_a', 1, {})]);
    net = routeFetch({});
    globalThis.fetch = async () => { throw new TypeError('offline'); };
    await syncQueue();
    const [a] = idb.rows('mutation_queue') as unknown as QueuedOp[];
    assert.strictEqual(a.status, 'failed');
    assert.strictEqual(a.error, 'Network error — check your connection.');
  });

  test('a failed op is sent again on the next drain', async () => {
    idb.seed('mutation_queue', 'id', [op('local_a', 1, { status: 'failed', error: 'old', body: { t: 1 } })]);
    net = routeFetch({ 'POST /api/posts': () => ({ id: 3 }) });
    await syncQueue();
    assert.strictEqual(net.sent('POST', '/api/posts').length, 1);
    assert.deepStrictEqual(idb.rows('mutation_queue'), []);
  });

  test('a second call while a drain runs does nothing', async () => {
    idb.seed('mutation_queue', 'id', [op('local_a', 1, { body: { t: 1 } })]);
    net = routeFetch({ 'POST /api/posts': () => ({ id: 3 }) });
    const first = syncQueue();
    // Let the first call read the queue and set its running flag.
    await new Promise(r => setTimeout(r, 5));
    await syncQueue();
    await first;
    assert.strictEqual(net.requests.length, 1);
    assert.deepStrictEqual(events, ['sync:complete']);
  });
});
