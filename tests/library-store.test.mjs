// lib/library-store.js is the IndexedDB repository guarding the durable library: the legacy
// migration, the v1→v2 upgrade, save/eviction under the cap, lazy paging, and the localOnly
// isolation the screen-size preview depends on. These run against fake-indexeddb (an injected
// implementation — the store takes one precisely so tests never need a browser).
import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory, IDBKeyRange} from 'fake-indexeddb';
import {createLibraryStore, LIBRARY_REVISION_KEY} from '../lib/library-store.js';

// Minimal browser.storage.local stub: get(key)/set(obj)/remove(keys) over a plain object.
function memStorage(initial = {}) {
  const data = structuredClone(initial);
  return {
    data,
    async get(key) {
      if (key === undefined) return structuredClone(data);
      return Object.prototype.hasOwnProperty.call(data, key) ? {[key]: structuredClone(data[key])} : {};
    },
    async set(obj) { Object.assign(data, structuredClone(obj)); },
    async remove(keys) { for (const k of [].concat(keys)) delete data[k]; },
  };
}
function makeStore(initialStorage) {
  return createLibraryStore({indexedDBImpl: new IDBFactory(), keyRange: IDBKeyRange, storage: memStorage(initialStorage)});
}

test('save round-trips a record with its PGN, normalized, and keeps PGNs out of summaries', async () => {
  const store = makeStore();
  await store.save({id: 'g1', savedAt: 5, myAcc: 80, opRating: 1500, ownerStatus: 'owned',
    url: 'https://lichess.org/ABCD1234'}, '1. e4 e5 *');
  const rec = await store.get('g1');
  assert.equal(rec.pgn, '1. e4 e5 *');
  assert.equal(rec.myAccSort, 80);
  assert.equal(rec.opRatingSort, 1500);
  assert.equal(rec.previewKey, 'lichess:ABCD1234');
  assert.equal(await store.getPgn('g1'), '1. e4 e5 *');
  assert.equal(await store.has('g1'), true);
  assert.equal(await store.count(), 1);
  const rows = await store.listAll();
  assert.ok(rows.every(row => !Object.hasOwn(row, 'pgn')), 'listAll must not materialize PGNs');
  await assert.rejects(store.save({id: '', savedAt: 1}, 'x'), /non-empty string id/);
});

test('the legacy storage.local library migrates once, as unknown-owner, with PGNs kept', async () => {
  // The value stored under 'library' is the array itself: the code reads it back through
  // storage.get('library').library (the wrapper object browser.storage.local returns).
  const storage = memStorage({library: [
    {id: 'old1', pgn: '1. d4 d5 *', myName: 'Me', opName: 'You', savedAt: 3, ownerStatus: 'owned'},
    {noId: true, pgn: 'junk'},
    'not-an-object',
  ]});
  const store = createLibraryStore({indexedDBImpl: new IDBFactory(), keyRange: IDBKeyRange, storage});
  await store.ready();
  assert.equal(await store.count(), 1, 'invalid legacy records are skipped');
  const rec = await store.get('old1');
  assert.equal(rec.pgn, '1. d4 d5 *');
  assert.equal(rec.ownerStatus, 'unknown', 'legacy records never claim ownership without evidence');
  assert.equal(rec.ownerSource, 'legacy');
  // The marker must hold: even if the legacy array changes underneath, ready() does not re-import.
  storage.data.library = [{id: 'old2', pgn: 'x', savedAt: 9}];
  await store.ready();
  assert.equal(await store.count(), 1);
  assert.equal(await store.get('old2'), null);
});

test('a v1 database upgrades to v2: rows are normalized and the retention indexes appear', async () => {
  const factory = new IDBFactory();
  await new Promise((resolve, reject) => {
    const req = factory.open('ChessReviewLibrary', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('games', {keyPath: 'id'}); };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('games', 'readwrite');
      tx.objectStore('games').put({id: 'v1row', savedAt: '7', myAcc: '82', ownerStatus: 'nonsense',
        url: 'https://lichess.org/ZYXW9876'});
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = tx.onabort = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
  const store = createLibraryStore({indexedDBImpl: factory, keyRange: IDBKeyRange, storage: memStorage()});
  await store.ready();
  const rec = await store.get('v1row');
  assert.equal(rec.savedAt, 7, 'savedAt is normalized to a number');
  assert.equal(rec.myAccSort, 82);
  assert.equal(rec.ownerStatus, 'unknown', 'an invalid ownerStatus falls back to unknown');
  assert.equal(rec.previewKey, 'lichess:ZYXW9876');
  // The byMyAcc index powers sort:'accuracy' paging — proof the v2 indexes were created.
  const page = await store.queryPage({sort: 'accuracy', limit: 5});
  assert.deepEqual(page.records.map(row => row.id), ['v1row']);
});

test('save evicts only identified non-owner games: oldest unstarred first, then starred', async () => {
  const store = makeStore();
  const put = (id, extra) => store.save({id, ownerStatus: extra.ownerStatus, fav: !!extra.fav, savedAt: extra.savedAt}, `${id} pgn`, {limit: 3});
  await put('a', {savedAt: 1, ownerStatus: 'other'});
  await put('b', {savedAt: 2, ownerStatus: 'other', fav: true});
  await put('c', {savedAt: 3, ownerStatus: 'owned'});
  const d = await put('d', {savedAt: 4}); // unknown-owner: protected
  assert.deepEqual(d.dropped, ['a'], 'the oldest unstarred non-owner game is evicted first');
  assert.equal(await store.get('a'), null);
  assert.equal(await store.getPgn('a'), '', 'the evicted PGN goes with it');
  assert.equal((await store.get('d')).ownerStatus, 'unknown');
  const e = await put('e', {savedAt: 5, ownerStatus: 'owned'});
  assert.deepEqual(e.dropped, ['b'], 'with no unstarred candidate left, the starred one goes');
  const f = await put('f', {savedAt: 6, ownerStatus: 'owned'});
  assert.deepEqual(f.dropped, [], 'protected owner/unknown records are never evicted: a soft cap');
  assert.equal(await store.count(), 4);
  assert.ok(await store.get('c'));
  assert.ok(await store.get('f'));
});

test('queryPage paginates newest-first, filters, and never materializes PGNs', async () => {
  const store = makeStore();
  for (let i = 1; i <= 5; i++) {
    await store.save({id: 'g' + i, savedAt: i, ownerStatus: 'owned', myAcc: i * 10,
      result: i % 2 ? 'win' : 'loss', fav: i === 5, type: 'Blitz', hasBrilliant: i === 2}, 'p' + i);
  }
  const page = await store.queryPage({limit: 2});
  assert.deepEqual(page.records.map(row => row.id), ['g5', 'g4']);
  assert.equal(page.total, 5);
  assert.ok(page.records.every(row => !Object.hasOwn(row, 'pgn')));
  const off = await store.queryPage({offset: 2, limit: 2});
  assert.deepEqual(off.records.map(row => row.id), ['g3', 'g2']);
  const wins = await store.queryPage({result: 'win', limit: 10});
  assert.equal(wins.total, 3, 'filtered totals count matches, not the whole library');
  const favs = await store.queryPage({status: 'favorite', limit: 10});
  assert.deepEqual(favs.records.map(row => row.id), ['g5']);
  const acc = await store.queryPage({sort: 'accuracy', limit: 10});
  assert.deepEqual(acc.records.map(row => row.id), ['g5', 'g4', 'g3', 'g2', 'g1']);
});

test('capacity counts protected vs non-owner records and the room left', async () => {
  const store = makeStore();
  await store.save({id: 'cap-owned', savedAt: 1, ownerStatus: 'owned'}, 'p');
  await store.save({id: 'cap-other', savedAt: 2, ownerStatus: 'other'}, 'p');
  await store.save({id: 'cap-unknown', savedAt: 3}, 'p'); // no ownerStatus → unknown → protected
  assert.deepEqual(await store.capacity(10), {total: 3, protectedCount: 2, nonOwnerCount: 1, room: 8});
});

test('update patches (object or function), remove clears both stores, mutations signal the revision', async () => {
  const storage = memStorage();
  const store = createLibraryStore({indexedDBImpl: new IDBFactory(), keyRange: IDBKeyRange, storage});
  await store.save({id: 'u1', savedAt: 1, ownerStatus: 'owned', myAcc: 50}, '1. e4 *');
  assert.ok(storage.data[LIBRARY_REVISION_KEY], 'a save must publish the cross-tab revision signal');
  const patched = await store.update('u1', {myAcc: 91});
  assert.equal(patched.myAcc, 91);
  assert.equal(patched.ownerStatus, 'owned');
  const renamed = await store.update('u1', rec => ({myName: 'Someone'}));
  assert.equal(renamed.myName, 'Someone');
  assert.equal(await store.getPgn('u1'), '1. e4 *');
  await store.remove(['u1']);
  assert.equal(await store.get('u1'), null);
  assert.equal(await store.getPgn('u1'), '');
  assert.equal(await store.has('u1'), false);
  assert.deepEqual(await store.listIds(), []);
  const before = storage.data[LIBRARY_REVISION_KEY];
  await store.remove([]);
  assert.equal(storage.data[LIBRARY_REVISION_KEY], before, 'an empty removal must not signal');
});

test('replaceAll swaps the whole library and skips invalid rows', async () => {
  const store = makeStore();
  await store.save({id: 'keep-old', savedAt: 1, ownerStatus: 'owned'}, 'old pgn');
  const result = await store.replaceAll([
    {id: 'new1', savedAt: 9, ownerStatus: 'owned', myName: 'A'},
    {id: '', savedAt: 8},
    {id: 'new2', savedAt: 10, ownerStatus: 'other', pgn: '1. c4 *'},
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual((await store.listIds()).sort(), ['new1', 'new2']);
  assert.equal(await store.getPgn('new2'), '1. c4 *');
  assert.equal(await store.get('keep-old'), null);
  await assert.rejects(store.replaceAll('not-an-array'), /must be an array/);
});

test('getByPreviewKey finds the saved game for a platform URL', async () => {
  const store = makeStore();
  await store.save({id: 'pv1', savedAt: 1, ownerStatus: 'owned', url: 'https://lichess.org/ABCD1234'}, 'p');
  assert.equal((await store.getByPreviewKey('lichess:ABCD1234'))?.id, 'pv1');
  assert.equal(await store.getByPreviewKey('lichess:ZZZZ0000'), null);
  assert.equal(await store.getByPreviewKey(''), null);
});

test('localOnly never touches IndexedDB and serves from memory + storage (preview isolation)', async () => {
  const exploding = {open() { throw Error('localOnly must never open IndexedDB'); }};
  const storage = memStorage({library: [{id: 'legacy-local', pgn: '1. e4 *', savedAt: 1}]});
  const store = createLibraryStore({indexedDBImpl: exploding, keyRange: IDBKeyRange, storage, localOnly: true});
  const rows = await store.listAll();
  assert.ok(rows.some(row => row.id === 'legacy-local'), 'the legacy array is still visible');
  const saved = await store.save({id: 'mem1', savedAt: 2, ownerStatus: 'owned'}, '1. d4 *');
  assert.equal(saved.record.id, 'mem1');
  assert.equal((await store.get('mem1')).pgn, '1. d4 *');
  assert.equal(await store.count(), 2);
  assert.equal((await store.queryPage({limit: 1})).records.length, 1);
});

test('a missing IndexedDB fails loudly without claiming the library changed', async () => {
  const store = createLibraryStore({indexedDBImpl: undefined, keyRange: IDBKeyRange, storage: memStorage()});
  await assert.rejects(store.ready(), /IndexedDB is unavailable; the saved library was not changed/);
  await assert.rejects(store.listAll(), /IndexedDB is unavailable/);
});