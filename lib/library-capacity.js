// Keep the local review library bounded while preserving favorites. Imports may replace the
// oldest unstarred reviews, but never silently evict a favorite.
export const LIBRARY_LIMIT = 1000;

const isFavorite = record => !!record?.fav;

/** Trim newest-first records, keeping every favorite and (when possible) the newest record. */
export function trimLibrary(records, limit = LIBRARY_LIMIT) {
  const list = Array.isArray(records) ? records : [];
  const favoriteCount = list.filter(isFavorite).length;
  let nonFavoriteRoom = Math.max(0, limit - favoriteCount);
  const library = [], dropped = [];
  list.forEach((record, index) => {
    if (isFavorite(record)) {
      library.push(record);
    } else if (nonFavoriteRoom > 0 || index === 0) {
      library.push(record);
      if (nonFavoriteRoom > 0) nonFavoriteRoom--;
    } else {
      dropped.push(record);
    }
  });
  return {library, dropped};
}

/** New games can replace old unstarred reviews, but cannot displace a favorite. */
export function importRoom(records = [], limit = LIBRARY_LIMIT) {
  const favorites = Array.isArray(records) ? records.filter(isFavorite).length : 0;
  return Math.max(0, limit - favorites);
}

export function displacedBy(records = [], count = 0, limit = LIBRARY_LIMIT) {
  const accepted = Math.min(Math.max(0, Number(count) || 0), importRoom(records, limit));
  return Math.max(0, records.length + accepted - limit);
}
