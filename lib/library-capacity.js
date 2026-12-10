// Durable game records are capped, but only records with explicit non-owner provenance are
// automatically removable. Legacy and ambiguous records remain protected until the user chooses
// to remove them. The cap can therefore be exceeded rather than deleting an owner's/unknown game.
export const LIBRARY_LIMIT = 500000;

const isFavorite = record => !!record?.fav;
const isProtected = record => record?.ownerStatus !== 'other';

/**
 * Trim newest-first records while preserving owner/unknown games. Identified non-owner games are
 * the only automatic eviction candidates: oldest unstarred first, then oldest favorites if needed.
 */
export function trimLibrary(records, limit = LIBRARY_LIMIT) {
  const list = Array.isArray(records) ? records : [];
  const cap = Math.max(0, Math.floor(Number(limit) || LIBRARY_LIMIT));
  let excess = Math.max(0, list.length - cap);
  if (!excess) return {library: list.slice(), dropped: [], overLimit: 0};
  const dropIndexes = new Set(), dropped = [];
  for (const favorite of [false, true]) {
    for (let index = list.length - 1; index >= 0 && excess > 0; index--) {
      const record = list[index];
      if (record?.ownerStatus !== 'other' || isFavorite(record) !== favorite) continue;
      dropIndexes.add(index); dropped.push(record); excess--;
    }
  }
  const library = list.filter((_, index) => !dropIndexes.has(index));
  return {library, dropped, overLimit: Math.max(0, library.length - cap)};
}

/** Room available for new owner records after known outsiders can be displaced. */
export function importRoom(records = [], limit = LIBRARY_LIMIT) {
  const list = Array.isArray(records) ? records : [];
  const cap = Math.max(0, Math.floor(Number(limit) || LIBRARY_LIMIT));
  const protectedCount = list.filter(isProtected).length;
  return Math.max(0, cap - protectedCount);
}

export function displacedBy(records, count = 0, limit = LIBRARY_LIMIT) {
  const list = Array.isArray(records) ? records : [];
  const adding = Math.max(0, Number(count) || 0);
  const room = importRoom(list, limit);
  const accepted = Math.min(adding, room);
  const wanted = Math.max(0, list.length + accepted - Math.max(0, Math.floor(Number(limit) || LIBRARY_LIMIT)));
  const removable = list.filter(record => record?.ownerStatus === 'other' && !isFavorite(record)).length
    + list.filter(record => record?.ownerStatus === 'other' && isFavorite(record)).length;
  return Math.min(wanted, removable);
}
