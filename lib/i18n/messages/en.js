// English is built in and never loads a catalog. The fork has not ported upstream's per-language
// SETTINGS catalogs (lib/i18n/messages/<id>.js) yet, so `t()`/`text()` resolve nothing here and
// every string falls back to its English source — the intended behaviour until the settings slice
// ports them. The workspace catalog (workspace-messages.js) is separate and already ported.
// See docs/TRANSLATIONS.md.
export default {messages: {}, text: {}, context: {}};