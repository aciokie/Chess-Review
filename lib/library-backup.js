// lib/library-backup.js - pure export/import for the local Library and settings.
// A human-readable JSON snapshot of the keys the analyzer owns. Per-game analysis caches
// ("analysis:<id>") and the fetched-game cache ("gamecache:<...>") are deliberately EXCLUDED: they
// are rebuildable. Large libraries can still produce large backups because every record includes
// its PGN. No storage, DOM or network access happens here, so helpers run directly in Node.

import { libraryRecords } from "./progress.js";
import {LIBRARY_LIMIT, trimLibrary} from "./library-capacity.js";

export const BACKUP_FORMAT = "chess-review-backup";
export const BACKUP_VERSION = 1;

// The keys a backup carries. "library" and "settings" are the important ones; the rest keep the
// restore faithful (your handle, saved layout and the inferred-account history).
export const BACKUP_KEYS = ["library", "settings", "username", "layout", "layoutMode", "layoutVersion", "playerHistory:v1"];

const asNumber = (value) => {
  const n = typeof value === "number" ? value : parseFloat(value);
  return Number.isFinite(n) ? n : null;
};

// Every other reader keys a record on a NON-EMPTY STRING id (cleanLibrary in analysis.js and
// progress.js, libraryRecords in lib/progress.js), so a backup carrying a numeric id used to be
// counted as imported - "1 new" - and then vanish the moment storage was read back. This is the one
// place foreign records enter a library, so a numeric id is coerced to the string the rest of the app
// expects; anything that cannot become a usable id is refused outright.
const importableId = (id) => (typeof id === "string" ? !!id : typeof id === "number" && Number.isFinite(id));
function importRecords(records, {preserveOwnership = false} = {}) {
  return (Array.isArray(records) ? records : [])
    .filter((rec) => rec && typeof rec === "object" && importableId(rec.id))
    .map((rec) => {
      const normalized = typeof rec.id === "string" ? rec : { ...rec, id: String(rec.id) };
      // Ownership is local provenance, not transferable in a backup. Imported records are unknown
      // until this installation establishes a fresh identity from its own evidence.
      return preserveOwnership ? normalized : {...normalized, ownerStatus: "unknown", ownerSource: "backup-import"};
    });
}

/** Snapshot the given storage keys into a versioned backup object (missing keys are simply absent). */
export function createBackup(store, { now = Date.now() } = {}) {
  const data = {};
  for (const key of BACKUP_KEYS) if (store?.[key] !== undefined) data[key] = store[key];
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date(now).toISOString(), data };
}

/**
 * Validate and normalize a backup file's text. Returns { ok: true, backup } or { ok: false, error }
 * with a message safe to show the user. The library is filtered to real records so a corrupted or
 * hand-edited file can never inject junk into storage.
 */
export function parseBackup(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return { ok: false, error: "That file is not valid JSON." }; }
  if (!raw || typeof raw !== "object" || raw.format !== BACKUP_FORMAT) {
    return { ok: false, error: "That is not a Chess Review backup file." };
  }
  if (!Number.isInteger(raw.version) || raw.version < 1) {
    return { ok: false, error: "That backup is missing its version." };
  }
  if (raw.version > BACKUP_VERSION) {
    return { ok: false, error: `That backup was made by a newer version (v${raw.version}).` };
  }
  const source = raw.data && typeof raw.data === "object" ? raw.data : {};
  return { ok: true, backup: { ...raw, data: { ...source, library: importRecords(source.library) } } };
}

/** Counts for the import confirmation. */
export function backupSummary(backup) {
  const data = backup?.data || {};
  return {
    games: importRecords(data.library).length,
    hasSettings: !!data.settings,
    hasPlayerHistory: !!(data["playerHistory:v1"] || data.playerHistory),
    exportedAt: typeof backup?.exportedAt === "string" ? backup.exportedAt : "",
  };
}

/**
 * Merge an imported library into the current one, keyed by game id. The copy with the newer
 * savedAt wins. Identified non-owner records are trimmed first; owner and unknown records stay safe.
 */
export function mergeLibraries(current, incoming, { limit = LIBRARY_LIMIT } = {}) {
  const byId = new Map();
  for (const rec of importRecords(current, {preserveOwnership: true})) byId.set(rec.id, rec);
  let added = 0, updated = 0, unchanged = 0;
  // Incoming records are normalized here too, and never carry ownership evidence across devices.
  for (const rec of importRecords(incoming)) {
    const prev = byId.get(rec.id);
    if (!prev) { byId.set(rec.id, rec); added++; continue; }
    if ((asNumber(rec.savedAt) ?? 0) > (asNumber(prev.savedAt) ?? 0)) { byId.set(rec.id, rec); updated++; }
    else unchanged++;
  }
  const sorted = [...byId.values()]
    .sort((a, b) => (asNumber(b.savedAt) ?? 0) - (asNumber(a.savedAt) ?? 0));
  const {library} = trimLibrary(sorted, limit);
  return { library, added, updated, unchanged };
}

/**
 * Replace the library outright (used for "restore exactly"), while preserving owner/unknown records
 * if the backup itself exceeds the configured limit. Numeric IDs are normalized as in a merge.
 */
export function replaceLibrary(incoming, { limit = LIBRARY_LIMIT } = {}) {
  const sorted = importRecords(incoming)
    .slice()
    .sort((a, b) => (asNumber(b.savedAt) ?? 0) - (asNumber(a.savedAt) ?? 0));
  const {library} = trimLibrary(sorted, limit);
  return { library, added: library.length, updated: 0, unchanged: 0 };
}

/** The storage keys a backup would restore, filtered to the ones actually present in the file. */
export function restorableSettingsKeys(backup) {
  const data = backup?.data || {};
  return BACKUP_KEYS.filter((key) => key !== "library" && data[key] !== undefined);
}
