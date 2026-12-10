// IndexedDB repository for durable game-library records. Browser storage.local remains the
// compatibility store for small settings and per-game analysis caches; library PGNs and summaries
// are kept in separate IndexedDB stores so listing a large library never clones every PGN.
import {LIBRARY_LIMIT, trimLibrary} from './library-capacity.js';
import {previewGameKey} from './button-preview.js';

export const LIBRARY_DB_NAME = 'ChessReviewLibrary';
export const LIBRARY_DB_VERSION = 1;
export const LIBRARY_REVISION_KEY = 'libraryRevision';
export const ANALYSIS_CACHE_LIMIT = 1000;

const validRecord = record => record && typeof record === 'object' && typeof record.id === 'string' && record.id;
const ownerStatus = value => ['owned', 'other', 'unknown'].includes(value) ? value : 'unknown';
const favRank = record => record.fav ? 1 : 0;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || Error('IndexedDB request failed'));
  });
}
function transactionResult(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () => reject(transaction.error || Error('IndexedDB transaction failed'));
  });
}
function indexedDbUnavailable() {
  return Error('IndexedDB is unavailable; the saved library was not changed.');
}

/**
 * Open the durable review library. `storage` is browser.storage.local and is only used for the
 * one-time legacy migration plus a small revision signal. `localOnly` is reserved for the
 * screen-size preview's isolated memory storage; it must never touch the real IndexedDB.
 */
export function createLibraryStore({indexedDBImpl = globalThis.indexedDB, keyRange = globalThis.IDBKeyRange,
  storage = null, localOnly = false} = {}) {
  let dbPromise = null, migrationPromise = null, lastSignal = null;
  const memory = new Map();
  const memoryPgn = new Map();

  function open() {
    if (localOnly) return Promise.resolve(null);
    if (!indexedDBImpl?.open) return Promise.reject(indexedDbUnavailable());
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const req = indexedDBImpl.open(LIBRARY_DB_NAME, LIBRARY_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('games')) {
          const games = db.createObjectStore('games', {keyPath: 'id'});
          games.createIndex('bySavedAt', 'savedAt', {unique: false});
          games.createIndex('byPreviewKey', 'previewKey', {unique: false});
          games.createIndex('byRetention', ['ownerStatus', 'favRank', 'savedAt'], {unique: false});
        }
        if (!db.objectStoreNames.contains('pgns')) db.createObjectStore('pgns', {keyPath: 'id'});
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', {keyPath: 'key'});
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error || indexedDbUnavailable());
      req.onblocked = () => reject(Error('Another Chess Review tab is blocking the library upgrade. Close older tabs and retry.'));
    });
    return dbPromise;
  }

  async function ready() {
    if (localOnly) return;
    if (!storage?.get) throw Error('Library migration needs browser storage access.');
    if (migrationPromise) return migrationPromise;
    migrationPromise = (async () => {
      const db = await open();
      const check = db.transaction('meta', 'readonly');
      const marker = await requestResult(check.objectStore('meta').get('legacy-library-v1'));
      await transactionResult(check);
      if (marker?.done) return;

      // The shipped cap kept this legacy array small. Import all valid records as unknown: older
      // records do not carry trustworthy ownership provenance and must never be auto-evicted.
      const legacy = await storage.get('library');
      const records = Array.isArray(legacy?.library) ? legacy.library.filter(validRecord) : [];
      const tx = db.transaction(['games', 'pgns', 'meta'], 'readwrite');
      const games = tx.objectStore('games'), pgns = tx.objectStore('pgns');
      for (const old of records) {
        const {pgn, ...fields} = old;
        const record = normalizeRecord({...fields, ownerStatus: 'unknown', ownerSource: 'legacy'});
        games.put(record);
        if (typeof pgn === 'string') pgns.put({id: record.id, pgn});
      }
      tx.objectStore('meta').put({key: 'legacy-library-v1', done: true, migrated: records.length, at: Date.now()});
      await transactionResult(tx);
    })().catch(error => { migrationPromise = null; throw error; });
    return migrationPromise;
  }

  function normalizeRecord(record) {
    const clean = {...record};
    delete clean.pgn;
    clean.id = String(clean.id);
    clean.ownerStatus = ownerStatus(clean.ownerStatus);
    clean.ownerSource = typeof clean.ownerSource === 'string' ? clean.ownerSource : 'unknown';
    clean.favRank = favRank(clean);
    clean.savedAt = Number.isFinite(Number(clean.savedAt)) ? Number(clean.savedAt) : 0;
    clean.previewKey = typeof clean.previewKey === 'string' && clean.previewKey
      ? clean.previewKey : previewGameKey(clean.url || clean.meta?.url) || '';
    return clean;
  }

  async function signalChange() {
    if (!storage?.set) return;
    lastSignal = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try { await storage.set({[LIBRARY_REVISION_KEY]: lastSignal}); }
    catch (error) { console.warn('[Chess Review] library saved but its change signal failed', error); }
  }

  async function listAll({includePgn = false} = {}) {
    if (localOnly) {
      const legacy = await storage?.get?.('library');
      const byId = new Map([...memory.entries()].map(([id, record]) => [id, {...record}]));
      for (const record of Array.isArray(legacy?.library) ? legacy.library.filter(validRecord) : []) byId.set(record.id, {...record});
      return [...byId.values()];
    }
    await ready();
    const db = await open();
    const tx = db.transaction(includePgn ? ['games', 'pgns'] : 'games', 'readonly');
    const gameRequest = requestResult(tx.objectStore('games').getAll());
    const pgnRequest = includePgn ? requestResult(tx.objectStore('pgns').getAll()) : Promise.resolve(null);
    const [games, pgns] = await Promise.all([gameRequest, pgnRequest]);
    const sorted = games.sort((a, b) => b.savedAt - a.savedAt);
    const byId = includePgn ? new Map(pgns.map(row => [row.id, row.pgn])) : null;
    const result = includePgn ? sorted.map(record => ({...record, pgn: byId.get(record.id) || ''})) : sorted;
    await transactionResult(tx);
    return result;
  }

  async function get(id) {
    if (localOnly) {
      const legacy = await storage?.get?.('library');
      return (Array.isArray(legacy?.library) ? legacy.library : []).find(record => record?.id === id)
        || memory.get(String(id)) || null;
    }
    await ready();
    const db = await open();
    const tx = db.transaction(['games', 'pgns'], 'readonly');
    const [record, pgn] = await Promise.all([
      requestResult(tx.objectStore('games').get(String(id))),
      requestResult(tx.objectStore('pgns').get(String(id))),
    ]);
    await transactionResult(tx);
    return record ? {...record, pgn: pgn?.pgn || ''} : null;
  }

  async function getPgn(id) {
    return (await get(id))?.pgn || '';
  }

  async function getByPreviewKey(key) {
    if (!key || localOnly) {
      if (!localOnly) return null;
      return (await listAll()).find(record => (record.previewKey || previewGameKey(record.url || record.meta?.url)) === key) || null;
    }
    await ready();
    const db = await open();
    const tx = db.transaction('games', 'readonly');
    const record = await requestResult(tx.objectStore('games').index('byPreviewKey').get(key));
    await transactionResult(tx);
    return record || null;
  }

  async function count() {
    if (localOnly) return (await listAll()).length;
    await ready();
    const db = await open(), tx = db.transaction('games', 'readonly');
    const value = await requestResult(tx.objectStore('games').count());
    await transactionResult(tx);
    return value;
  }

  async function page({offset = 0, limit = 100} = {}) {
    const all = await listAll();
    const start = Math.max(0, Number(offset) || 0), size = Math.max(0, Number(limit) || 0);
    return all.slice(start, start + size);
  }

  /**
   * Save a review as durable game metadata + PGN. At capacity, only explicitly identified
   * non-owner records are evicted (oldest unstarred first, then starred). Legacy/unknown and owner
   * records are protected; if those alone exceed the ceiling, this is a soft cap.
   */
  async function save(record, pgn, {limit = LIBRARY_LIMIT, preserveFlags = true} = {}) {
    if (!validRecord(record)) throw Error('A library record needs a non-empty string id.');
    if (localOnly) {
      const current = await listAll();
      const previous = current.find(item => item.id === record.id);
      const next = {...normalizeRecord({...record, fav: preserveFlags ? !!(previous?.fav || record.fav) : !!record.fav,
        solved: preserveFlags ? !!(previous?.solved || record.solved) : !!record.solved}), pgn: typeof pgn === 'string' ? pgn : record.pgn || ''};
      const {library: list, dropped} = trimLibrary([next, ...current.filter(item => item.id !== next.id)], limit);
      await storage?.set?.({library: list});
      const kept = list.find(item => item.id === next.id) || null;
      if (kept) memory.set(next.id, next); else memory.delete(next.id);
      if (kept && typeof pgn === 'string') memoryPgn.set(next.id, pgn);
      for (const item of dropped) { memory.delete(item.id); memoryPgn.delete(item.id); }
      return {record: kept, dropped: dropped.map(item => item.id)};
    }
    await ready();
    const db = await open();
    const tx = db.transaction(['games', 'pgns'], 'readwrite');
    const games = tx.objectStore('games'), pgns = tx.objectStore('pgns');
    const dropped = [];
    const previousReq = games.get(String(record.id));
    previousReq.onsuccess = () => {
      const previous = previousReq.result;
      const next = normalizeRecord({...record,
        fav: preserveFlags ? !!(previous?.fav || record.fav) : !!record.fav,
        solved: preserveFlags ? !!(previous?.solved || record.solved) : !!record.solved});
      games.put(next);
      if (typeof pgn === 'string') pgns.put({id: next.id, pgn});
      const countReq = games.count();
      countReq.onsuccess = () => {
        let excess = countReq.result - Math.max(0, Math.floor(Number(limit) || LIBRARY_LIMIT));
        if (excess <= 0) return;
        const removeNext = fav => {
          if (excess <= 0) return;
          const index = games.index('byRetention');
          const range = keyRange?.bound
            ? keyRange.bound(['other', fav, -Number.MAX_VALUE], ['other', fav, Number.MAX_VALUE]) : null;
          const cursorReq = range ? index.openCursor(range) : index.openCursor();
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (!cursor) { if (fav === 0) removeNext(1); return; }
            const candidate = cursor.value;
            if (!range && (candidate.ownerStatus !== 'other' || candidate.favRank !== fav)) { cursor.continue(); return; }
            dropped.push(candidate.id);
            pgns.delete(candidate.id);
            cursor.delete();
            excess--;
            if (excess > 0) cursor.continue();
            else if (fav === 0) removeNext(1);
          };
        };
        removeNext(0);
      };
    };
    await transactionResult(tx);
    await signalChange();
    return {record: await get(record.id), dropped};
  }

  async function update(id, patch) {
    if (localOnly) {
      const old = await get(id);
      if (!old) return null;
      const changes = typeof patch === 'function' ? patch(old) : patch;
      const next = {...old, ...changes};
      const rows = (await listAll()).map(record => record.id === id ? next : record);
      await storage?.set?.({library: rows});
      return next;
    }
    await ready();
    const db = await open(), tx = db.transaction('games', 'readwrite'), games = tx.objectStore('games');
    const req = games.get(String(id)); let result = null;
    req.onsuccess = () => {
      if (req.result) {
        const changes = typeof patch === 'function' ? patch({...req.result}) : patch;
        result = normalizeRecord({...req.result, ...changes}); games.put(result);
      }
    };
    await transactionResult(tx);
    if (result) await signalChange();
    return result;
  }

  async function remove(ids) {
    const list = [...new Set((Array.isArray(ids) ? ids : [ids]).map(String))];
    if (localOnly) {
      const rows = (await listAll()).filter(record => !list.includes(record.id));
      await storage?.set?.({library: rows});
      for (const id of list) { memory.delete(id); memoryPgn.delete(id); }
      return list;
    }
    await ready();
    const db = await open(), tx = db.transaction(['games', 'pgns'], 'readwrite');
    for (const id of list) { tx.objectStore('games').delete(id); tx.objectStore('pgns').delete(id); }
    await transactionResult(tx);
    if (list.length) await signalChange();
    return list;
  }

  async function replaceAll(records) {
    if (!Array.isArray(records)) throw Error('A replacement library must be an array.');
    const {library: selected} = trimLibrary(records.filter(validRecord), LIBRARY_LIMIT);
    if (localOnly) {
      const clean = selected.map(record => ({...normalizeRecord(record), pgn: record.pgn || ''}));
      await storage?.set?.({library: clean});
      memory.clear(); memoryPgn.clear();
      for (const record of clean) { memory.set(record.id, record); if (record.pgn) memoryPgn.set(record.id, record.pgn); }
      return clean;
    }
    await ready();
    const db = await open(), tx = db.transaction(['games', 'pgns'], 'readwrite');
    const games = tx.objectStore('games'), pgns = tx.objectStore('pgns');
    games.clear(); pgns.clear();
    for (const input of selected) {
      if (!validRecord(input)) continue;
      const {pgn, ...fields} = input;
      games.put(normalizeRecord(fields));
      if (typeof pgn === 'string') pgns.put({id: String(input.id), pgn});
    }
    await transactionResult(tx);
    await signalChange();
    return listAll();
  }

  return {ready, listAll, get, getPgn, getByPreviewKey, count, page, save, update, remove, replaceAll,
    isOwnRevision: value => value === lastSignal};
}
