/**
 * utils/offlineStore.ts over the in-memory IndexedDB: the schema upgrade, a
 * snapshot that replaces the old one, the reads, the post order, the meta
 * store, and the error paths.
 */
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';

import { installFakeIndexedDB, type FakeIndexedDB } from './helpers/fakeIndexedDB.ts';
import type * as OfflineStore from '../src/utils/offlineStore.ts';

describe('offlineStore', () => {
  let idb: FakeIndexedDB;
  let store: typeof OfflineStore;

  before(async () => {
    store = await import('../src/utils/offlineStore.ts');
  });

  beforeEach(() => { idb = installFakeIndexedDB(); });
  afterEach(() => { idb.restore(); });

  test('the first open creates every store, with its key path', async () => {
    await store.saveMeta('k', 1);
    assert.strictEqual(idb.upgrades, 1);
    assert.deepStrictEqual([...idb.stores.keys()].sort(),
      ['blobs', 'media', 'meta', 'mutation_queue', 'posts', 'tag_locations', 'tag_relationships', 'tags']);
    assert.deepStrictEqual(idb.stores.get('tag_relationships')?.keyPath, ['parent_id', 'child_id']);
    assert.strictEqual(idb.stores.get('tag_locations')?.keyPath, 'tag_id');
    assert.strictEqual(idb.stores.get('meta')?.keyPath, 'key');
  });

  test('an upgrade keeps the stores that exist', async () => {
    // A store that is there before the first upgrade, with a row in it.
    idb.stores.set('posts', { keyPath: 'id', rows: new Map([['9', { id: 9, slug: 'kept' }]]) });
    assert.deepStrictEqual(await store.getPostBySlug('kept'), { id: 9, slug: 'kept' });
    assert.strictEqual(idb.upgrades, 1);
    assert.ok(idb.stores.has('blobs'), 'the missing stores are made');
  });

  test('saveSnapshot replaces each store and the reads return the rows', async () => {
    await store.saveSnapshot({
      posts: [{ id: 1, slug: 'old' }],
      tags: [{ id: 1, name: 'gone' }],
    });
    await store.saveSnapshot({
      posts: [
        { id: 1, slug: 'a', published_at: '2026-01-01T00:00:00Z' },
        { id: 2, slug: 'b', created_at: '2026-03-01T00:00:00Z' },
        { id: 3, slug: 'c', published_at: '2026-02-01T00:00:00Z', created_at: '2025-01-01T00:00:00Z' },
      ],
      tags: [{ id: 5, name: 'sea' }],
      tag_relationships: [{ parent_id: 5, child_id: 6 }, { parent_id: 5, child_id: 7 }],
      tag_locations: [{ tag_id: 5, lat: 1, lng: 2 }],
      // media omitted: the store is cleared and stays empty.
    });

    assert.deepStrictEqual(await store.getTags(), [{ id: 5, name: 'sea' }]);
    assert.strictEqual((await store.getTagRelationships() as unknown[]).length, 2);
    assert.deepStrictEqual(await store.getTagLocations(), [{ tag_id: 5, lat: 1, lng: 2 }]);
    assert.deepStrictEqual(idb.rows('media'), []);

    const posts = await store.listPosts() as { slug: string }[];
    assert.deepStrictEqual(posts.map(p => p.slug), ['b', 'c', 'a'], 'newest first, published_at before created_at');

    assert.deepStrictEqual(await store.getPostBySlug('c'), posts[1]);
    assert.strictEqual(await store.getPostBySlug('old'), undefined);
  });

  test('meta round-trips a value and a missing key reads as null', async () => {
    await store.saveMeta('last_sync', '2026-12-01');
    await store.saveMeta('last_sync', '2026-12-02');
    assert.strictEqual(await store.getMeta('last_sync'), '2026-12-02');
    assert.strictEqual(await store.getMeta('nothing'), null);
    assert.deepStrictEqual(idb.rows('meta'), [{ key: 'last_sync', value: '2026-12-02' }]);
  });

  test('an open error rejects the call', async () => {
    idb.fail.open = true;
    await assert.rejects(store.getTags(), /open failed/);
  });

  test('a request error rejects each read', async () => {
    await store.saveMeta('x', 1);
    for (const read of [
      () => store.getPostBySlug('a'), () => store.listPosts(), () => store.getMeta('x'),
      () => store.getTags(), () => store.getTagRelationships(), () => store.getTagLocations(),
    ]) {
      idb.fail.request = true;
      await assert.rejects(read(), /request failed/);
    }
  });

  test('a commit error rejects the writes', async () => {
    await store.saveMeta('x', 1);
    idb.fail.commit = true;
    await assert.rejects(store.saveMeta('x', 2), /commit failed/);
    idb.fail.commit = true;
    await assert.rejects(store.saveSnapshot({ posts: [] }), /commit failed/);
  });
});
